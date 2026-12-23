# bench/

The performance harness lives here and arrives in the performance phase:

- `k6/ingestion.js` - ramped ingestion load against `POST /v1/events`
- `k6/delivery.js` - burst of events, then measures the drain rate
- `k6/soak.js` - 30 minute stability run
- `k6/worker-kill.js` - kills the worker mid run and measures recovery
- `scripts/run-all.sh` - runs every scenario against a fresh stack
- `report/report.ts` - turns the raw k6 JSON into the tables in
  `docs/BENCHMARKS.md`
- `results/` - raw output per run (gitignored)

Nothing in this folder may contain a hard coded performance number.
