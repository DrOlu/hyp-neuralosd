#!/usr/bin/env node
// neuralosd-bridge — an MCP stdio server in front of a neuralosd serve (/v1 API): ONE namespace with an \`instance\`
// argument instead of one MCP server per instance.
//
// Tools: ask { instance, question } · catalog { instance } · describe { instance, probe } · health { instance }
// env:   NEURALOSD_URL (default http://127.0.0.1:18701), NEURALOSD_API_KEY (default the lab key "neuralosd")
// Speak: newline-delimited JSON-RPC on stdin/stdout (MCP stdio), logs on stderr only.
import { createInterface } from "node:readline";

const VERSION = "0.1.0";
const base = () => (process.env.NEURALOSD_URL ?? "http://127.0.0.1:18701").replace(/\/+$/, "");
const apiKey = () => process.env.NEURALOSD_API_KEY ?? process.env.NEURALOSD_API_TOKEN ?? "neuralosd";
const enc = (s) => encodeURIComponent(String(s ?? ""));

async function call(path, init = {}) {
	const headers = { Accept: "application/json", ...(init.headers ?? {}) };
	const key = apiKey();
	if (key !== "") headers.Authorization = `Bearer ${key}`;
	let res;
	try {
		res = await fetch(base() + path, { ...init, headers, signal: AbortSignal.timeout(180000) });
	} catch (e) {
		return { status: 0, body: { error: `unreachable: ${e instanceof Error ? e.message : String(e)}` } };
	}
	const text = await res.text();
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
		return ok({ instance, menu: Array.isArray(r.body.menu) ? r.body.menu : [] });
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
		const r = await call(`/v1/instances/${enc(instance)}/ask`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ question }),
		});
		const b = r.body;
		if (r.status === 422 || (b.ok === false && b.code === "refused")) {
			return ok({
				instance,
				mode: "refused",
				resultsGate: "refused",
				refusalReason: String(b.refusal_reason ?? "refused"),
			});
		}
		if (r.status !== 200 || b.ok !== true) return fail(`neuralOSd: ${b.error ?? `HTTP ${r.status}`}`);
		let gate = "passed";
		let results = b.results === undefined ? null : b.results;
		let latency = typeof b.duration_ms === "number" ? Math.round(b.duration_ms) : undefined;
		if (typeof b.request_id === "string" && b.request_id !== "") {
			const e = await call(`/v1/instances/${enc(instance)}/requests/${enc(b.request_id)}/envelope`);
			const env = e.body?.envelope || {};
			const v = env.verification || {};
			if (typeof v.results_gate === "string") gate = v.results_gate;
			if (env.results !== undefined) results = env.results;
			if (typeof env.latency_ms === "number") latency = Math.round(env.latency_ms);
		}
		const payload = {
			instance,
			probe: b.probe === undefined ? null : b.probe,
			mode: String(b.mode ?? "deterministic"),
			resultsGate: gate,
			results,
		};
		if (latency !== undefined) payload.durationMs = latency;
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
	void handle(msg);
});
