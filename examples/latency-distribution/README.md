# latency-distribution

A heatmap of latency over time, a histogram of latency buckets and a box plot of queue depth per service. Synthetic Prometheus histogram buckets (cumulative `le` counters).

Try it:

    miraviz examples copy latency-distribution
    miraviz validate latency-distribution/spec.miraviz.json
    miraviz render latency-distribution/spec.miraviz.json --html
