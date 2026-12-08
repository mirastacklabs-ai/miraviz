# miraviz integration stack (P11)

Docker Compose project `miraviz-it` with the observability backends the connectors are tested against, seeded with
deterministic synthetic data. Everything runs in containers; nothing is installed on the host. All ports bind to
`127.0.0.1`. No secrets, no real endpoints.

```
scripts/it.sh up <profile>        # compose up -d --wait. Idempotent for the same profile; refuses if another one runs (D-10)
scripts/it.sh seed <profile>      # once per up: writes tests/integration/.anchor, runs the seeder in node:22.23.5-bookworm
scripts/it.sh smoke <profile>     # queries every backend's read API and asserts the seeded data
scripts/it.sh endpoints <profile> # JSON map service -> base URL on 127.0.0.1 (no hard-coded ports in tests)
scripts/it.sh test <profile>      # TypeScript integration tests (MT7: metrics, LG5: logs, logs-compat) in a node container with --network host (D-98)
scripts/it.sh anchor              # prints the seed anchor (unix seconds)
scripts/it.sh status              # compose ps + memory of running containers
scripts/it.sh check-data          # golden hashes of the generated datasets (no backends needed)
scripts/it.sh down                # down -v --remove-orphans, removes the anchor file
```

Run **one profile at a time** (Colima has 4 CPU / 6 GB). Always `down` before the next `up`.

## Profiles, ports, memory

Host ports (all `127.0.0.1`). `mem_limit` is set on every service, JVM heaps are capped.

| Profile       | Service                               | Image                                                   | Host port(s)                     | mem_limit         |
| ------------- | ------------------------------------- | ------------------------------------------------------- | -------------------------------- | ----------------- |
| `metrics`     | prometheus (remote-write on)          | `prom/prometheus:v3.16.0`                               | 19090                            | 512m              |
|               | victoriametrics                       | `victoriametrics/victoria-metrics:v1.157.0`             | 18428                            | 512m              |
| `logs`        | loki                                  | `grafana/loki:3.7.11`                                   | 13100                            | 384m              |
|               | victorialogs                          | `victoriametrics/victoria-logs:v1.55.0`                 | 19428                            | 128m              |
|               | elasticsearch (9.x)                   | `docker.elastic.co/elasticsearch/elasticsearch:9.3.0`   | 19200                            | 1280m (heap 512m) |
|               | opensearch (3.x, no security)         | `opensearchproject/opensearch:3.10.1`                   | 19201                            | 1280m (heap 512m) |
| `logs-compat` | elasticsearch8                        | `docker.elastic.co/elasticsearch/elasticsearch:8.19.5`  | 19202                            | 1280m (heap 512m) |
|               | opensearch2 (no security)             | `opensearchproject/opensearch:2.19.8`                   | 19203                            | 1280m (heap 512m) |
| `traces`      | jaeger (v2, query API + OTLP)         | `jaegertracing/jaeger:2.15.1`                           | 36686 (query), 34318 (OTLP/HTTP) | 384m              |
|               | jaeger-current (2.23, `/api/v3` only) | `jaegertracing/jaeger:2.23.0`                           | 36687 (query), 34320 (OTLP/HTTP) | 384m              |
|               | victoriatraces                        | `victoriametrics/victoria-traces:v0.13.0`               | 30428                            | 256m              |
|               | tempo                                 | `grafana/tempo:2.10.10`                                 | 33200 (API), 34319 (OTLP/HTTP)   | 512m              |
|               | zipkin                                | `openzipkin/zipkin:3.6.1`                               | 39411                            | 512m (heap 256m)  |
| `profiles`    | pyroscope                             | `grafana/pyroscope:2.5.1`                               | 14040                            | 512m              |
|               | pprof-app (Go, `net/http/pprof`)      | built from `pprof-app/` (`golang:1.25-alpine`, scratch) | 16060                            | 128m              |

Memory limits per profile: metrics 1.0 GiB, logs 3.0 GiB (2x1280m + 384m + 128m), logs-compat 2.5 GiB, traces about
2.1 GiB, profiles 0.6 GiB. Measured after seeding (`docker stats --no-stream`): metrics ~125 MiB; logs ~2.1 GiB
(Elasticsearch 952 MiB, OpenSearch 927 MiB, Loki 121 MiB, VictoriaLogs 40 MiB); logs-compat ~1.8 GiB (ES 8 982 MiB,
OpenSearch 2 851 MiB); traces ~0.3 GiB; profiles ~70 MiB.

Notes:

- `jaeger` is pinned to 2.15.1 (serves the legacy API and `/api/v3`; the connector picks v3 for it). `jaeger-current` (2.23)
  serves `/api/v3` only, because Jaeger >= 2.16 no longer serves the legacy `/api/services` and `/api/traces?service=` search
  endpoints that the plan's `jaeger` connector (and VictoriaTraces) use.
- Several images (VictoriaTraces, Tempo, VictoriaLogs, Loki, Pyroscope) have no shell or `wget`. A one-shot `hc-tools` service
  copies a static busybox into a volume, and those healthchecks run `/hc/busybox wget`.
- Tempo only searched the last 15-30 min and hid spans older than 2 min by default. `config/tempo.yaml` sets
  `query_frontend.search.query_ingesters_until` / `query_backend_after` to 24h and `ingestion_time_range_slack` to 24h, so
  TraceQL search works for the whole life of the stack (verified with spans 20, 40 and 90 min old).
- Trace backends (VictoriaTraces, Tempo, Jaeger) index asynchronously. The traces suites call `waitSeeded()` (`traces/support.ts`) first: per backend, up to 90 s until the 1000-span trace is complete by id and the search returns all 50 seeded traces, else an error with the last observed counts. The seeder is once per `up` (`it.sh seed` refuses a rerun); to reseed, `down`, `up traces`, `seed traces`.
- Pyroscope ingests asynchronously: right after `seed` a render may show only some profiles. Poll until it is complete (the
  smoke test retries).

Inside the compose network (`miraviz-it_default`) services are reachable by service name on their container ports
(e.g. `http://prometheus:9090`, `http://jaeger:16686`). Tests running on the host use the `127.0.0.1:<host port>` above.

## Seeded data (deterministic)

Everything is a pure function of the fixed seed (`SEED = 20260101`) and the **anchor**: unix seconds at `seed` time,
floored to 30 s, stored in `tests/integration/.anchor` (`scripts/it.sh anchor`). Same anchor means identical data;
the data always ends at the anchor (not at wall-clock now), so **tests must evaluate "now" queries at the anchor**:
use `evalTime()` from `seed/common.mjs` or `scripts/it.sh anchor`. Definitions live in `seed/common.mjs`.
`seed` runs once per `up`: it refuses when `.anchor` exists (a second seed would shift timestamps and double the data), and
the anchor is only written after the seeder succeeded. Recovery after a failed or repeated seed: `down`, `up <profile>`, `seed <profile>`.
`seed` and `smoke` print "run up first" when nothing is running; a seeder fails if any backend of its profile is unreachable
(`logs` 4, `logs-compat` 2, `traces` 5). `check-data` pins the generated datasets with golden hashes.

- **Metrics** (Prometheus via remote write, VictoriaMetrics via `/api/v1/import`, identical): 12 services
  `svc-00`..`svc-11`, 720 samples per series at a 30 s step, ending at the anchor, 180 series:
  `http_requests_total{service,code}` (codes 200/404/500, counter), `http_request_duration_seconds_bucket{service,le}`
  (`le` = 0.005 .. 1, +Inf) plus `_sum`/`_count`, and `app_queue_depth{service}` (gauge).
  Fixed values at the anchor: `http_requests_total{service="svc-03",code="200"}` = 24919,
  `http_request_duration_seconds_bucket{service="svc-05",le="0.1"}` = 12999; `app_queue_depth{service="svc-07"}`
  sample index 100 = 56.
- **Logs** (Loki, VictoriaLogs, ES, OpenSearch; identical content): 20000 lines, one every 1080 ms across the 6 h before the
  anchor, 12 services, levels ~20 % debug / 60 % info / 15 % warn / 5 % error (exact counts from `logCounts()`).
  Loki and VictoriaLogs: stream/fields `service`, `level`. ES/OpenSearch: index `miraviz-logs`, fields `@timestamp`,
  `service` (keyword), `level` (keyword), `message` (text). Line #12345 contains `needle-12345-deadbeef` (exactly one hit).
- **Traces** (Jaeger, VictoriaTraces, Tempo via OTLP/HTTP JSON; Zipkin via v2 JSON): 50 traces starting at
  anchor-10 min, one every 10 s. Trace 0 has 1000 spans (root `GET /checkout`, 900 ms); the others 4..24 spans.
  6 services `svc-00`..`svc-05`; root service is `svc-00`. Traces 7, 17, 27, 37, 47 contain an error span. Trace and span ids come
  from the seeded PRNG (`buildTraces()` in `seed/common.mjs`).
- **Profiles** (Pyroscope `/ingest`, pprof): 30 profiles, one per minute for the last 30 min, app `miraviz-it{env=it}`,
  1300 samples each (100 Hz) over frames `main.main > main.handleRequest > main.fib` (600), `... > main.render > main.escape`
  (200), `... > main.render > main.template` (120), `main.main > main.worker > crypto/sha256.block` (300),
  `main.main > runtime.gcBgMarkWorker` (80). The `pprof-app` serves a live CPU workload (`main.fib`, `main.hashLoop`) on
  `/debug/pprof/*`.

## Smoke test

`scripts/it.sh smoke <profile>` runs `smoke.mjs` on the compose network and exits non-zero on any failure. It retries each
check for up to 90 s (eventual consistency), asserts exact seeded values, and for `traces` prints a `D-07 RESULT` line recording
whether VictoriaTraces' Jaeger API (`/select/jaeger/api`) supports both search and trace-by-id.

## How later tasks use it (MT7, PR5, TR5, LG5, C1)

Order of operations (everything runs in containers; never run Node on the host):

```
scripts/it.sh up <profile>          # idempotent; refuses if another profile is running
scripts/it.sh seed <profile>        # once per up
scripts/it.sh endpoints <profile>   # service -> base URL map; scripts/it.sh anchor -> evaluation time
# run the tests: they read endpoints + anchor, query at the anchor, and compare against values computed from seed/common.mjs
scripts/it.sh down                  # always, even when tests fail
```

Tests run in a Node container (for example via `scripts/dev.sh` with its container joined to the compose network
`miraviz-it_default`, where services use their service name and container port, e.g. `http://prometheus:9090`), or in a
container started with `--network host`, where the `endpoints` URLs on `127.0.0.1` apply.
Import `seed/common.mjs` (plain ESM, no dependencies) to compute expected values rather than hard-coding them.
Never run two profiles at once.

## Integration tests (MT7, D-98)

`tests/integration/<profile>/*.it.ts` run only through `scripts/it.sh test <profile>` (`up`, `seed`, `test`, `down`). The
default `vitest.config.ts` matches `*.test.ts` only, so `scripts/dev.sh test` and CI skip them. The `metrics` suites run the
built CLI bundle against Prometheus and VictoriaMetrics (fetch -> render, and `serve --live` driven over its HTTP API) and
compare with values computed from `seed/common.mjs` at the anchor.

The `logs` suites (LG5, D-104) run fetch -> snapshot -> render and `serve --live` against every backend of the running profile
(`scripts/it.sh test logs`; run `logs-compat` separately, never together). The shared helpers are in `tests/integration/support.ts`.

## Traces integration tests (TR5, D-112..D-114)

`scripts/it.sh test traces` runs `tests/integration/traces/*.it.ts` (62 tests): fetch -> snapshot -> render with the sources
file removed, and `serve --live`, against Jaeger 2.15.1 and 2.23, VictoriaTraces, Tempo and Zipkin, asserting every span
(ids, parents, names, services, times, errors) against `buildTraces()`. `same-trace.it.ts` compares Jaeger and VictoriaTraces
(M5). The 1k-span render-time and page-size bound is the normal CI test `tests/trace-perf.test.ts`.

## Discovery integration tests (D2, D-168)

Each profile has a `discover.it.ts` that runs `miraviz sources discover` against every backend of the profile and checks
the names against `seed/common.mjs` (metric names, labels and values; log labels, fields, streams, indices and mapped
fields; trace services, operations and Tempo tags; Pyroscope profile types, labels and values; the fixed pprof-http list),
the `--limit` truncation flag, and that no secret or file appears. Which names a backend keeps under its own limit is
backend-defined (D-172), so those tests check the count, the order and the flag only.
