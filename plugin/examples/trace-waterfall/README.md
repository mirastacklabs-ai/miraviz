# trace-waterfall

A waterfall of one synthetic OTLP checkout trace (45 spans over eight services) with a failing payment call.

Try it:

    miraviz examples copy trace-waterfall
    miraviz validate trace-waterfall/spec.miraviz.json
    miraviz render trace-waterfall/spec.miraviz.json --html
