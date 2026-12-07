# loki-logs

A snapshot from a live Loki (the integration stack, synthetic data): the newest 1,100 lines of `{service=~".+"}`, shown as log volume by level per minute and a log table. `data/lines.snapshot.json` was written by `miraviz fetch`; the query, source name and range are inside it.

Try it:

    miraviz examples copy loki-logs
    miraviz validate loki-logs/spec.miraviz.json
    miraviz render loki-logs/spec.miraviz.json --html
