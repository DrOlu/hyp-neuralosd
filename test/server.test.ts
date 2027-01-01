// The instance kind on the server: ask / health / catalog / describe go to the neuralOSd /v1 API (a fake engine here);
// a refusal is a result, not an error; a Viewer reads but cannot ask; an unreachable engine is an error.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { InstanceKind } from "../contract.ts";
import { neuralosdPlugin } from "../plugin.ts";
import instanceServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
let k: KindServer<typeof InstanceKind>;
let engine: Server;
let base = "";
let auditFile = "";
let askCalls: string[] = [];
let askBodies: Array<{ question?: string; refresh?: boolean }> = [];
let menuFails = false;
let menuMalformed = false;

beforeEach(async () => {
	auditFile = join(mkdtempSync(join(tmpdir(), "nosd-audit-")), "events.jsonl");
	process.env.OLU_AUDIT_EVENTS = auditFile;
	askCalls = [];
	askBodies = [];
	menuFails = false;
	menuMalformed = false;
	engine = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const send = (code: number, body: unknown) => {
			res.writeHead(code, { "Content-Type": "application/json" });
			res.end(JSON.stringify(body));
		};
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/health")
			return send(200, { ok: true, ready: true, degraded: false, instance: "demo", probes: 3 });
		if (req.method === "GET" && url.pathname === "/v1/instances/bad/health") {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end("null");
			return;
		}
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/menu") {
			if (menuFails) return send(500, { error: "menu down" });
			if (menuMalformed) return send(200, { ok: true, menu: "not-an-array" });
			return send(200, {
				ok: true,
				menu: [
					{
						name: "count_records",
						description: "Counts the records.",
						triggers: ["how many records are there", "count the records"],
					},
					{ name: "peek", description: "Shows the first records." },
					{
						name: "endpoint_status",
						description: "Endpoint status.",
						triggers: ["endpoint link status", "is the endpoint up"],
					},
				],
			});
		}
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/menu/count_records")
			return send(200, { ok: true, probe: { name: "count_records", description: "Counts the records." } });
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/requests/req_1/envelope")
			return send(200, {
				ok: true,
				request_id: "req_1",
				envelope: {
					probe: "count_records",
					mode: "deterministic",
					results: [{ count: 42 }],
					latency_ms: 21,
					verification: { level: "execution", executed: true, results_gate: "passed" },
				},
			});
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/requests/req_c/envelope")
			return send(200, {
				ok: true,
				request_id: "req_c",
				envelope: {
					probe: "count_records",
					mode: "deterministic",
					results: [{ count: 99 }],
					latency_ms: 4,
					probe_cached: true,
					truncated: { why: "row_limit", total: 500 },
					verification: { level: "execution", executed: true, results_gate: "passed" },
				},
			});
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/requests/req_f/envelope")
			return send(200, {
				ok: true,
				request_id: "req_f",
				envelope: {
					probe: "count_records",
					mode: "deterministic",
					results: [{ count: 42 }],
					latency_ms: 11,
					verification: { level: "execution", executed: true, results_gate: "passed", freshness_gate: "passed" },
					freshness: { state: "fresh", age_seconds: 5, max_age_s: 86400, checked_at: "2027-01-01T00:00:00Z" },
					data_as_of: "2026-12-31T00:00:00+01:00",
					summary: "Count is 42",
					headline: { count: 42 },
					warnings: [{ code: "naive_timestamp", path: "results[0].x" }],
					code_hash: "abc123",
					cached: false,
					cached_at: "2027-01-01T00:00:00Z",
					checked_at: "2027-01-01T00:00:02Z",
					age_s: 3,
					timeout: false,
					audit: { seq: 7, hash: "h" },
					lineage: { probe: "count_records" },
					plugin_effects: [{ plugin: "p", effect: "transform" }],
				},
			});
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/requests/req_2/envelope")
			return send(200, {
				ok: true,
				request_id: "req_2",
				envelope: {
					probe: "endpoint_status",
					mode: "deterministic",
					results: [{ status: "UP" }],
					latency_ms: 17,
					verification: { level: "execution", executed: true, results_gate: "passed" },
				},
			});
		if (req.method === "POST" && url.pathname === "/v1/instances/demo/ask") {
			let raw = "";
			req.on("data", (c) => {
				raw += c;
			});
			req.on("end", () => {
				const parsed = JSON.parse(raw === "" ? "{}" : raw) as { question?: string; refresh?: boolean };
				const q = String(parsed.question ?? "");
				askCalls.push(q);
				askBodies.push(parsed);
				const key = q
					.trim()
					.toLowerCase()
					.replace(/[\s_]+/g, " ");
				if (key === "endpoint status")
					return send(422, {
						ok: false,
						code: "refused",
						request_id: "req_r",
						instance: "demo",
						refusal_reason: "no_probe_matches",
						message: "refused (no_probe_matches): the menu cannot answer this confidently",
						refusal: {
							code: "no_probe_matches",
							retryable: true,
							hint: "Try a probe from the catalog",
							next_actions: ["search", "catalog"],
							missing_args: [{ name: "host", type: "string" }],
							probe_hint: "endpoint_status",
						},
					});
				if (q === "fresh answer question")
					return send(200, {
						ok: true,
						request_id: "req_f",
						instance: "demo",
						probe: "count_records",
						mode: "deterministic",
						results: [{ count: 42 }],
						duration_ms: 11,
					});
				if (q === "stale refusal question")
					return send(422, {
						ok: false,
						code: "refused",
						mode: "refused",
						refusal_reason: "stale_data",
						stale_probe: "availability_today",
						freshness: { state: "stale", age_seconds: 4773600 },
						data_as_of: "2026-10-29T00:00:00+01:00",
						verification: { level: "execution", executed: true, results_gate: "passed", freshness_gate: "stale" },
						suggestions: [
							{
								probe: "availability_today",
								description: "Availability today",
								score: 2.1,
								trigger_hint: "availability today",
							},
						],
						error: "refused (stale_data)",
					});
				if (q === "cached truncated question")
					return send(200, {
						ok: true,
						request_id: "req_c",
						instance: "demo",
						probe: "count_records",
						mode: "deterministic",
						results: [{ count: 99 }],
						duration_ms: 4,
						probe_cached: true,
						truncated: { why: "row_limit", total: 500 },
					});
				if (q === "refused with 200")
					return send(200, { ok: true, mode: "refused", refusal_reason: "low_confidence" });
				if (q === "boom") return send(500, { ok: false, error: "engine down" });
				if (q === "endpoint link status")
					return send(200, {
						ok: true,
						request_id: "req_2",
						instance: "demo",
						probe: "endpoint_status",
						mode: "deterministic",
						results: [{ status: "UP" }],
						duration_ms: 15.2,
					});
				if (q === "no envelope question")
					return send(200, {
						ok: true,
						request_id: "req_noenv",
						instance: "demo",
						probe: "count_records",
						mode: "deterministic",
						results: [{ count: 1 }],
						duration_ms: 9,
					});
				if (q === "how many records are there" || q === "count the records")
					return send(200, {
						ok: true,
						request_id: "req_1",
						instance: "demo",
						probe: "count_records",
						mode: "deterministic",
						refusal_reason: null,
						results: [{ count: 42 }],
						duration_ms: 12.3,
					});
				return send(422, {
					ok: false,
					code: "refused",
					request_id: "req_r",
					instance: "demo",
					refusal_reason: "no_probe_matches",
					message: "refused (no_probe_matches): the menu cannot answer this confidently",
					refusal: {
						code: "no_probe_matches",
						retryable: true,
						hint: "Try a probe from the catalog",
						next_actions: ["search", "catalog"],
						missing_args: [{ name: "host", type: "string" }],
						probe_hint: "endpoint_status",
					},
				});
			});
			return;
		}
		send(404, { ok: false, error: "not found" });
	});
	await new Promise<void>((resolve) => engine.listen(0, "127.0.0.1", resolve));
	const addr = engine.address();
	const port = typeof addr === "object" && addr !== null ? addr.port : 0;
	base = `http://127.0.0.1:${port}/v1/instances/demo`;
	k = await kindServer({ name: neuralosdPlugin.name, root: ROOT, server: instanceServer }, InstanceKind, context);
});
afterEach(async () => {
	delete process.env.OLU_AUDIT_EVENTS;
	k.close();
	await new Promise<void>((resolve) => engine.close(() => resolve()));
});

it("reads health, catalog and describe, and asks a question (Participant: ask tick)", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		assert.equal(ref.label!.value, "Demo");
		assert.equal(ref.url!.value, base);
		const h = await ref.health!({}, ctx);
		assert.equal(h.ok, true);
		assert.equal(h.ready, true);
		assert.equal(h.probes, 3);
		const menu = await ref.catalog!({}, ctx);
		assert.equal(Array.isArray(menu) ? menu.length : -1, 3);
		const p = await ref.describe!({ probe: "count_records" }, ctx);
		assert.equal((p as { name?: string }).name, "count_records");
		const a = await ref.query!({ question: "how many records are there" }, ctx);
		assert.equal(a.probe, "count_records");
		assert.equal(a.mode, "deterministic");
		assert.equal(a.resultsGate, "passed");
		assert.equal(a.durationMs, 21);
		assert.deepEqual(a.results, [{ count: 42 }]);
	});
});

it("returns a refusal as a result, not an error", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "what is the airspeed velocity of an unladen swallow?" }, ctx);
		assert.equal(a.mode, "refused");
		assert.equal(a.resultsGate, "refused");
		assert.equal(a.refusalReason, "no_probe_matches");
		assert.equal(a.probe, undefined);
		assert.deepEqual(a.refusal, {
			code: "no_probe_matches",
			retryable: true,
			hint: "Try a probe from the catalog",
			next_actions: ["search", "catalog"],
			missing_args: [{ name: "host", type: "string" }],
			probe_hint: "endpoint_status",
		});
	});
});

it("passes requestId, probeCached and truncated metadata through from the ask/envelope", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "cached truncated question" }, ctx);
		assert.equal(a.mode, "deterministic");
		assert.equal(a.resultsGate, "passed");
		assert.equal(a.requestId, "req_c");
		assert.equal(a.probeCached, true);
		assert.deepEqual(a.truncated, { why: "row_limit", total: 500 });
	});
});

it("passes freshness, summary, warnings, cache, audit and lineage metadata from the envelope", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "fresh answer question" }, ctx);
		assert.equal(a.mode, "deterministic");
		assert.equal(a.resultsGate, "passed");
		assert.equal(a.freshnessGate, "passed");
		assert.deepEqual(a.freshness, {
			state: "fresh",
			age_seconds: 5,
			max_age_s: 86400,
			checked_at: "2027-01-01T00:00:00Z",
		});
		assert.equal(a.dataAsOf, "2026-12-31T00:00:00+01:00");
		assert.equal(a.summary, "Count is 42");
		assert.deepEqual(a.headline, { count: 42 });
		assert.deepEqual(a.warnings, [{ code: "naive_timestamp", path: "results[0].x" }]);
		assert.equal(a.codeHash, "abc123");
		assert.equal(a.cached, false);
		assert.equal(a.cachedAt, "2027-01-01T00:00:00Z");
		assert.equal(a.checkedAt, "2027-01-01T00:00:02Z");
		assert.equal(a.ageS, 3);
		assert.equal(a.timeout, false);
		assert.deepEqual(a.audit, { seq: 7, hash: "h" });
		assert.deepEqual(a.lineage, { probe: "count_records" });
		assert.deepEqual(a.pluginEffects, [{ plugin: "p", effect: "transform" }]);
	});
});

it("passes stale refusal freshness, staleProbe and suggestions through", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "stale refusal question" }, ctx);
		assert.equal(a.mode, "refused");
		assert.equal(a.resultsGate, "refused");
		assert.equal(a.refusalReason, "stale_data");
		assert.equal(a.freshnessGate, "stale");
		assert.equal(a.staleProbe, "availability_today");
		assert.equal(a.dataAsOf, "2026-10-29T00:00:00+01:00");
		assert.deepEqual(a.freshness, { state: "stale", age_seconds: 4773600 });
		assert.deepEqual(a.suggestions, [
			{
				probe: "availability_today",
				description: "Availability today",
				score: 2.1,
				trigger_hint: "availability today",
			},
		]);
	});
});

it("passes refresh=true in the ask body when asked to refresh", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		await ref.query!({ question: "how many records are there", refresh: true }, ctx);
		await ref.query!({ question: "how many records are there" }, ctx);
	});
	assert.equal(askBodies[0]?.refresh, true);
	assert.equal(askBodies[0]?.question, "how many records are there");
	assert.equal(askBodies[1]?.refresh, undefined);
});

it("treats a 200 refusal answer as a refusal with its reason and audits it", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "refused with 200" }, ctx);
		assert.equal(a.mode, "refused");
		assert.equal(a.resultsGate, "refused");
		assert.equal(a.refusalReason, "low_confidence");
	});
	const entry = JSON.parse(readFileSync(auditFile, "utf8").trim()) as { detail: string };
	assert.match(entry.detail, /refused \(low_confidence\)/);
});

it("audits a failed ask and rejects a malformed health answer instead of reporting not-ready", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		await assert.rejects(() => ref.query!({ question: "boom" }, ctx), /HTTP 500: engine down/);
	});
	const entry = JSON.parse(readFileSync(auditFile, "utf8").trim()) as { detail: string };
	assert.match(entry.detail, /failed HTTP 500: engine down/);
	const bad = await k.thingIn(k.pi, "bad", { url: base.replace("/demo", "/bad"), label: "Bad" });
	await k.role(k.pi, bad, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, bad, async (ref, ctx) => {
		await assert.rejects(() => ref.health!({}, ctx), /health answered unexpected JSON/);
	});
});

it("re-asks a question that is exactly a probe's name with that probe's first trigger", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	askCalls = [];
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "endpoint_status" }, ctx);
		assert.equal(a.mode, "deterministic");
		assert.equal(a.probe, "endpoint_status");
		assert.equal(a.resultsGate, "passed");
		assert.deepEqual(a.results, [{ status: "UP" }]);
		assert.equal(a.durationMs, 17);
	});
	assert.deepEqual(askCalls, ["endpoint_status", "endpoint link status"]);
	const entry = JSON.parse(readFileSync(auditFile, "utf8").trim()) as { detail: string };
	assert.match(entry.detail, /^endpoint_status -> probe endpoint_status, results_gate passed$/);
});

it("treats a probe name written with spaces like its snake_case name", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	askCalls = [];
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "  Endpoint Status " }, ctx);
		assert.equal(a.mode, "deterministic");
		assert.equal(a.probe, "endpoint_status");
	});
	assert.deepEqual(askCalls, ["  Endpoint Status ", "endpoint link status"]);
});

it("refuses a non-probe-name question after one /ask, with no re-ask", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	askCalls = [];
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "what is the weather" }, ctx);
		assert.equal(a.mode, "refused");
		assert.equal(a.refusalReason, "no_probe_matches");
	});
	assert.deepEqual(askCalls, ["what is the weather"]);
});

it("keeps the original refusal when a probe-name question matches no probe in the menu", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	askCalls = [];
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "ghost_probe" }, ctx);
		assert.equal(a.mode, "refused");
		assert.equal(a.resultsGate, "refused");
		assert.equal(a.refusalReason, "no_probe_matches");
	});
	assert.deepEqual(askCalls, ["ghost_probe"]);
});

it("keeps the original refusal when the menu lookup fails", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	menuFails = true;
	askCalls = [];
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "what is the airspeed velocity of an unladen swallow?" }, ctx);
		assert.equal(a.mode, "refused");
		assert.equal(a.resultsGate, "refused");
		assert.equal(a.refusalReason, "no_probe_matches");
	});
	assert.deepEqual(askCalls, ["what is the airspeed velocity of an unladen swallow?"]);
});

it("answers resultsGate unknown when the ask has no envelope", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		const a = await ref.query!({ question: "no envelope question" }, ctx);
		assert.equal(a.mode, "deterministic");
		assert.equal(a.resultsGate, "unknown");
		assert.equal(a.probe, "count_records");
	});
	const lines = readFileSync(auditFile, "utf8").trim().split("\n");
	assert.match(lines[0] ?? "", /results_gate unknown/);
});

it("lets a Viewer read health, catalog and describe, not ask", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "viewer");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		assert.equal(ref.query, undefined);
		const h = await ref.health!({}, ctx);
		assert.equal(h.ok, true);
	});
});

it("reports an unreachable engine as an error", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "dead", { url: "http://127.0.0.1:1/v1/instances/demo", label: "Dead" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		await assert.rejects(() => ref.health!({}, ctx), /neuralOSd/);
	});
});

it("appends one hash-chained line per ask to the audit trail", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		await ref.query!({ question: "how many records are there" }, ctx);
		await ref.query!({ question: "what is the airspeed velocity of an unladen swallow?" }, ctx);
	});
	const lines = readFileSync(auditFile, "utf8")
		.split("\n")
		.filter((l) => l.trim() !== "");
	assert.equal(lines.length, 2);
	type Entry = {
		seq: number;
		at: number;
		actor: string;
		action: string;
		subject: string;
		detail: string;
		prev: string;
		hash: string;
	};
	const e1 = JSON.parse(lines[0] ?? "{}") as Entry;
	const e2 = JSON.parse(lines[1] ?? "{}") as Entry;
	const sha = (prev: string, e: Entry) =>
		createHash("sha256").update([prev, e.seq, e.at, e.actor, e.action, e.subject, e.detail].join("\n")).digest("hex");
	assert.equal(e1.seq, 1);
	assert.equal(e1.prev, "0".repeat(64));
	assert.equal(e1.action, "neuralosd.ask");
	assert.equal(e1.subject, "demo");
	assert.equal(e1.actor, "person");
	assert.match(e1.detail, /how many records are there -> probe count_records, results_gate passed/);
	assert.equal(e1.hash, sha(e1.prev, e1));
	assert.equal(e2.seq, 2);
	assert.equal(e2.prev, e1.hash);
	assert.match(e2.detail, /refused \(no_probe_matches\)/);
	assert.equal(e2.hash, sha(e2.prev, e2));
});

it("rejects a malformed menu instead of reporting an empty catalog", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "viewer");
	menuMalformed = true;
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		await assert.rejects(() => ref.catalog!({}, ctx), /no menu array/);
	});
});

it("refuses a non-http(s) URL when making an instance", async () => {
	await assert.rejects(
		() => k.thingIn(k.pi, "bad", { url: "ftp://127.0.0.1/v1/instances/demo", label: "Bad" }),
		/must use http or https/,
	);
});

it("keeps the audit chain intact when two asks append at the same time", async () => {
	const ann = await k.person("Ann");
	const inst = await k.thingIn(k.pi, "demo", { url: base, label: "Demo" });
	await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, inst, async (ref, ctx) => {
		await Promise.all([
			ref.query!({ question: "how many records are there" }, ctx),
			ref.query!({ question: "what is the weather" }, ctx),
		]);
	});
	const lines = readFileSync(auditFile, "utf8").trim().split("\n");
	assert.equal(lines.length, 2);
	const rows = lines.map((l) => JSON.parse(l) as { seq: number; prev: string; hash: string });
	assert.deepEqual(
		rows.map((r) => r.seq).sort((a, b) => a - b),
		[1, 2],
	);
});
