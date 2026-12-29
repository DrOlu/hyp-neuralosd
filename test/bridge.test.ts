// The MCP bridge (bin/neuralosd-bridge.mjs) on a fake /v1 engine: initialize, tools/list (4 tools with an instance
// argument), ask (verified answer), ask (refusal), catalog — spoken over stdio JSON-RPC like an MCP client does.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";

const BRIDGE = fileURLToPath(new URL("../bin/neuralosd-bridge.mjs", import.meta.url));
let engine: Server;
let root = "";
let auditFile = "";

before(async () => {
	auditFile = join(mkdtempSync(join(tmpdir(), "nosd-bridge-audit-")), "events.jsonl");
	engine = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const send = (code: number, body: unknown) => {
			res.writeHead(code, { "Content-Type": "application/json" });
			res.end(JSON.stringify(body));
		};
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/health")
			return send(200, { ok: true, ready: true, degraded: false, instance: "demo", probes: 2 });
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/menu")
			return send(200, {
				ok: true,
				menu: [
					{ name: "count_records", triggers: ["how many records are there"] },
					{ name: "peek" },
					{ name: "endpoint_status", triggers: ["endpoint link status"] },
				],
			});
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/menu/count_records")
			return send(200, { ok: true, probe: { name: "count_records" } });
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/requests/req_c/envelope")
			return send(200, {
				ok: true,
				envelope: {
					probe: "count_records",
					mode: "deterministic",
					results: [{ count: 99 }],
					latency_ms: 4,
					probe_cached: true,
					truncated: { why: "row_limit" },
					verification: { results_gate: "passed" },
				},
			});
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/requests/req_2/envelope")
			return send(200, {
				ok: true,
				envelope: {
					probe: "endpoint_status",
					mode: "deterministic",
					results: [{ status: "UP" }],
					latency_ms: 17,
					verification: { results_gate: "passed" },
				},
			});
		if (req.method === "GET" && url.pathname === "/v1/instances/demo/requests/req_1/envelope")
			return send(200, {
				ok: true,
				envelope: {
					probe: "count_records",
					mode: "deterministic",
					results: [{ count: 388 }],
					latency_ms: 21,
					verification: { results_gate: "passed" },
				},
			});
		if (req.method === "POST" && url.pathname === "/v1/instances/demo/ask") {
			let raw = "";
			req.on("data", (c) => {
				raw += c;
			});
			req.on("end", () => {
				const q = String((JSON.parse(raw === "" ? "{}" : raw) as { question?: string }).question ?? "");
				if (q === "endpoint_status")
					return send(422, { ok: false, code: "refused", refusal_reason: "no_probe_matches" });
				if (q === "endpoint link status")
					return send(200, {
						ok: true,
						request_id: "req_2",
						probe: "endpoint_status",
						mode: "deterministic",
						results: [{ status: "UP" }],
						duration_ms: 15,
					});
				if (q === "no envelope question")
					return send(200, {
						ok: true,
						request_id: "req_noenv",
						probe: "count_records",
						mode: "deterministic",
						results: [{ count: 7 }],
						duration_ms: 9,
					});
				if (q.includes("swallow"))
					return send(422, {
						ok: false,
						code: "refused",
						refusal_reason: "no_probe_matches",
						refusal: {
							code: "no_probe_matches",
							retryable: true,
							hint: "Try a probe from the catalog",
							next_actions: ["search", "catalog"],
							missing_args: [{ name: "host", type: "string" }],
						},
					});
				if (q === "cached truncated question")
					return send(200, {
						ok: true,
						request_id: "req_c",
						probe: "count_records",
						mode: "deterministic",
						results: [{ count: 99 }],
						duration_ms: 4,
						probe_cached: true,
						truncated: { why: "row_limit" },
					});
				return send(200, {
					ok: true,
					request_id: "req_1",
					probe: "count_records",
					mode: "deterministic",
					results: [{ count: 388 }],
					duration_ms: 12,
				});
			});
			return;
		}
		send(404, { ok: false, error: "not found" });
	});
	await new Promise<void>((resolve) => engine.listen(0, "127.0.0.1", resolve));
	const addr = engine.address();
	root = `http://127.0.0.1:${typeof addr === "object" && addr !== null ? addr.port : 0}`;
});
after(async () => {
	await new Promise<void>((resolve) => engine.close(() => resolve()));
});

function rpc(requests: unknown[], expectIds: number[]): Promise<Map<number, Record<string, unknown>>> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [BRIDGE], {
			env: { ...process.env, NEURALOSD_URL: root, NEURALOSD_API_KEY: "", OLU_AUDIT_EVENTS: auditFile },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let out = "";
		let err = "";
		const timer = setTimeout(() => {
			child.kill();
			reject(new Error(`bridge timed out; stderr=${err.slice(0, 300)}`));
		}, 20000);
		child.stdout.on("data", (d) => {
			out += String(d);
		});
		child.stderr.on("data", (d) => {
			err += String(d);
		});
		child.on("error", (e) => {
			clearTimeout(timer);
			reject(e);
		});
		child.on("close", () => {
			clearTimeout(timer);
			const byId = new Map<number, Record<string, unknown>>();
			for (const line of out.split("\n")) {
				if (line.trim() === "") continue;
				const j = JSON.parse(line) as { id?: number };
				if (typeof j.id === "number") byId.set(j.id, j as Record<string, unknown>);
			}
			const missing = expectIds.filter((id) => !byId.has(id));
			if (missing.length > 0) reject(new Error(`missing ids ${missing.join(",")}; stderr=${err.slice(0, 300)}`));
			else resolve(byId);
		});
		child.stdin.write(`${requests.map((r) => JSON.stringify(r)).join("\n")}\n`);
		child.stdin.end();
	});
}

it("bridges initialize, tools/list, ask (answer and refusal), catalog, describe and health over stdio MCP", async () => {
	const res = await rpc(
		[
			{
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } },
			},
			{ jsonrpc: "2.0", method: "notifications/initialized" },
			{ jsonrpc: "2.0", id: 2, method: "tools/list" },
			{
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: { name: "ask", arguments: { instance: "demo", question: "how many records are there" } },
			},
			{
				jsonrpc: "2.0",
				id: 4,
				method: "tools/call",
				params: { name: "ask", arguments: { instance: "demo", question: "what is an unladen swallow?" } },
			},
			{ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "catalog", arguments: { instance: "demo" } } },
			{
				jsonrpc: "2.0",
				id: 6,
				method: "tools/call",
				params: { name: "describe", arguments: { instance: "demo", probe: "count_records" } },
			},
			{ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "health", arguments: { instance: "demo" } } },
			{
				jsonrpc: "2.0",
				id: 8,
				method: "tools/call",
				params: { name: "ask", arguments: { instance: "demo", question: "endpoint_status" } },
			},
			{
				jsonrpc: "2.0",
				id: 9,
				method: "tools/call",
				params: { name: "ask", arguments: { instance: "demo", question: "no envelope question" } },
			},
			{
				jsonrpc: "2.0",
				id: 10,
				method: "tools/call",
				params: { name: "ask", arguments: { instance: "demo", question: "cached truncated question" } },
			},
		],
		[1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
	);
	const init = res.get(1) as { result: { serverInfo: { name: string }; capabilities: unknown } };
	assert.equal(init.result.serverInfo.name, "neuralosd-bridge");
	const list = res.get(2) as { result: { tools: Array<{ name: string; inputSchema: { required?: string[] } }> } };
	assert.deepEqual(
		list.result.tools.map((t) => t.name),
		["ask", "catalog", "describe", "health"],
	);
	assert.deepEqual(list.result.tools[0]?.inputSchema.required, ["instance", "question"]);
	const ans = res.get(3) as { result: { isError?: boolean; structuredContent?: Record<string, unknown> } };
	assert.equal(ans.result.isError, undefined);
	assert.equal(ans.result.structuredContent?.probe, "count_records");
	assert.equal(ans.result.structuredContent?.resultsGate, "passed");
	assert.deepEqual(ans.result.structuredContent?.results, [{ count: 388 }]);
	const ref = res.get(4) as { result: { structuredContent?: Record<string, unknown> } };
	assert.equal(ref.result.structuredContent?.mode, "refused");
	assert.equal(ref.result.structuredContent?.refusalReason, "no_probe_matches");
	assert.deepEqual(ref.result.structuredContent?.refusal, {
		code: "no_probe_matches",
		retryable: true,
		hint: "Try a probe from the catalog",
		next_actions: ["search", "catalog"],
		missing_args: [{ name: "host", type: "string" }],
	});
	const cat = res.get(5) as { result: { structuredContent?: { menu: unknown[] } } };
	assert.equal(cat.result.structuredContent?.menu.length, 3);
	const desc = res.get(6) as { result: { structuredContent?: { probe: { name?: string } } } };
	assert.equal(desc.result.structuredContent?.probe.name, "count_records");
	const h = res.get(7) as { result: { structuredContent?: { ok: boolean; probes: number } } };
	assert.equal(h.result.structuredContent?.ok, true);
	assert.equal(h.result.structuredContent?.probes, 2);
	const reask = res.get(8) as { result: { structuredContent?: Record<string, unknown> } };
	assert.equal(reask.result.structuredContent?.probe, "endpoint_status");
	assert.equal(reask.result.structuredContent?.resultsGate, "passed");
	const noenv = res.get(9) as { result: { structuredContent?: Record<string, unknown> } };
	assert.equal(noenv.result.structuredContent?.resultsGate, "unknown");
	const meta = res.get(10) as { result: { structuredContent?: Record<string, unknown> } };
	assert.equal(meta.result.structuredContent?.resultsGate, "passed");
	assert.equal(meta.result.structuredContent?.requestId, "req_c");
	assert.equal(meta.result.structuredContent?.probeCached, true);
	assert.deepEqual(meta.result.structuredContent?.truncated, { why: "row_limit" });
	const audit = readFileSync(auditFile, "utf8").trim().split("\n");
	assert.equal(audit.length, 5);
	assert.match(audit[0] ?? "", /probe count_records, results_gate passed/);
	assert.match(audit[1] ?? "", /refused \(no_probe_matches\)/);
	assert.match(audit[2] ?? "", /endpoint_status -> probe endpoint_status, results_gate passed/);
	assert.match(audit[3] ?? "", /results_gate unknown/);
});
