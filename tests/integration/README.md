# miraviz integration stack (P11)

Docker Compose project `miraviz-it` with the observability backends the connectors are tested against, seeded with
deterministic synthetic data. Everything runs in containers; nothing is installed on the host. All ports bind to
`127.0.0.1`. No secrets, no real endpoints.

```
scripts/it.sh up <profile>      # docker compose up -d --wait; refuses if another profile is running (D-10)
scripts/it.sh seed <profile>    # writes tests/integration/.anchor, runs the seeder in node:22-bookworm
scripts/it.sh smoke <profile>   # queries every backend's read API and asserts the seeded data
scripts/it.sh status            # compose ps + memory of running containers
scripts/it.sh anchor            # prints the seed anchor (unix seconds)
scripts/it.sh down              # down -v --remove-orphans, removes the anchor file
```

Run **one profile at a time** (Colima has 4 CPU / 6 GB). Always `down` before the next `up`.

## Profiles, ports, memory

Host ports (all `127.0.0.1`). `mem_limit` is set on every service, JVM heaps are capped.

| Profile       | Service                          | Image                                                   | Host port(s)                     | mem_limit        |
| ------------- | -------------------------------- | ------------------------------------------------------- | -------------------------------- | ---------------- |
| `metrics`     | prometheus (remote-write on)     | `prom/prometheus:v3.16.0`                               | 19090                            | 512m             |
|               | victoriametrics                  | `victoriametrics/victoria-metrics:v1.157.0`             | 18428                            | 512m             |
| `logs`        | loki                             | `grafana/loki:3.7.11`                                   | 13100                            | 512m             |
|               | victorialogs                     | `victoriametrics/victoria-logs:v1.55.0`                 | 19428                            | 256m             |
|               | elasticsearch (9.x)              | `docker.elastic.co/elasticsearch/elasticsearch:9.3.0`   | 19200                            | 1g (heap 512m)   |
|               | opensearch (3.x, no security)    | `opensearchproject/opensearch:3.10.1`                   | 19201                            | 1g (heap 512m)   |
| `logs-compat` | elasticsearch8                   | `docker.elastic.co/elasticsearch/elasticsearch:8.19.5`  | 19202                            | 1g (heap 512m)   |
|               | opensearch2 (no security)        | `opensearchproject/opensearch:2.19.8`                   | 19203                            | 1g (heap 512m)   |
| `traces`      | jaeger (v2, query API + OTLP)    | `jaegertracing/jaeger:2.15.1`                           | 36686 (query), 34318 (OTLP/HTTP) | 384m             |
|               | victoriatraces                   | `victoriametrics/victoria-traces:v0.13.0`               | 30428                            | 256m             |
|               | tempo                            | `grafana/tempo:2.10.10`                                 | 33200 (API), 34319 (OTLP/HTTP)   | 512m             |
|               | zipkin                           | `openzipkin/zipkin:3.6.1`                               | 39411                            | 512m (heap 256m) |
| `profiles`    | pyroscope                        | `grafana/pyroscope:2.5.1`                               | 14040                            | 512m             |
|               | pprof-app (Go, `net/http/pprof`) | built from `pprof-app/` (`golang:1.25-alpine`, scratch) | 16060                            | 128m             |

Measured memory (`docker stats --no-stream`, after seeding): metrics ~125 MiB; logs ~2.0 GiB (ES and OpenSearch sit near
their 1 GiB limit, mostly page cache); traces ~0.3 GiB; profiles ~70 MiB. `logs-compat` is about the same as the ES/OpenSearch
part of `logs`.

Notes:

- Jaeger is pinned to 2.15.1: Jaeger 2.23 no longer serves the legacy `/api/services` and `/api/traces?service=` search
  endpoints that the plan's `jaeger` connector (and VictoriaTraces) use.
- Several images (VictoriaTraces, Tempo, VictoriaLogs, Loki, Pyroscope) have no shell or `wget`. A one-shot `hc-tools` service
  copies a static busybox into a volume, and those healthchecks run `/hc/busybox wget`.
- Tempo hides spans older than a few minutes from search, so the seeded traces are recent (last 10 min) and
  `config/tempo.yaml` raises `ingestion_time_range_slack` to 24h. Run smoke and tests within ~15 min of `seed`, or re-seed.

Inside the compose network (`miraviz-it_default`) services are reachable by service name on their container ports
(e.g. `http://prometheus:9090`, `http://jaeger:16686`). Tests running on the host use the `127.0.0.1:<host port>` above.

## Seeded data (deterministic)

Everything is a pure function of the fixed seed (`SEED = 20260101`) and the **anchor**: unix seconds at `seed` time,
floored to 30 s, stored in `tests/integration/.anchor` (`scripts/it.sh anchor`). Same anchor means identical data;
the data always ends at the anchor, so "the last 6 h" ends at seed time. Definitions live in `seed/common.mjs`.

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

```
scripts/it.sh up logs && scripts/it.sh seed logs
# ... run the integration tests against the 127.0.0.1 ports above, using the seeded values ...
scripts/it.sh down
```

Import `seed/common.mjs` (plain ESM, no dependencies) to compute expected values rather than hard-coding them.
Never run two profiles at once, and always `down` when finished.
