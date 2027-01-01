// The instance kind on the server: HTTP calls to the neuralOSd /v1 API (one `neuralosd serve` for many instances).
// The API key comes from NEURALOSD_API_KEY (or NEURALOSD_API_TOKEN); a loopback serve may run without one.
// Every ask — verified answer or refusal — appends one line to the shared audit trail (the record.py / hyp.audit-trail
// hash-chained events.jsonl; OLU_AUDIT_EVENTS overrides the path; best-effort, never fails the ask).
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
import { defineFacet, str } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { InstanceKind } from "./contract.ts";
import { neuralosdPlugin } from "./plugin.ts";

/** An instance's API base, e.g. http://127.0.0.1:18701/v1/instances/enron. */
const Url = neuralosdPlugin.thingValue(InstanceKind, "url", { version: 1, schema: str(), empty: "" });
/** Its display label. */
const Label = neuralosdPlugin.thingValue(InstanceKind, "label", { version: 1, schema: str(), empty: "" });

const rawTimeout = Number(process.env.NEURALOSD_TIMEOUT_MS ?? 120_000);
const TIMEOUT_MS = Math.max(1000, Math.min(600_000, Number.isFinite(rawTimeout) ? Math.trunc(rawTimeout) : 120_000));
const MAX_RESPONSE_BYTES = 5_000_000;

type Json = Record<string, unknown>;

// ------------------------------------------------------------------ the shared audit trail (hash-chained JSONL)

const GENESIS = "0".repeat(64);

function auditPath(): string {
	return process.env.OLU_AUDIT_EVENTS ?? join(homedir(), ".config", "pi", "hyp-audit", "events.jsonl");
}

/** sha256 over prev + the entry's fields — the `record.py` / `hyp.audit-trail` formula. */
function hashOf(
	prev: string,
	e: { seq: number; at: number; actor: string; action: string; subject: string; detail: string },
): string {
	const body = [prev, e.seq, e.at, e.actor, e.action, e.subject, e.detail].join("\n");
	return createHash("sha256").update(body).digest("hex");
}

/** One-line audit text: control characters become spaces, runs collapse, and the text is capped. */
function auditText(value: string, max = 400): string {
	let out = "";
	for (const ch of String(value ?? "")) {
		const code = ch.charCodeAt(0);
		out += code < 32 || code === 127 ? " " : ch;
	}
	return out.replace(/\s+/g, " ").trim().slice(0, max);
}

/** Serialize audit appends across calls/processes with a lock file; stale locks older than 10s are cleared. */
function withAuditLock<T>(path: string, fn: () => T): T | undefined {
	const lock = `${path}.lock`;
	let fd: number | undefined;
	const deadline = Date.now() + 2000;
	while (fd === undefined && Date.now() < deadline) {
		try {
			fd = openSync(lock, "wx");
		} catch {
			try {
				if (Date.now() - statSync(lock).mtimeMs > 10000) unlinkSync(lock);
			} catch {
				// another writer may have released it
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
		}
	}
	if (fd === undefined) return undefined;
	try {
		return fn();
	} finally {
		try {
			closeSync(fd);
		} catch {
			// ignore
		}
		try {
			unlinkSync(lock);
		} catch {
			// ignore
		}
	}
}

/** Appends one chained entry; best-effort (an audit write never fails an ask). */
function appendAudit(action: string, subject: string, detail: string, actor: string): void {
	try {
		const path = auditPath();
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
						const j = JSON.parse(last) as Json;
						seq = Number(j.seq ?? 0);
						prev = String(j.hash ?? GENESIS);
					} catch {
						// unreadable last line: continue the numbering it would have had
					}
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
			appendFileSync(path, `${JSON.stringify({ ...e, prev, hash: hashOf(prev, e) })}\n`);
		});
	} catch {
		// the audit is best-effort: an ask must not fail because of it
	}
}

/** A probe-name key: trimmed, lower-case, underscores and runs of spaces alike (endpoint_status = endpoint status). */
function probeKey(s: string): string {
	return s
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, " ");
}

/** Validate that a target is an http(s) URL; refuse local files and other schemes. */
function checkedUrl(url: string): URL {
	let parsed: URL;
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

async function readLimitedText(res: Response): Promise<string> {
	const declared = Number(res.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
		await res.body?.cancel().catch(() => undefined);
		throw new Error("response too large");
	}
	if (res.body === null) return await res.text();
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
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

async function call(url: string, init: RequestInit = {}): Promise<{ status: number; body: Json }> {
	checkedUrl(url);
	const key = process.env.NEURALOSD_API_KEY ?? process.env.NEURALOSD_API_TOKEN ?? "";
	const headers: Record<string, string> = {
		Accept: "application/json",
		...(init.headers as Record<string, string> | undefined),
	};
	if (key !== "") headers.Authorization = `Bearer ${key}`;
	let res: Response;
	try {
		res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
	} catch (e) {
		throw new Error(`neuralOSd: ${url} unreachable: ${e instanceof Error ? e.message : String(e)}`);
	}
	let text: string;
	try {
		text = await readLimitedText(res);
	} catch (e) {
		throw new Error(`neuralOSd: response from ${url} failed: ${e instanceof Error ? e.message : String(e)}`);
	}
	let body: Json = {};
	try {
		const parsed: unknown = text === "" ? {} : JSON.parse(text);
		body =
			parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
				? (parsed as Json)
				: { raw: text.slice(0, 500) };
	} catch {
		body = { raw: text.slice(0, 500) };
	}
	return { status: res.status, body };
}

export default defineFacet((host) => {
	thingServer(host, InstanceKind, {
		values: [Url, Label],
		implement: ({ thing, self, caller }) => {
			const url = Url.at(self, thing);
			const label = Label.at(self, thing);
			const base = () => {
				const raw = String(url.value.value).replace(/\/+$/, "");
				try {
					const parsed = new URL(raw);
					parsed.search = "";
					parsed.hash = "";
					return parsed.toString().replace(/\/+$/, "");
				} catch {
					return raw;
				}
			};
			const instanceName = () => {
				try {
					const parsed = new URL(base());
					const parts = parsed.pathname.split("/").filter(Boolean);
					return parts[parts.length - 1] ?? parsed.host;
				} catch {
					return base();
				}
			};
			const actor = () => {
				const p = caller as unknown as { name?: unknown; kind?: unknown };
				return (typeof p.name === "string" && p.name !== "" ? p.name : String(p.kind ?? "unknown")) || "unknown";
			};
			const get = (path: string) => call(base() + path);
			const post = (path: string, payload: unknown) =>
				call(base() + path, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				});
			return {
				url: () => url.value,
				label: () => label.value,
				health: async () => {
					const { status, body } = await get("/health");
					if (status < 200 || status >= 300) throw new Error(`neuralOSd: health answered HTTP ${status}`);
					if (typeof body.ok !== "boolean") throw new Error("neuralOSd: health answered unexpected JSON");
					const rawProbes = Number(body.probes ?? 0);
					return {
						ok: body.ok === true,
						ready: body.ready === true,
						degraded: body.degraded === true,
						probes: Number.isFinite(rawProbes) ? Math.max(0, Math.trunc(rawProbes)) : 0,
					};
				},
				catalog: async () => {
					const { status, body } = await get("/menu");
					if (status < 200 || status >= 300) throw new Error(`neuralOSd: menu answered HTTP ${status}`);
					if (!Array.isArray(body.menu)) throw new Error("neuralOSd: menu answer had no menu array");
					return body.menu;
				},
				describe: async ({ probe }) => {
					const { status, body } = await get(`/menu/${encodeURIComponent(probe)}`);
					if (status < 200 || status >= 300) throw new Error(`neuralOSd: probe ${probe} answered HTTP ${status}`);
					return body.probe ?? body;
				},
				query: async ({ question, refresh }: { question: string; refresh?: boolean }) => {
					let audited = false;
					const audit = (detail: string) => {
						if (audited) return;
						audited = true;
						appendAudit("neuralosd.ask", instanceName(), detail, actor());
					};
					const refused = (status: number, b: Json) =>
						status === 422 || (b.ok === false && b.code === "refused") || b.mode === "refused";
					try {
						const askBody = (text: string) =>
							refresh === true ? { question: text, refresh: true } : { question: text };
						let res = await post("/ask", askBody(question));
						let b = res.body;
						// The menu names probes in snake_case, but the router matches trigger phrases, not names:
						// a question that is exactly a probe's name is re-asked with that probe's first trigger.
						if (refused(res.status, b)) {
							const key = probeKey(question);
							// The lookup is best-effort: a menu that fails must keep the original refusal, not hide it behind an error.
							let menu: Array<{ name?: unknown; triggers?: unknown }> = [];
							try {
								const menuRes = await get("/menu");
								if (menuRes.status >= 200 && menuRes.status < 300 && Array.isArray(menuRes.body.menu)) {
									menu = menuRes.body.menu as Array<{ name?: unknown; triggers?: unknown }>;
								}
							} catch {
								// no menu now: keep the refusal the ask already gave
							}
							const hit = menu.find((p) => typeof p.name === "string" && probeKey(p.name) === key);
							const trigger =
								hit && Array.isArray(hit.triggers) && typeof hit.triggers[0] === "string"
									? (hit.triggers[0] as string)
									: undefined;
							if (trigger !== undefined) {
								res = await post("/ask", askBody(trigger));
								b = res.body;
							}
						}
						if (refused(res.status, b)) {
							const refusalReason = String(b.refusal_reason ?? b.refusalReason ?? "refused");
							audit(`${question} -> refused (${refusalReason})`);
							const out: {
								mode: string;
								resultsGate: string;
								refusalReason: string;
								refusal?: unknown;
								freshnessGate?: string;
								freshness?: unknown;
								dataAsOf?: string;
								staleProbe?: string;
								suggestions?: unknown;
								warnings?: unknown;
								audit?: unknown;
								codeHash?: string;
							} = {
								mode: "refused",
								resultsGate: "refused",
								refusalReason,
							};
							if (b.refusal !== undefined && b.refusal !== null) out.refusal = b.refusal;
							const vf = (b.verification ?? {}) as Json;
							if (typeof vf.freshness_gate === "string" && vf.freshness_gate !== "")
								out.freshnessGate = vf.freshness_gate;
							if (b.freshness !== undefined && b.freshness !== null) out.freshness = b.freshness;
							if (typeof b.data_as_of === "string" && b.data_as_of !== "") out.dataAsOf = b.data_as_of;
							if (typeof b.stale_probe === "string" && b.stale_probe !== "") out.staleProbe = b.stale_probe;
							if (b.suggestions !== undefined && b.suggestions !== null) out.suggestions = b.suggestions;
							if (b.warnings !== undefined && b.warnings !== null) out.warnings = b.warnings;
							if (b.audit !== undefined && b.audit !== null) out.audit = b.audit;
							if (typeof b.code_hash === "string" && b.code_hash !== "") out.codeHash = b.code_hash;
							return out;
						}
						if (res.status < 200 || res.status >= 300 || b.ok !== true) {
							const why = `HTTP ${res.status}${b.error ? `: ${String(b.error).slice(0, 200)}` : ""}`;
							audit(`${question} -> failed ${why}`);
							throw new Error(`neuralOSd: ask answered ${why}`);
						}
						let results: unknown = b.results ?? null;
						// The engine's verification is the answer's receipt: without it the gate is unknown, never assumed passed.
						let gate = "unknown";
						const asked = b.verification;
						if (asked !== null && typeof asked === "object") {
							const g = (asked as Json).results_gate;
							if (typeof g === "string" && g !== "") gate = g;
						}
						let durationMs: number | undefined =
							typeof b.duration_ms === "number" ? Math.round(b.duration_ms) : undefined;
						let probeCached: boolean | undefined =
							typeof b.probe_cached === "boolean" ? b.probe_cached : undefined;
						let truncated: unknown = b.truncated !== undefined && b.truncated !== null ? b.truncated : undefined;
						let envelope: Json | undefined;
						const rid = typeof b.request_id === "string" ? b.request_id : "";
						if (rid !== "") {
							try {
								const env = await get(`/requests/${encodeURIComponent(rid)}/envelope`);
								if (env.status >= 200 && env.status < 300 && env.body.ok !== false) {
									const e = (env.body.envelope ?? {}) as Json;
									envelope = e;
									const v = (e.verification ?? {}) as Json;
									if (typeof v.results_gate === "string" && v.results_gate !== "") gate = v.results_gate;
									if (e.results !== undefined) results = e.results;
									if (typeof e.latency_ms === "number") durationMs = Math.round(e.latency_ms);
									if (typeof e.probe_cached === "boolean") probeCached = e.probe_cached;
									if (e.truncated !== undefined && e.truncated !== null) truncated = e.truncated;
								}
							} catch {
								// the ask itself answered; the envelope is a nice-to-have
							}
						}
						const pick = (key: string): unknown =>
							envelope !== undefined && envelope[key] !== undefined ? envelope[key] : b[key];
						const pickStr = (key: string): string | undefined => {
							const v = pick(key);
							return typeof v === "string" && v !== "" ? v : undefined;
						};
						const pickBool = (key: string): boolean | undefined => {
							const v = pick(key);
							return typeof v === "boolean" ? v : undefined;
						};
						const pickNum = (key: string): number | undefined => {
							const v = pick(key);
							return typeof v === "number" ? Math.round(v) : undefined;
						};
						let freshnessGate: string | undefined;
						for (const src of [b, envelope]) {
							if (src === undefined) continue;
							const v = src.verification;
							if (v !== null && typeof v === "object") {
								const fg = (v as Json).freshness_gate;
								if (typeof fg === "string" && fg !== "") freshnessGate = fg;
							}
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
						const auditRef = pick("audit");
						const lineage = pick("lineage");
						const pluginEffects = pick("plugin_effects");
						const answer: {
							mode: string;
							resultsGate: string;
							probe?: string;
							durationMs?: number;
							results?: unknown;
							requestId?: string;
							probeCached?: boolean;
							truncated?: unknown;
							freshnessGate?: string;
							freshness?: unknown;
							dataAsOf?: string;
							summary?: string;
							headline?: unknown;
							warnings?: unknown;
							codeHash?: string;
							cached?: boolean;
							cachedAt?: string;
							checkedAt?: string;
							ageS?: number;
							timeout?: boolean;
							staleProbe?: string;
							suggestions?: unknown;
							audit?: unknown;
							lineage?: unknown;
							pluginEffects?: unknown;
						} = {
							mode: String(b.mode ?? "deterministic"),
							resultsGate: gate,
						};
						if (typeof b.probe === "string") answer.probe = b.probe;
						if (durationMs !== undefined) answer.durationMs = durationMs;
						if (results !== null) answer.results = results;
						if (rid !== "") answer.requestId = rid;
						if (probeCached !== undefined) answer.probeCached = probeCached;
						if (truncated !== undefined) answer.truncated = truncated;
						if (freshnessGate !== undefined) answer.freshnessGate = freshnessGate;
						if (freshness !== undefined && freshness !== null) answer.freshness = freshness;
						if (dataAsOf !== undefined) answer.dataAsOf = dataAsOf;
						if (summary !== undefined) answer.summary = summary;
						if (headline !== undefined && headline !== null) answer.headline = headline;
						if (warnings !== undefined && warnings !== null) answer.warnings = warnings;
						if (codeHash !== undefined) answer.codeHash = codeHash;
						if (cached !== undefined) answer.cached = cached;
						if (cachedAt !== undefined) answer.cachedAt = cachedAt;
						if (checkedAt !== undefined) answer.checkedAt = checkedAt;
						if (ageS !== undefined) answer.ageS = ageS;
						if (timeout !== undefined) answer.timeout = timeout;
						if (staleProbe !== undefined) answer.staleProbe = staleProbe;
						if (suggestions !== undefined && suggestions !== null) answer.suggestions = suggestions;
						if (auditRef !== undefined && auditRef !== null) answer.audit = auditRef;
						if (lineage !== undefined && lineage !== null) answer.lineage = lineage;
						if (pluginEffects !== undefined && pluginEffects !== null) answer.pluginEffects = pluginEffects;
						const what =
							typeof answer.probe === "string"
								? `probe ${answer.probe}, results_gate ${answer.resultsGate}`
								: `results_gate ${answer.resultsGate}`;
						audit(`${question} -> ${what}`);
						return answer;
					} catch (e) {
						const why = e instanceof Error ? e.message : String(e);
						audit(`${question} -> failed: ${why.slice(0, 200)}`);
						throw e;
					}
				},
			};
		},
		/** A new instance's url and label, before the commit that makes it; a throw makes nothing. */
		making: async ({ thing, input }, ctx) => {
			checkedUrl(input.url.trim());
			await Url.start(thing, input.url.trim(), ctx);
			await Label.start(thing, input.label ?? "", ctx);
		},
	});
});
