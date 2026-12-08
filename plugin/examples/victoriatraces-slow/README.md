# victoriatraces-slow

A snapshot from a live VictoriaTraces through the `jaeger` connector (the integration stack, synthetic data): a search for 30 `svc-00` traces, shown as a waterfall of the slowest and a trace table. The snapshot was written by `miraviz fetch` and records that the search hit its limit.

Try it:

    miraviz examples copy victoriatraces-slow
    miraviz validate victoriatraces-slow/spec.miraviz.json
    miraviz render victoriatraces-slow/spec.miraviz.json --html
