// The instance kind on the server: HTTP calls to the neuralOSd /v1 API (one `neuralosd serve` for many instances).
// The API key comes from NEURALOSD_API_KEY (or NEURALOSD_API_TOKEN); a loopback serve may run without one.
// Every ask — verified answer or refusal — appends one line to the shared audit trail (the record.py / hyp.audit-trail
// hash-chained events.jsonl; OLU_AUDIT_EVENTS overrides the path; best-effort, never fails the ask).
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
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

const TIMEOUT_MS = Number(process.env.NEURALOSD_TIMEOUT_MS ?? 120_000);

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

/** Appends one chained entry; best-effort (an audit write never fails an ask). */
function appendAudit(action: string, subject: string, detail: string, actor: string): void {
	try {
		const path = auditPath();
		mkdirSync(dirname(path), { recursive: true });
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
		const e = { seq: seq + 1, at: Date.now(), actor, action, subject, detail };
		appendFileSync(path, `${JSON.stringify({ ...e, prev, hash: hashOf(prev, e) })}\n`);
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

async function call(url: string, init: RequestInit = {}): Promise<{ status: number; body: Json }> {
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
	const text = await res.text();
	let body: Json = {};
	try {
		body = text === "" ? {} : (JSON.parse(text) as Json);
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
			const base = () => String(url.value.value).replace(/\/+$/, "");
			const instanceName = () => base().split("/").pop() ?? "";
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
					return {
						ok: body.ok === true,
						ready: body.ready === true,
						degraded: body.degraded === true,
						probes: Number(body.probes ?? 0),
					};
				},
				catalog: async () => {
					const { status, body } = await get("/menu");
					if (status < 200 || status >= 300) throw new Error(`neuralOSd: menu answered HTTP ${status}`);
					return Array.isArray(body.menu) ? body.menu : [];
				},
				describe: async ({ probe }) => {
					const { status, body } = await get(`/menu/${encodeURIComponent(probe)}`);
					if (status < 200 || status >= 300) throw new Error(`neuralOSd: probe ${probe} answered HTTP ${status}`);
					return body.probe ?? body;
				},
				query: async ({ question }) => {
					let res = await post("/ask", { question });
					let b = res.body;
					// The menu names probes in snake_case, but the router matches trigger phrases, not names:
					// a question that is exactly a probe's name is re-asked with that probe's first trigger.
					if (res.status === 422 || (b.ok === false && b.code === "refused")) {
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
							res = await post("/ask", { question: trigger });
							b = res.body;
						}
					}
					if (res.status === 422 || (b.ok === false && b.code === "refused")) {
						const refusalReason = String(b.refusal_reason ?? "refused");
						appendAudit("neuralosd.ask", instanceName(), `${question} -> refused (${refusalReason})`, actor());
						return {
							mode: "refused",
							resultsGate: "refused",
							refusalReason,
						};
					}
					if (res.status < 200 || res.status >= 300 || b.ok !== true) {
						throw new Error(
							`neuralOSd: ask answered HTTP ${res.status}${b.error ? `: ${String(b.error).slice(0, 200)}` : ""}`,
						);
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
					const rid = typeof b.request_id === "string" ? b.request_id : "";
					if (rid !== "") {
						try {
							const env = await get(`/requests/${encodeURIComponent(rid)}/envelope`);
							const e = (env.body.envelope ?? {}) as Json;
							const v = (e.verification ?? {}) as Json;
							if (typeof v.results_gate === "string" && v.results_gate !== "") gate = v.results_gate;
							if (e.results !== undefined) results = e.results;
							if (typeof e.latency_ms === "number") durationMs = Math.round(e.latency_ms);
						} catch {
							// the ask itself answered; the envelope is a nice-to-have
						}
					}
					const answer: {
						mode: string;
						resultsGate: string;
						probe?: string;
						durationMs?: number;
						results?: unknown;
					} = {
						mode: String(b.mode ?? "deterministic"),
						resultsGate: gate,
					};
					if (typeof b.probe === "string") answer.probe = b.probe;
					if (durationMs !== undefined) answer.durationMs = durationMs;
					if (results !== null) answer.results = results;
					const what =
						typeof answer.probe === "string"
							? `probe ${answer.probe}, results_gate ${answer.resultsGate}`
							: `results_gate ${answer.resultsGate}`;
					appendAudit("neuralosd.ask", instanceName(), `${question} -> ${what}`, actor());
					return answer;
				},
			};
		},
		/** A new instance's url and label, before the commit that makes it; a throw makes nothing. */
		making: async ({ thing, input }, ctx) => {
			await Url.start(thing, input.url, ctx);
			await Label.start(thing, input.label ?? "", ctx);
		},
	});
});
