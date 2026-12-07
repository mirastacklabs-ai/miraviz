# service-health

A four-panel dashboard (two columns): p95 latency per service from histogram buckets, request rate per service as areas, a 5xx rate stat per service, and queue depth. The time panels share one synced zoom. Synthetic Prometheus `query_range` JSON; checkout has an incident in the second hour.

Try it:

    miraviz examples copy service-health
    miraviz validate service-health/spec.miraviz.json
    miraviz render service-health/spec.miraviz.json --html
