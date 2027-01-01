// The instance kind (`hyp.neuralosd.instance`): one neuralOSd instance reachable over its HTTP API (`neuralosd serve`).
// Read: health, the probe menu (catalog) and one probe (describe). Ask: a natural-language question — a verified answer
// (probe, results gate) or an explicit refusal, never a guess.
import {
	bool,
	editor,
	type IdOf,
	int,
	method,
	obj,
	opt,
	participant,
	str,
	unknown,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { neuralosdPlugin } from "./plugin.ts";

/** The instance's one view (`hyp.neuralosd.instance`). */
export const InstanceView = neuralosdPlugin.view("instance");

/** A verified answer — or an explicit refusal. */
export const Answer = obj({
	mode: str(), // deterministic | refused
	probe: opt(str()),
	resultsGate: str(), // passed | refused
	refusalReason: opt(str()),
	refusal: opt(unknown()),
	durationMs: opt(int()),
	results: opt(unknown()),
	requestId: opt(str()),
	probeCached: opt(bool()),
	truncated: opt(unknown()),
	// neuralOSd 3.11.42+ freshness / metadata / cache and envelope additions
	freshnessGate: opt(str()),
	freshness: opt(unknown()),
	dataAsOf: opt(str()),
	summary: opt(str()),
	headline: opt(unknown()),
	warnings: opt(unknown()),
	codeHash: opt(str()),
	cached: opt(bool()),
	cachedAt: opt(str()),
	checkedAt: opt(str()),
	ageS: opt(int()),
	timeout: opt(bool()),
	staleProbe: opt(str()),
	suggestions: opt(unknown()),
	audit: opt(unknown()),
	lineage: opt(unknown()),
	pluginEffects: opt(unknown()),
});

/** The engine's health for this instance. */
export const Health = obj({ ok: bool(), ready: bool(), degraded: bool(), probes: int() });

/** An instance: where its HTTP API is, and its display label. */
export const InstanceKind = neuralosdPlugin.thing("instance", {
	version: 1,
	make: { atLeast: editor },
	state: { url: str(), label: str() },
	input: obj({ url: str({ min: 8, max: 500 }), label: opt(str({ max: 120 })) }),
	methods: {
		/** Asks one natural-language question; answers a verified answer or an explicit refusal. */
		query: method(obj({ question: str({ min: 1, max: 500 }), refresh: opt(bool()) }), Answer),
		/** The probe menu (catalog) as JSON. */
		catalog: method(obj({}), unknown()),
		/** One probe of the menu, by name. */
		describe: method(obj({ probe: str({ min: 1, max: 120 }) }), unknown()),
		/** The engine's health for this instance. */
		health: method(obj({}), Health),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["url", "label", "health", "catalog", "describe"],
			atLeast: viewer,
		},
		ask: { label: messages.message("tickAsk"), gives: ["read", "query"], atLeast: participant },
	},
});

/** An instance's id. */
export type InstanceId = IdOf<typeof InstanceKind>;
/** An instance's id's schema (see `InstanceId`). */
export const InstanceId = str<InstanceId>();
