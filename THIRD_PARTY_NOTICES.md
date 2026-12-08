# Third-party notices

miraviz is licensed under Apache-2.0 (`LICENSE`, `NOTICE`). This file lists everything third-party that the published
package (`plugin/bin/miraviz.mjs`, `plugin/bin/assets/`, `plugin/examples/`) contains.

How the list is derived (C5, D-161): `plugin/bin/miraviz.mjs` is built by esbuild with every dependency inlined, and esbuild
marks each inlined module with a `// ...node_modules/.pnpm/<name>@<version>/node_modules/<name>/...` comment. The set of
`<name>@<version>` in those comments is the bundle's actual third-party input. `tests/third-party-notices.test.ts` rebuilds that set
from the built bundle and fails when a package or version is missing from the table below. The echarts browser bundle
(`ECHARTS_BUNDLE_JS`, built from the same pinned echarts by `packages/render-echarts/scripts/bundle.mjs`) holds the same
packages (echarts, zrender, tslib) and adds nothing else. Files copied next to the bundle (the resvg wasm, the fonts) are listed
separately.

## Bundled in `plugin/bin/miraviz.mjs`

| Package              | Version | Licence      | Copyright                                                   | Used by                                                                                                        |
| -------------------- | ------- | ------------ | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| ajv                  | 8.20.0  | MIT          | (c) 2015-2021 Evgeny Poberezkin                             | `@miraviz/core` spec and query-shape validation                                                                |
| fast-deep-equal      | 3.1.3   | MIT          | (c) 2017 Evgeny Poberezkin                                  | ajv                                                                                                            |
| json-schema-traverse | 1.0.0   | MIT          | (c) 2017 Evgeny Poberezkin                                  | ajv                                                                                                            |
| fast-uri             | 3.1.9   | BSD-3-Clause | (c) 2011-2021 Gary Court; (c) 2021-present The Fastify team | ajv                                                                                                            |
| echarts              | 5.6.0   | Apache-2.0   | (c) 2017-2024 The Apache Software Foundation                | core only, no extensions (D-04): SVG rendering, and its code is inlined in every HTML page with a chart (D-14) |
| zrender              | 5.6.1   | BSD-3-Clause | (c) 2017 Baidu Inc.                                         | echarts                                                                                                        |
| tslib                | 2.3.0   | 0BSD         | (c) Microsoft Corporation                                   | echarts                                                                                                        |
| @resvg/resvg-wasm    | 2.6.2   | MPL-2.0      | (c) the resvg and resvg-js authors                          | `@miraviz/raster` PNG output (`render --png`): the JavaScript glue is inlined, the wasm is shipped as a file   |

echarts also embeds code derived from d3.js (BSD-3-Clause, (c) 2010-2016 Mike Bostock; the files are named in the echarts `LICENSE`,
text below).

## Shipped next to the bundle in `plugin/bin/assets/`

`resvg.wasm` is the unmodified `index_bg.wasm` of `@resvg/resvg-wasm` 2.6.2 (MPL-2.0; table above), loaded from disk by `render --png`,
never from the network. MPL-2.0 (section 3.2): the wasm is unmodified, and its source is at https://github.com/yisibl/resvg-js and
https://github.com/RazrFalcon/resvg (resvg-wasm 2.6.2 is built from resvg-js; resvg itself is MPL-2.0). Full licence text:
https://www.mozilla.org/MPL/2.0/. The fonts are listed in the next section.

## Bundled fonts (PNG output only)

Fonts are shipped unmodified in `packages/raster/assets/fonts/` (copied to `plugin/bin/assets/fonts/` by the CLI build),
under the SIL Open Font License 1.1 (full texts: `OFL-Inter.txt`, `OFL-JetBrainsMono.txt` in the same directory).
They are not embedded in HTML or SVG output. No CJK coverage (D-04). Only Regular and Bold Inter and Regular JetBrains Mono are
bundled: italic and mono bold requests use the nearest bundled face (D-82). Neither upstream copyright notice declares a
Reserved Font Name, so none applies to these unmodified files.

| Font file                   | Upstream release                                                                                                                                        | Copyright                                   | SHA-256                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------ |
| `Inter-Regular.ttf`         | rsms/inter v4.1, `Inter-4.1.zip` (`extras/ttf/`), zip sha256 `9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e`                         | (c) 2016 The Inter Project Authors          | `40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82` |
| `Inter-Bold.ttf`            | same archive                                                                                                                                            | (c) 2016 The Inter Project Authors          | `288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f` |
| `JetBrainsMono-Regular.ttf` | JetBrains/JetBrainsMono v2.304, `JetBrainsMono-2.304.zip` (`fonts/ttf/`), zip sha256 `6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf` | (c) 2020 The JetBrains Mono Project Authors | `a0bf60ef0f83c5ed4d7a75d45838548b1f6873372dfac88f71804491898d138f` |

## Licence texts and notices

### Apache ECharts: NOTICE (Apache-2.0)

The Apache-2.0 text is the same as this repository's `LICENSE`. ECharts' NOTICE, verbatim:

```text
Apache ECharts
Copyright 2017-2024 The Apache Software Foundation

This product includes software developed at
The Apache Software Foundation (https://www.apache.org/).
```

### MIT: ajv, fast-deep-equal, json-schema-traverse

Copyright (c) 2015-2021 Evgeny Poberezkin (ajv); (c) 2017 Evgeny Poberezkin (fast-deep-equal, json-schema-traverse)

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### BSD-3-Clause: zrender

```text
BSD 3-Clause License

Copyright (c) 2017, Baidu Inc.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

* Neither the name of the copyright holder nor the names of its
  contributors may be used to endorse or promote products derived from
  this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### BSD-3-Clause: d3.js (embedded in echarts)

```text
Copyright 2010-2016 Mike Bostock
All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

* Neither the name of the author nor the names of contributors may be used to
  endorse or promote products derived from this software without specific prior
  written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### BSD-3-Clause: fast-uri

```text
Copyright (c) 2011-2021, Gary Court until https://github.com/garycourt/uri-js/commit/a1acf730b4bba3f1097c9f52e7d9d3aba8cdcaae
Copyright (c) 2021-present The Fastify team <https://github.com/fastify/fastify#team>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright
      notice, this list of conditions and the following disclaimer in the
      documentation and/or other materials provided with the distribution.
    * The names of any contributors may not be used to endorse or promote
      products derived from this software without specific prior written
      permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDERS AND CONTRIBUTORS BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

                                  *   *   *

The complete list of contributors can be found at:
- https://github.com/garycourt/uri-js/graphs/contributors
```

### 0BSD: tslib

```text
Copyright (c) Microsoft Corporation.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```
