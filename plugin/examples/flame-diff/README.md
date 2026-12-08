# flame-diff

A diff flame graph and a plain flame graph from two collapsed-stack profiles (before and after a change). Frames are coloured by how their share of the samples changed.

Try it:

    miraviz examples copy flame-diff
    miraviz validate flame-diff/spec.miraviz.json
    miraviz render flame-diff/spec.miraviz.json --html
