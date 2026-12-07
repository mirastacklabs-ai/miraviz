# pyroscope-cpu

A snapshot from a live Pyroscope (the integration stack, synthetic data): 30 minutes of CPU profiles merged into one flame graph. `data/cpu.snapshot.json` was written by `miraviz fetch`.

Try it:

    miraviz examples copy pyroscope-cpu
    miraviz validate pyroscope-cpu/spec.miraviz.json
    miraviz render pyroscope-cpu/spec.miraviz.json --html
