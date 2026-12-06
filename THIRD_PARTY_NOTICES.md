## Runtime dependencies

| Package                                                                                                                                                                                                                | Version range | Licence    | Used by                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------- | --------------------------------------------------------------------------------------- |
| ajv (with fast-deep-equal, json-schema-traverse, require-from-string: MIT; fast-uri: BSD-3-Clause)                                                                                                                     | ^8            | MIT        | `@miraviz/core` spec and query-shape validation                                         |
| echarts (with zrender: BSD-3-Clause, tslib: 0BSD), core only, no extensions (D-04); its code is inlined in every HTML page with a chart (D-14)                                                                         | 5.6.0 (exact) | Apache-2.0 | `@miraviz/render-echarts` browser bundle (`ECHARTS_BUNDLE_JS`) and SVG rendering        |
| @resvg/resvg-wasm (resvg rasteriser compiled to WebAssembly, unmodified `index_bg.wasm` shipped as `plugin/bin/assets/resvg.wasm`; source: https://github.com/yisibl/resvg-js and https://github.com/RazrFalcon/resvg) | 2.6.2 (exact) | MPL-2.0    | `@miraviz/raster` PNG output (`render --png`); loaded from disk, never from the network |

## Bundled fonts (PNG output only)

Fonts are shipped unmodified in `packages/raster/assets/fonts/` (copied to `plugin/bin/assets/fonts/` by the CLI build),
under the SIL Open Font License 1.1 (full texts: `OFL-Inter.txt`, `OFL-JetBrainsMono.txt` in the same directory).
They are not embedded in HTML or SVG output. No CJK coverage (D-04).

| Font file                   | Upstream release                                                                                                                                        | Copyright                                   | SHA-256                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------ |
| `Inter-Regular.ttf`         | rsms/inter v4.1, `Inter-4.1.zip` (`extras/ttf/`), zip sha256 `9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e`                         | (c) 2016 The Inter Project Authors          | `40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82` |
| `Inter-Bold.ttf`            | same archive                                                                                                                                            | (c) 2016 The Inter Project Authors          | `288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f` |
| `JetBrainsMono-Regular.ttf` | JetBrains/JetBrainsMono v2.304, `JetBrainsMono-2.304.zip` (`fonts/ttf/`), zip sha256 `6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf` | (c) 2020 The JetBrains Mono Project Authors | `a0bf60ef0f83c5ed4d7a75d45838548b1f6873372dfac88f71804491898d138f` |
