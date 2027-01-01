// The instance's view on page stand-ins (/v1/testing/page): the label, endpoint and health chip; asking shows the
// verified-answer card (probe · results gate · latency · results); a refusal shows its reason; the Catalog tab lists the
// probes; with Read alone the ask form is gone.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { InstanceKind, InstanceView } from "../contract.ts";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const inst = ids.thing("i1", InstanceKind);

function Page() {
	return <PageView current page={usePageView()} />;
}

let page: PageStandIns;
let lastQuery: { question: string; refresh?: boolean } | null = null;
beforeEach(async () => {
	const url = standInValue<string>("http://127.0.0.1:18701/v1/instances/demo");
	const label = standInValue<string>("demo");
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: inst, kind: InstanceKind.name, name: "demo", ticks: ["read", "ask"] }],
			},
			serve: [
				standIn(InstanceKind, ({ self }) => ({
					url: () => url.watch(self),
					label: () => label.watch(self),
					health: async () => ({ ok: true, ready: true, degraded: false, probes: 2 }),
					catalog: async () => [
						{
							name: "count_records",
							description: "Counts the records.",
							triggers: [
								"count the records",
								"how many records",
								"record count",
								"number of records",
								"total records",
								"the sixth trigger",
							],
						},
						{ name: "peek", description: "Shows the first records." },
					],
					describe: async () => ({}),
					query: async ({ question, refresh }: { question: string; refresh?: boolean }) => {
						lastQuery = { question, refresh };
						if (refresh === true)
							return {
								mode: "deterministic",
								probe: "count_records",
								resultsGate: "passed",
								summary: "Refreshed 42",
								results: [{ count: 42 }],
							};
						if (question.includes("swallow"))
							return {
								mode: "refused",
								resultsGate: "refused",
								refusalReason: "no_probe_matches",
								refusal: {
									code: "no_probe_matches",
									retryable: true,
									hint: "Try a probe from the catalog",
									next_actions: ["search", "catalog"],
									missing_args: [{ name: "host", type: "string" }],
								},
							};
						if (question.includes("fresh metadata"))
							return {
								mode: "deterministic",
								probe: "count_records",
								resultsGate: "passed",
								freshnessGate: "passed",
								freshness: { state: "fresh", age_seconds: 5 },
								dataAsOf: "2026-12-31T00:00:00+01:00",
								summary: "Count is 42",
								cached: true,
								warnings: [{ code: "naive_timestamp" }],
								results: [{ count: 42 }],
							};
						if (question.includes("stale refusal"))
							return {
								mode: "refused",
								resultsGate: "refused",
								refusalReason: "stale_data",
								freshnessGate: "stale",
								staleProbe: "availability_today",
								dataAsOf: "2026-10-29T00:00:00+01:00",
								suggestions: [{ probe: "availability_today" }],
							};
						if (question.includes("cached"))
							return {
								mode: "deterministic",
								probe: "count_records",
								resultsGate: "passed",
								requestId: "req_c",
								probeCached: true,
								truncated: { why: "row_limit" },
								results: [{ count: 42 }],
							};
						return {
							mode: "deterministic",
							probe: "count_records",
							resultsGate: "passed",
							durationMs: 21,
							results: [{ count: 42 }],
						};
					},
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "hyp.neuralosd", facet: web }],
			address: `/w/${pi}/t/${inst}?view=${InstanceView}`,
		},
		context,
	);
	page.render(<Page />);
});
afterEach(() => page.close(context));

it("shows the label, endpoint and health chip, and asks a question for the answer card", async () => {
	await page.screen.findByText("demo");
	await page.screen.findByText(/18701/);
	await page.screen.findByText(/ready · 2 probes/);
	const input = await page.screen.findByPlaceholderText("Ask a question…");
	await page.user.type(input, "how many records are there");
	await page.user.click(await page.screen.findByRole("button", { name: "Ask" }));
	await page.screen.findByText("Probe: count_records");
	await page.screen.findByText("Results gate: passed");
	await page.screen.findByText("Latency: 21 ms");
	assert.deepEqual(page.errors, []);
});

it("shows a refusal with its reason, hint, missing args and next actions, not an error", async () => {
	const input = await page.screen.findByPlaceholderText("Ask a question…");
	await page.user.type(input, "what is the airspeed of an unladen swallow");
	await page.user.click(await page.screen.findByRole("button", { name: "Ask" }));
	await page.screen.findByText("Refused — no_probe_matches");
	await page.screen.findByText("Hint: Try a probe from the catalog");
	await page.screen.findByText("Missing: host");
	await page.screen.findByText("Next: search, catalog");
	assert.deepEqual(page.errors, []);
});

it("shows cached and truncated notices on a verified answer", async () => {
	const input = await page.screen.findByPlaceholderText("Ask a question…");
	await page.user.type(input, "cached question");
	await page.user.click(await page.screen.findByRole("button", { name: "Ask" }));
	await page.screen.findByText("Probe: count_records");
	await page.screen.findByText("Results gate: passed");
	await page.screen.findByText("Probe result cached");
	await page.screen.findByText("Response truncated (row_limit)");
	assert.deepEqual(page.errors, []);
});

it("lists the probe menu on the Catalog tab", async () => {
	await page.user.click(await page.screen.findByRole("button", { name: "Catalog" }));
	await page.screen.findByText(/count_records — Counts the records\./);
	await page.screen.findByText(/peek — Shows the first records\./);
	assert.deepEqual(page.errors, []);
});

it("shows a probe's first five triggers under its line and hides the line when it has none", async () => {
	await page.user.click(await page.screen.findByRole("button", { name: "Catalog" }));
	await page.screen.findByText(
		"Ask: \u201ccount the records\u201d, \u201chow many records\u201d, \u201crecord count\u201d, \u201cnumber of records\u201d, \u201ctotal records\u201d",
	);
	assert.equal(page.screen.queryByText(/the sixth trigger/) === null, true);
	assert.equal(document.querySelectorAll("[data-catalog-triggers]").length, 1);
	assert.deepEqual(page.errors, []);
});

it("with Read alone, shows the catalog but no ask form", async () => {
	page.behavior.setTicks(inst, ["read"]);
	await page.screen.findByText("You can read this instance but not ask it.");
	await waitFor(() => assert.ok(page.screen.queryByPlaceholderText("Ask a question…") === null));
	await page.user.click(await page.screen.findByRole("button", { name: "Catalog" }));
	await page.screen.findByText(/count_records — Counts the records\./);
	assert.deepEqual(page.errors, []);
});

it("shows freshness, summary, warnings and cache metadata on a verified answer", async () => {
	const input = await page.screen.findByPlaceholderText("Ask a question…");
	await page.user.type(input, "fresh metadata question");
	await page.user.click(await page.screen.findByRole("button", { name: "Ask" }));
	await page.screen.findByText("Count is 42");
	await page.screen.findByText("Freshness: fresh · Freshness gate: passed · 5s");
	await page.screen.findByText("Data as of: 2026-12-31T00:00:00+01:00");
	await page.screen.findByText("Answer cached");
	await page.screen.findByText("Warnings: 1");
	assert.deepEqual(page.errors, []);
});

it("shows stale refusal details and suggestions", async () => {
	const input = await page.screen.findByPlaceholderText("Ask a question…");
	await page.user.type(input, "stale refusal question");
	await page.user.click(await page.screen.findByRole("button", { name: "Ask" }));
	await page.screen.findByText("Refused — stale_data");
	await page.screen.findByText("Stale data: availability_today");
	await page.screen.findByText("Suggestions: availability_today");
	assert.deepEqual(page.errors, []);
});

it("the Ask (fresh) button asks with refresh: true", async () => {
	const input = await page.screen.findByPlaceholderText("Ask a question…");
	await page.user.type(input, "how many records are there");
	await page.user.click(await page.screen.findByRole("button", { name: "Ask (fresh)" }));
	await page.screen.findByText("Refreshed 42");
	assert.equal(lastQuery?.refresh, true);
	assert.deepEqual(page.errors, []);
});
