## [0.4.1] - 2027-01-01

- Verified against neuralOSd **3.12.1** (documentation map, ruff/pyflakes quality gate and source cleanup; no API changes).

## [0.4.0] - 2027-01-01

- **neuralOSd 3.12.0 compatibility** (3.11.42–3.12.0 envelope additions): verified answers and refusals now carry the
  freshness contract (`freshnessGate`, `freshness`, `dataAsOf`, `staleProbe`), `summary`/`headline`, `warnings`,
  `codeHash`, the cache fields (`cached`, `cachedAt`, `checkedAt`, `ageS`), `timeout`, `suggestions`, `audit`,
  `lineage` and `pluginEffects` when the engine returns them.
- `query` accepts `refresh: true` (sent in the POST body) to bypass the ask cache; the Ask view adds an **Ask (fresh)** button.
- **View**: summary line, freshness/data-as-of notices, cached answer, timed-out notice, warnings count; refusals show
  `staleProbe` and `suggestions`.
- **MCP bridge** (version 0.4.0): `ask` takes `refresh` and surfaces the same 3.11.42+/3.12 metadata and refusal extras.
- Docs updated to neuralOSd 3.12.0.

## [0.3.8] - 2026-12-29

- **neuralOSd 3.11.41 compatibility**: verified answers now carry `requestId`, `probeCached` and `truncated`
  metadata from the `/ask` response/envelope; refusals preserve the new actionable `refusal` object
  (`hint`, `retryable`, `next_actions`, `missing_args`, `probe_hint`) from HTTP 422/200-refused answers.
- **View**: refusal cards show the engine's hint, missing arguments and next actions; verified cards show
  probe-cache and truncation notices when present.
- **MCP bridge**: surfaces `requestId`/`probeCached`/`truncated` and the refusal object; bridge version now
  matches the package (0.3.8).
- Tests: actionable refusal fields, cached/truncated envelope metadata, page refusal hints and cached/truncated cards.

## [0.3.7] - 2026-12-27

- **False-positive/state fixes**: 200 answers with `mode: refused` are handled as refusals with their reason and audited;
  failed asks are audited; malformed JSON (e.g. `null`) is rejected instead of crashing or reporting not-ready; probes count
  is finite/non-negative; stored base URLs ignore query/fragment when appending API paths. The view separates health/catalog
  loading, unavailable and failed states (no endless "Loading the menu…"), labels tabs with pressed state, supports Enter to
  ask, adds accessible input labels and validates http(s) URLs in the make form.
- Tests: 200 refusal, failed-ask audit, malformed health rejection, plus existing page/server suites.

# Changelog

## [0.3.6] - 2026-12-25

- **Security/reliability fixes**: instance and bridge URLs must be http(s); responses are capped at 5 MB; timeouts
  are bounded and the bridge honours `NEURALOSD_TIMEOUT_MS` (was a fixed 180s); envelopes are trusted only on 2xx;
  a malformed menu raises an error instead of looking like an empty catalog; audit appends are locked and one-line.
- Tests: malformed menu rejection, non-http URL rejection, concurrent audit chain, unknown-gate envelope handling.

## [0.3.5] - 2026-12-23

- **Audit fixes**: an ask whose envelope is missing (or has no `results_gate`) now answers `resultsGate: "unknown"`
  instead of assuming `passed`; a failed `/menu` lookup during the probe-name re-ask keeps the original refusal
  instead of throwing; the MCP bridge now has the same probe-name re-ask, audit line per ask and serialized
  JSON-RPC handling as the server facet.
- Tests: menu failure keeps refusal, unknown gate, bridge re-ask/unknown gate/audit.

## [0.3.4] - 2026-12-23

- **Probe-name questions**: when `/ask` refuses and the question is exactly a probe's `name` from `/menu`
  (trimmed, case-insensitive; spaces and underscores alike), the plugin re-asks once with that probe's first
  trigger. Anything else keeps the single `/ask` and its refusal; the audit line keeps the original question.
- **Catalog triggers**: the Catalog tab shows a probe's first five trigger phrases under its line (`Ask: “…”`).

## [0.3.3] - 2026-12-23

- **Make form**: `thingPage` registers a make step (`InstanceMake` in `web.tsx`): URL and Label fields, prefilled from
  a Make request, reported ready/missing through `useMakeState`. Without it an `hyp.neuralosd.instance` could not be
  made from the Add thing dialog or an approved request (its input requires `url`).

## [0.3.2] - 2026-12-23

- Docs and comments refer to the renamed audit plugin `hyp.audit-trail` (was `olu.audit-trail`).

## [0.3.1] - 2026-12-23

- Audit path moved with the rename: `~/.config/pi/hyp-audit/events.jsonl` (a symlink keeps `olu-audit` working);
  README LaunchAgent label `com.hyp.neuralosd-serve`.

## [0.3.0] - 2026-12-23

- **Renamed**: plugin name `hyp.neuralosd` (was `olu.neuralosd`), npm package `hyp-neuralosd` (was `olu-neuralosd`).
  Kind is now `hyp.neuralosd.instance`; the bridge, view, audit line and tests unchanged.

## [0.2.1] - 2026-12-23

- README: the MCP bridge section (one namespace, `instance` argument; `~/.config/pi/mcp.json` entry with `timeout`).
- (same code as 0.2.0)

## [0.2.0] - 2026-12-23

- **MCP bridge** (`neuralosd-bridge`, bin/neuralosd-bridge.mjs): one stdio MCP server in front of a `neuralosd serve`
  with 4 tools taking an `instance` argument — `ask`, `catalog`, `describe`, `health` — instead of one MCP server per
  instance (bridge test over stdio JSON-RPC against a fake /v1 engine).
- npm package metadata: `bin`, `files`, `keywords`, description; published as `olu-neuralosd`.

## [0.1.0] - 2026-12-23

- `olu.neuralosd.instance` kind (state url/label), server facet: health, catalog, describe, query (verified answer or
  explicit refusal as a result), ticks read/ask.
- Ask view: question box, verified-answer card (probe, results gate, latency, results), refusal card with its reason,
  Catalog tab, health chip; page tests.
- Audit: every ask appends one hash-chained line (the record.py / olu.audit-trail formula) to the shared audit trail;
  server tests cover the chain; live engine test (NEURALOSD_LIVE_URL=… npm test).
- Quickstart README; GitHub repo + tag.
