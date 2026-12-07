# dark-dashboard

The same data as service-health on the dark theme (`"theme": "dark"`) in three columns: p99 stat tiles, 5xx rate, queue depth as areas and a box plot. Render another theme from the same spec with `miraviz render <spec> --theme light`.

Try it:

    miraviz examples copy dark-dashboard
    miraviz validate dark-dashboard/spec.miraviz.json
    miraviz render dark-dashboard/spec.miraviz.json --html
