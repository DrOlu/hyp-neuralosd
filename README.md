# neuralOSd

A Pi Roam plugin: every neuralOSd instance as a first-class thing — ask it, see the probe menu, get an answer with a results-gate receipt (`passed`/`unknown`/`failed`) or an explicit refusal. Instance/bridge URLs must be http(s); responses are capped at 5 MB; bridge HTTP timeout honours `NEURALOSD_TIMEOUT_MS` (default 120s, 1s–600s).

## What it gives you

- **`hyp.neuralosd.instance`** — a thing per neuralOSd instance: state `{ url, label }` (`url` = the instance's HTTP API base, e.g. `http://127.0.0.1:18701/v1/instances/enron`). Tested against neuralOSd **3.12.1** (and compatible with older `/v1` serves).
- **Server methods** (plain HTTP to `neuralosd serve`'s /v1 API):
  - `health()` → `{ ok, ready, degraded, probes }`
  - `catalog()` → the probe menu
  - `describe({ probe })` → one menu entry
  - `query({ question, refresh? })` → POST `/ask` (with `refresh: true` in the body for a cache bypass, neuralOSd 3.11.43+): a verified answer (`probe`, `resultsGate`, `durationMs`, `results`, plus `requestId`, `probeCached`, `truncated` when the engine returns them — and from 3.11.42+/3.12.0: `freshnessGate`, `freshness`, `dataAsOf`, `summary`, `headline`, `warnings`, `codeHash`, `cached`, `cachedAt`, `checkedAt`, `ageS`, `timeout`, `staleProbe`, `suggestions`, `audit`, `lineage`, `pluginEffects` when present) **or** an explicit refusal — `{ mode: "refused", resultsGate: "refused", refusalReason, refusal?, freshnessGate?, freshness?, dataAsOf?, staleProbe?, suggestions?, warnings?, audit?, codeHash? }` returned as a result, never thrown. `refusal` preserves the engine's actionable refusal (`hint`, `retryable`, `next_actions`, `missing_args`, `probe_hint`). When `/ask` refuses and the question is exactly a probe's `name` (trimmed, case-insensitive; spaces and underscores alike), it re-asks once with that probe's first trigger.
- **Ticks**: `read` (Viewer) — health, catalog, describe; `ask` (Participant) — query.
- **Make form**: the make step (`InstanceMake` in `web.tsx`) asks for the instance **URL** and an optional **Label** (prefilled from a Make request) and reports ready/missing to the make frame — so the Add thing dialog and an agent's approved `request` can make an instance card.
- **Ask view**: label, endpoint, a health chip (`ready · 25 probes`), a **Question** tab (text box → the answer card: `Summary` when present, `Probe`, `Results gate` (+ `Freshness` / `Freshness gate` / `Data as of` / cache / `Timed out` / `Warnings` notices), `Latency`, collapsible results; or **Refused — <reason>** with stale-probe and suggestion lines; the **Ask (fresh)** button sends `refresh: true`) and a **Catalog** tab (the probe menu, with each probe's first five triggers under its line). Read alone hides the ask form but still shows health and the menu.
- **Audit**: every ask — verified answer or refusal — appends one line to the shared hash-chained audit trail
  (`~/.config/pi/hyp-audit/events.jsonl`, the `record.py` / `hyp.audit-trail` format and formula; `OLU_AUDIT_EVENTS` overrides the path). Best-effort: an audit write never fails an ask.


## MCP bridge — one namespace, an `instance` argument

`bin/neuralosd-bridge.mjs` is an MCP stdio server in front of a `neuralosd serve` (/v1 API): **4 tools** —
`ask { instance, question }`, `catalog { instance }`, `describe { instance, probe }`, `health { instance }` — instead of
one MCP server per instance (22 servers / 308 tool names → 1 server / 4 tools).

Register it once, e.g. in the machine's `~/.config/pi/mcp.json` (there `timeout` is honoured, in seconds):

```json
{ "mcpServers": { "neuralosd_bridge": {
    "command": "node", "args": ["/path/to/hyp-neuralosd/bin/neuralosd-bridge.mjs"], "timeout": 150 } } }
```

It reads `NEURALOSD_URL` (default `http://127.0.0.1:18701`) and `NEURALOSD_API_KEY` (default the lab key `neuralosd`).
On this Mac a LaunchAgent `com.hyp.neuralosd-serve` runs `neuralosd serve` on 18701 with every instance in
`~/neuralos-instances`.

## Quickstart

1. **Engine** — one `neuralosd serve` process with the rich /v1 API (repeat `--instance-dir` per instance):
   ```sh
   npx neuralosd install            # or use your neuralosd / neuralosd.exe
   neuralosd serve \
     --instance-dir ~/neuralos-instances/enron \
     --instance-dir ~/neuralos-instances/chinook \
     --port 18701 --api-key <key>
   ```
   Give the Pi Roam server the key: export `NEURALOSD_API_KEY=<key>` (with no `--api-key` the serve uses the lab key
   `neuralosd`). Don't use `--instances-dir` here: that is the legacy multi-instance server with a different, minimal API.
2. **Plugin** — in this repo folder: `pi-roam plugin install .` (or `git:github.com/DrOlu/pi-roam-neuralosd@v0.1.0`).
3. **An instance thing** — make one of kind `hyp.neuralosd.instance` with input
   `{ "url": "http://127.0.0.1:18701/v1/instances/enron", "label": "enron" }`.
4. Open its page, type a question, press **Ask**.

## Develop

```sh
npm install --ignore-scripts && npm run format && npm run check && npm test && npm run test:page
```

Live check against a real engine (skipped otherwise):

```sh
NEURALOSD_API_KEY=neuralosd NEURALOSD_LIVE_URL=http://127.0.0.1:18701/v1/instances/enron npm test
```

## Layout

`plugin.json` · `plugin.ts` (names) · `contract.ts` (kind, methods, ticks) · `server.ts` (HTTP to /v1 + audit line) ·
`web.tsx` (the Ask view) · `messages.ts` (en/de) · `test/` (server, page, live).
