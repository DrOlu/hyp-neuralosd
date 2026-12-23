# Changelog

## [0.1.0] - 2026-12-23

- `olu.neuralosd.instance` kind (state url/label), server facet: health, catalog, describe, query (verified answer or
  explicit refusal as a result), ticks read/ask.
- Ask view: question box, verified-answer card (probe, results gate, latency, results), refusal card with its reason,
  Catalog tab, health chip; page tests.
- Audit: every ask appends one hash-chained line (the record.py / olu.audit-trail formula) to the shared audit trail;
  server tests cover the chain; live engine test (NEURALOSD_LIVE_URL=… npm test).
- Quickstart README; GitHub repo + tag.
