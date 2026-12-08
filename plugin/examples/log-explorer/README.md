# log-explorer

Log volume by level per minute and a virtualized, filterable log table over 1,200 synthetic NDJSON lines. The `payments` service has an error burst.

Try it:

    miraviz examples copy log-explorer
    miraviz validate log-explorer/spec.miraviz.json
    miraviz render log-explorer/spec.miraviz.json --html
