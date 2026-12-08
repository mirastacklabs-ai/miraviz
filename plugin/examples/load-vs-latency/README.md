# load-vs-latency

A dual-axis line chart (request rate left, p99 latency right) and a scatter of latency against load, coloured by service. Synthetic Prometheus gauges on shared timestamps.

Try it:

    miraviz examples copy load-vs-latency
    miraviz validate load-vs-latency/spec.miraviz.json
    miraviz render load-vs-latency/spec.miraviz.json --html
