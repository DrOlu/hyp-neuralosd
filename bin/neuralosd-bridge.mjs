#!/usr/bin/env node
// neuralosd-bridge — an MCP stdio server in front of a neuralosd serve (/v1 API): ONE namespace with an \`instance\`
// argument instead of one MCP server per instance.
//
// Tools: ask { instance, question } · catalog { instance } · describe { instance, probe } · health { instance }
// env:   NEURALOSD_URL (default http://127.0.0.1:18701), NEURALOSD_API_KEY (default the lab key "neuralosd")
// Speak: newline-delimited JSON-RPC on stdin/stdout (MCP stdio), logs on stderr only.
import { createHash } from "node:crypto";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	statSync,
	unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const VERSION = "0.4.1";
const base = () => (process.env.NEURALOSD_URL ?? "http://127.0.0.1:18701").replace(/\/+$/, "");
const apiKey = () => process.env.NEURALOSD_API_KEY ?? process.env.NEURALOSD_API_TOKEN ?? "neuralosd";
const enc = (s) => encodeURIComponent(String(s ?? ""));
const probeKey = (s) =>
	s
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, " ");

// The shared audit trail: the same hash-chained JSONL the server facet and record.py write (best-effort).
const GENESIS = "0".repeat(64);
function auditText(value, max = 400) {
	let out = "";
	for (const ch of String(value ?? "")) {
		const code = ch.charCodeAt(0);
		out += code < 32 || code === 127 ? " " : ch;
	}
	return out.replace(/\s+/g, " ").trim().slice(0, max);
}
function withAuditLock(path, fn) {
	const lock = `${path}.lock`;
	let fd;
	const deadline = Date.now() + 2000;
	while (fd === undefined && Date.now() < deadline) {
		try {
			fd = openSync(lock, "wx");
		} catch {
			try {
				if (Date.now() - statSync(lock).mtimeMs > 10000) unlinkSync(lock);
			} catch {}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
		}
	}
	if (fd === undefined) return undefined;
	try {
		return fn();
	} finally {
		try {
			closeSync(fd);
		} catch {}
		try {
			unlinkSync(lock);
		} catch {}
	}
}
function appendAudit(action, subject, detail, actor) {
	try {
		const path = process.env.OLU_AUDIT_EVENTS ?? join(homedir(), ".config", "pi", "hyp-audit", "events.jsonl");
		mkdirSync(dirname(path), { recursive: true });
		withAuditLock(path, () => {
			let prev = GENESIS;
			let seq = 0;
			if (existsSync(path)) {
				const lines = readFileSync(path, "utf8")
					.split("\n")
					.filter((l) => l.trim() !== "");
				const last = lines[lines.length - 1];
				if (last !== undefined) {
					try {
						const j = JSON.parse(last);
						seq = Number(j.seq ?? 0);
						prev = String(j.hash ?? GENESIS);
					} catch {}
				}
			}
			const e = {
				seq: seq + 1,
				at: Date.now(),
				actor: auditText(actor, 120),
				action: auditText(action, 200),
				subject: auditText(subject, 200),
				detail: auditText(detail, 400),
			};
			const body = [prev, e.seq, e.at, e.actor, e.action, e.subject, e.detail].join("\n");
			const hash = createHash("sha256").update(body).digest("hex");
			appendFileSync(path, `${JSON.stringify({ ...e, prev, hash })}\n`);
		});
	} catch {}
}

const rawTimeout = Number(process.env.NEURALOSD_TIMEOUT_MS ?? 120000);
const TIMEOUT_MS = Math.max(1000, Math.min(600000, Number.isFinite(rawTimeout) ? Math.trunc(rawTimeout) : 120000));
const MAX_RESPONSE_BYTES = 5_000_000;
function checkedUrl(url) {
	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error("neuralOSd: invalid URL");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error("neuralOSd: URL must use http or https");
	}
	return parsed;
}
async function readLimitedText(res) {
	const declared = Number(res.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
		await res.body?.cancel().catch(() => undefined);
		throw new Error("response too large");
	}
	if (res.body === null) return await res.text();
	const reader = res.body.getReader();
	const chunks = [];
	let total = 0;
	for (;;) {
		const part = await reader.read();
		if (part.done) break;
		total += part.value.byteLength;
		if (total > MAX_RESPONSE_BYTES) {
			await reader.cancel().catch(() => undefined);
			throw new Error("response too large");
		}
		chunks.push(part.value);
	}
	const merged = new Uint8Array(total);
	let at = 0;
	for (const chunk of chunks) {
		merged.set(chunk, at);
		at += chunk.byteLength;
	}
	return new TextDecoder().decode(merged);
}
async function call(path, init = {}) {
	const url = base() + path;
	try {
		checkedUrl(url);
	} catch (e) {
		return { status: 0, body: { error: e instanceof Error ? e.message : String(e) } };
	}
	const headers = { Accept: "application/json", ...(init.headers ?? {}) };
	const key = apiKey();
	if (key !== "") headers.Authorization = `Bearer ${key}`;
	let res;
	try {
		res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
	} catch (e) {
		return { status: 0, body: { error: `unreachable: ${e instanceof Error ? e.message : String(e)}` } };
	}
	let text;
	try {
		text = await readLimitedText(res);
	} catch (e) {
		return { status: 0, body: { error: `response failed: ${e instanceof Error ? e.message : String(e)}` } };
	}
	let body = {};
	try {
		body = text === "" ? {} : JSON.parse(text);
	} catch {
		body = { raw: text.slice(0, 500) };
	}
	return { status: res.status, body };
}

const TOOLS = [
	{
		name: "ask",
		description:
			"Ask a neuralOSd instance a natural-language question through its closed probe menu: a verified answer " +
			"(probe, results gate, results) or an explicit refusal (refusalReason) — never a guess.",
		inputSchema: {
			type: "object",
			properties: {
				instance: { type: "string", description: "instance name, e.g. chinook" },
				question: { type: "string", description: "the question in plain words" },
				refresh: { type: "boolean", description: "bypass the ask cache and re-run the probe (neuralOSd 3.11.43+)" },
			},
			required: ["instance", "question"],
		},
	},
	{
		name: "catalog",
		description: "The probe menu of a neuralOSd instance (name, description, triggers, parameters per probe).",
		inputSchema: {
			type: "object",
			properties: { instance: { type: "string" } },
			required: ["instance"],
		},
	},
	{
		name: "describe",
		description: "One probe of a neuralOSd instance's menu, by name.",
		inputSchema: {
			type: "object",
			properties: { instance: { type: "string" }, probe: { type: "string" } },
			required: ["instance", "probe"],
		},
	},
	{
		name: "health",
		description: "A neuralOSd instance's health: { ok, ready, degraded, probes }.",
		inputSchema: {
			type: "object",
			properties: { instance: { type: "string" } },
			required: ["instance"],
		},
	},
];

const ok = (payload) => ({ content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload });
const fail = (text) => ({ content: [{ type: "text", text }], isError: true });

async function toolCall(name, args) {
	const a = args ?? {};
	const instance = String(a.instance ?? "");
	if (instance === "") return fail(`${name}: needs an instance name`);
	if (name === "health") {
		const r = await call(`/v1/instances/${enc(instance)}/health`);
		if (r.status !== 200) return fail(`neuralOSd: ${r.body.error ?? `HTTP ${r.status}`}`);
		return ok({
			instance,
			ok: r.body.ok === true,
			ready: r.body.ready === true,
			degraded: r.body.degraded === true,
			probes: Number(r.body.probes ?? 0),
		});
	}
	if (name === "catalog") {
		const r = await call(`/v1/instances/${enc(instance)}/menu`);
		if (r.status !== 200) return fail(`neuralOSd: ${r.body.error ?? `HTTP ${r.status}`}`);
		if (!Array.isArray(r.body.menu)) return fail("neuralOSd: menu answer had no menu array");
		return ok({ instance, menu: r.body.menu });
	}
	if (name === "describe") {
		const probe = String(a.probe ?? "");
		if (probe === "") return fail("describe: needs a probe name");
		const r = await call(`/v1/instances/${enc(instance)}/menu/${enc(probe)}`);
		if (r.status !== 200) return fail(`neuralOSd: ${r.body.error ?? `HTTP ${r.status}`}`);
		return ok({ instance, probe: r.body.probe ?? r.body });
	}
	if (name === "ask") {
		const question = String(a.question ?? "").trim();
		if (question === "") return fail("ask: needs a question");
		const askUrl = `/v1/instances/${enc(instance)}/ask`;
		const refresh = a.refresh === true;
		const ask = (text) =>
			call(askUrl, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(refresh ? { question: text, refresh: true } : { question: text }),
			});
		let r = await ask(question);
		let b = r.body;
		// The menu names probes in snake_case, but the router matches trigger phrases, not names:
		// a question that is exactly a probe's name is re-asked with that probe's first trigger.
		if (r.status === 422 || (b.ok === false && b.code === "refused")) {
			const key = probeKey(question);
			let menu = [];
			try {
				const menuRes = await call(`/v1/instances/${enc(instance)}/menu`);
				if (menuRes.status >= 200 && menuRes.status < 300 && Array.isArray(menuRes.body.menu))
					menu = menuRes.body.menu;
			} catch {}
			const hit = menu.find((p) => p && typeof p.name === "string" && probeKey(p.name) === key);
			const trigger =
				hit && Array.isArray(hit.triggers) && typeof hit.triggers[0] === "string" ? hit.triggers[0] : undefined;
			if (trigger !== undefined) {
				r = await ask(trigger);
				b = r.body;
			}
		}
		if (r.status === 422 || (b.ok === false && b.code === "refused")) {
			const refusalReason = String(b.refusal_reason ?? "refused");
			appendAudit("neuralosd.ask", instance, `${question} -> refused (${refusalReason})`, "agent");
			const payload = {
				instance,
				mode: "refused",
				resultsGate: "refused",
				refusalReason,
			};
			if (b.refusal !== undefined && b.refusal !== null) payload.refusal = b.refusal;
			const vf = b.verification && typeof b.verification === "object" ? b.verification : {};
			if (typeof vf.freshness_gate === "string" && vf.freshness_gate !== "")
				payload.freshnessGate = vf.freshness_gate;
			if (b.freshness !== undefined && b.freshness !== null) payload.freshness = b.freshness;
			if (typeof b.data_as_of === "string" && b.data_as_of !== "") payload.dataAsOf = b.data_as_of;
			if (typeof b.stale_probe === "string" && b.stale_probe !== "") payload.staleProbe = b.stale_probe;
			if (b.suggestions !== undefined && b.suggestions !== null) payload.suggestions = b.suggestions;
			if (b.warnings !== undefined && b.warnings !== null) payload.warnings = b.warnings;
			if (b.audit !== undefined && b.audit !== null) payload.audit = b.audit;
			if (typeof b.code_hash === "string" && b.code_hash !== "") payload.codeHash = b.code_hash;
			return ok(payload);
		}
		if (r.status < 200 || r.status >= 300 || b.ok !== true)
			return fail(`neuralOSd: ${b.error ?? `HTTP ${r.status}`}`);
		let gate = "unknown";
		const asked = b.verification;
		if (
			asked !== null &&
			typeof asked === "object" &&
			typeof asked.results_gate === "string" &&
			asked.results_gate !== ""
		)
			gate = asked.results_gate;
		let results = b.results === undefined ? null : b.results;
		let latency = typeof b.duration_ms === "number" ? Math.round(b.duration_ms) : undefined;
		let probeCached = typeof b.probe_cached === "boolean" ? b.probe_cached : undefined;
		let truncated = b.truncated !== undefined && b.truncated !== null ? b.truncated : undefined;
		let envelope;
		if (typeof b.request_id === "string" && b.request_id !== "") {
			const e = await call(`/v1/instances/${enc(instance)}/requests/${enc(b.request_id)}/envelope`);
			if (e.status >= 200 && e.status < 300 && e.body?.ok !== false) {
				const env = e.body?.envelope || {};
				envelope = env;
				const v = env.verification || {};
				if (typeof v.results_gate === "string" && v.results_gate !== "") gate = v.results_gate;
				if (env.results !== undefined) results = env.results;
				if (typeof env.latency_ms === "number") latency = Math.round(env.latency_ms);
				if (typeof env.probe_cached === "boolean") probeCached = env.probe_cached;
				if (env.truncated !== undefined && env.truncated !== null) truncated = env.truncated;
			}
		}
		const pick = (key) => (envelope !== undefined && envelope[key] !== undefined ? envelope[key] : b[key]);
		const pickStr = (key) => {
			const v = pick(key);
			return typeof v === "string" && v !== "" ? v : undefined;
		};
		const pickBool = (key) => (typeof pick(key) === "boolean" ? pick(key) : undefined);
		const pickNum = (key) => (typeof pick(key) === "number" ? Math.round(pick(key)) : undefined);
		let freshnessGate;
		for (const src of [b, envelope]) {
			if (src === undefined) continue;
			const v = src.verification;
			if (v !== null && typeof v === "object" && typeof v.freshness_gate === "string" && v.freshness_gate !== "")
				freshnessGate = v.freshness_gate;
		}
		const freshness = pick("freshness");
		const dataAsOf = pickStr("data_as_of");
		const summary = pickStr("summary");
		const headline = pick("headline");
		const warnings = pick("warnings");
		const codeHash = pickStr("code_hash");
		const cached = pickBool("cached");
		const cachedAt = pickStr("cached_at");
		const checkedAt = pickStr("checked_at");
		const ageS = pickNum("age_s");
		const timeout = pickBool("timeout");
		const staleProbe = pickStr("stale_probe");
		const suggestions = pick("suggestions");
		const audit = pick("audit");
		const lineage = pick("lineage");
		const pluginEffects = pick("plugin_effects");
		const payload = {
			instance,
			probe: b.probe === undefined ? null : b.probe,
			mode: String(b.mode ?? "deterministic"),
			resultsGate: gate,
			results,
		};
		if (latency !== undefined) payload.durationMs = latency;
		if (typeof b.request_id === "string" && b.request_id !== "") payload.requestId = b.request_id;
		if (probeCached !== undefined) payload.probeCached = probeCached;
		if (truncated !== undefined) payload.truncated = truncated;
		if (freshnessGate !== undefined) payload.freshnessGate = freshnessGate;
		if (freshness !== undefined && freshness !== null) payload.freshness = freshness;
		if (dataAsOf !== undefined) payload.dataAsOf = dataAsOf;
		if (summary !== undefined) payload.summary = summary;
		if (headline !== undefined && headline !== null) payload.headline = headline;
		if (warnings !== undefined && warnings !== null) payload.warnings = warnings;
		if (codeHash !== undefined) payload.codeHash = codeHash;
		if (cached !== undefined) payload.cached = cached;
		if (cachedAt !== undefined) payload.cachedAt = cachedAt;
		if (checkedAt !== undefined) payload.checkedAt = checkedAt;
		if (ageS !== undefined) payload.ageS = ageS;
		if (timeout !== undefined) payload.timeout = timeout;
		if (staleProbe !== undefined) payload.staleProbe = staleProbe;
		if (suggestions !== undefined && suggestions !== null) payload.suggestions = suggestions;
		if (audit !== undefined && audit !== null) payload.audit = audit;
		if (lineage !== undefined && lineage !== null) payload.lineage = lineage;
		if (pluginEffects !== undefined && pluginEffects !== null) payload.pluginEffects = pluginEffects;
		const what =
			payload.probe !== null
				? `probe ${payload.probe}, results_gate ${payload.resultsGate}`
				: `results_gate ${payload.resultsGate}`;
		appendAudit("neuralosd.ask", instance, `${question} -> ${what}`, "agent");
		return ok(payload);
	}
	return fail(`unknown tool: ${name}`);
}

const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
const error = (id, code, message) =>
	process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);

async function handle(msg) {
	const id = msg.id;
	const method = msg.method;
	const isNotification = id === undefined || id === null;
	try {
		if (method === "initialize") {
			const requested = msg.params?.protocolVersion || "2024-11-05";
			if (!isNotification)
				reply(id, {
					protocolVersion: requested,
					capabilities: { tools: {} },
					serverInfo: { name: "neuralosd-bridge", version: VERSION },
				});
			return;
		}
		if (method === "ping") {
			if (!isNotification) reply(id, {});
			return;
		}
		if (method === "tools/list") {
			if (!isNotification) reply(id, { tools: TOOLS });
			return;
		}
		if (method === "tools/call") {
			const params = msg.params || {};
			const result = await toolCall(String(params.name ?? ""), params.arguments || {});
			if (!isNotification) reply(id, result);
			return;
		}
		if (!isNotification) {
			if (method === "notifications/initialized" || method === undefined) return;
			error(id, -32601, `unknown method: ${method}`);
		}
	} catch (e) {
		if (!isNotification) error(id, -32603, (e instanceof Error ? e.message : String(e)).slice(0, 500));
	}
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let chain = Promise.resolve();
rl.on("line", (line) => {
	const t = line.trim();
	if (t === "") return;
	let msg;
	try {
		msg = JSON.parse(t);
	} catch (e) {
		error(null, -32700, `parse error: ${e.message}`);
		return;
	}
	chain = chain.then(() => handle(msg));
});
rl.on("close", () => {
	chain.then(() => process.exit(0));
});
