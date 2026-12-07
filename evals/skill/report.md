# Skill eval report

- Cases: 20 (attempted: 20)
- Valid on try 1: 100%
- Valid on try 1 or 2: 100%
- Intent match: 95.8% of panels (95% of cases)
- Chart match: 95.8% of panels (95% of cases)
- Render ok: 100%
- Pass (valid within 2, intent and chart match, panel count, render ok, requested formats delivered): 95%
- Recorded vs re-validated mismatches: 0
- Protocol violations: 0

| Case | Mode | Signal | Try 1 | Try 1-2 | Panels (actual/expected) | Intent | Chart | Render | Formats | Mismatch | Pass | Errors (try 1) |
| ---- | ---- | ------ | ----- | ------- | ------------------------ | ------ | ----- | ------ | ------- | -------- | ---- | -------------- |
| f01-p95-latency | file | metrics | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| f02-error-ranking | file | metrics | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| f03-traffic-by-status | file | metrics | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| f04-latency-spread | file | metrics | yes | yes | 2/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| f05-queue-now | file | metrics | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| f06-load-vs-latency | file | metrics | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| f07-compare-services | file | metrics | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| f08-dark-health | file | metrics | yes | yes | 3/3 | 3/3 | 3/3 | yes | - | 0 | yes |  |
| f09-log-volume | file | logs | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| f10-error-lines | file | logs | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| f11-trace-waterfall | file | traces | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| f12-trace-list-svg | file | traces | yes | yes | 1/1 | 1/1 | 1/1 | yes | yes | 0 | yes |  |
| f13-flame-diff-png | file | profiles | yes | yes | 1/1 | 1/1 | 1/1 | yes | yes | 0 | yes |  |
| l01-prom-latency-queue | live | metrics | yes | yes | 2/2 | 1/2 | 1/2 | yes | - | 0 | no |  |
| l02-vm-top-requests | live | metrics | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| l03-loki-volume | live | logs | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| l04-vlogs-errors | live | logs | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| l05-jaeger-slowest | live | traces | yes | yes | 2/2 | 2/2 | 2/2 | yes | - | 0 | yes |  |
| l06-tempo-slow | live | traces | yes | yes | 2/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
| l07-pyroscope-cpu | live | profiles | yes | yes | 1/1 | 1/1 | 1/1 | yes | - | 0 | yes |  |
