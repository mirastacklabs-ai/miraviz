## Runtime dependencies

| Package                                                                                                                                        | Version range | Licence    | Used by                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------- | -------------------------------------------------------------------------------- |
| ajv (with fast-deep-equal, json-schema-traverse, require-from-string: MIT; fast-uri: BSD-3-Clause)                                             | ^8            | MIT        | `@miraviz/core` spec and query-shape validation                                  |
| echarts (with zrender: BSD-3-Clause, tslib: 0BSD), core only, no extensions (D-04); its code is inlined in every HTML page with a chart (D-14) | 5.6.0 (exact) | Apache-2.0 | `@miraviz/render-echarts` browser bundle (`ECHARTS_BUNDLE_JS`) and SVG rendering |
