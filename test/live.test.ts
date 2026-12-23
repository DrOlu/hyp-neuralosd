// Live check against a real `neuralosd serve` (single-instance /v1 API). Skipped unless NEURALOSD_LIVE_URL is set:
//   NEURALOSD_LIVE_URL=http://127.0.0.1:18701/v1/instances/enron npm test
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { InstanceKind } from "../contract.ts";
import { neuralosdPlugin } from "../plugin.ts";
import instanceServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const url = process.env.NEURALOSD_LIVE_URL ?? "";
let k: KindServer<typeof InstanceKind>;

before(async () => {
	if (url === "") return;
	process.env.OLU_AUDIT_EVENTS = join(mkdtempSync(join(tmpdir(), "nosd-live-audit-")), "events.jsonl");
	k = await kindServer({ name: neuralosdPlugin.name, root: ROOT, server: instanceServer }, InstanceKind, context);
});
after(() => {
	delete process.env.OLU_AUDIT_EVENTS;
	if (url !== "") k.close();
});

it(
	"live: reads the real engine's health and menu, asks a question, and gets a refusal with its reason",
	{ skip: url === "" },
	async () => {
		const ann = await k.person("Ann");
		const inst = await k.thingIn(k.pi, "live", { url, label: "live" });
		await k.role(k.pi, inst, { kind: "person", person: ann.person }, "participant");
		await k.holding(ann, k.pi, inst, async (ref, ctx) => {
			const h = await ref.health!({}, ctx);
			assert.equal(h.ok, true);
			const menu = await ref.catalog!({}, ctx);
			assert.ok(Array.isArray(menu) && menu.length > 0);
			const a = await ref.query!({ question: "how many records are there" }, ctx);
			console.log(
				"live answer:",
				JSON.stringify({
					probe: a.probe,
					mode: a.mode,
					gate: a.resultsGate,
					durationMs: a.durationMs,
					results: a.results,
				}).slice(0, 300),
			);
			assert.equal(a.mode, "deterministic");
			assert.equal(a.resultsGate, "passed");
			assert.equal(typeof a.probe, "string");
			const r = await ref.query!({ question: "what is the airspeed velocity of an unladen swallow?" }, ctx);
			assert.equal(r.mode, "refused");
			assert.equal(r.resultsGate, "refused");
			assert.equal(r.refusalReason, "no_probe_matches");
		});
	},
);
