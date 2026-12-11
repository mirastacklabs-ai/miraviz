# Troubleshooting

## `miraviz: command not found`

Run it through Node: `node ${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs <args>` (plugin) or `node plugin/bin/miraviz.mjs <args>` (source build).
See [install](install.md).

## `Node.js >= 22.12 is required`

Upgrade Node. The launcher exits with code 3 and prints the version it found.

## `bundle missing`

You are running from a clone that has not been built. Run `scripts/dev.sh build`.

## `E_SOURCES_CONFIG`: not found in the working directory

`fetch`, `serve --live` and `sources` read `miraviz.sources.json` from the current directory only (no upward search). `cd` to the directory that holds it.

## `E_SOURCES_CONFIG`: env var NAME is not allowed

Secrets come only from names defined in `.env.local` in the working directory, or from environment variables whose names
start with `MIRAVIZ_`. Put `NAME=value` in `.env.local`, or rename the variable to `MIRAVIZ_NAME` in both the environment
and `miraviz.sources.json`. This stops a cloned `miraviz.sources.json` from sending an unrelated variable (such as
`GITHUB_TOKEN`) to its backend.

## `E_SOURCES_CONFIG`: auth and headersEnv need an https: url

Credentials are never sent over plain `http:` except to `127.0.0.1`, `::1` or `localhost`. Use an `https:` URL.

## `F_AUTH`: env var NAME is not set

The source names an environment variable that is missing or empty: a `MIRAVIZ_` variable that is not exported, or a name
in `.env.local` with an empty value. A `MIRAVIZ_` environment variable wins over the file.
Other `F_AUTH` messages mean the backend rejected the credentials: check the token and the `auth` type.

## `F_UNREACHABLE`

The URL is wrong or the backend is down. Run `miraviz sources test <name>`. Check the scheme, host, port and any path prefix
(for VictoriaTraces, the Jaeger API prefix belongs in `url`).

## `F_TIMEOUT` or `F_LIMIT`

Narrow the time range, aggregate in the query (`sum by`, `rate`, `topk`), pin a larger step with `time.step`, or raise `limits` for that source.

## `F_QUERY`

The backend rejected the query and its message is shown. Fix the query; see the query guide for the connector in the [sources page](sources.md).

## `E_NO_SNAPSHOT` or `W_STALE_SNAPSHOT`

A source entry has no snapshot, or the snapshot came from a different query or source. Run `miraviz fetch <spec>` (add `--data <id>` for one entry).

## `E_PARSE`: unsupported snapshot format version

A snapshot (`.miraviz/snapshots/...` or a committed `*.snapshot.json`) was written by a newer miraviz than the one
reading it. The error suggests "upgrade miraviz, or re-fetch the snapshot with this version". Older versions cannot read:

| Snapshot | Written by | Readable from |
| --- | --- | --- |
| Profiles (stacks stored once, `miravizSnapshot: 2`) | 0.3.0 and later | 0.3.0 |
| Zipkin traces where spans without a timestamp were skipped | 0.4.0 and later | 0.4.0 |

Metric, log and other trace snapshots keep format 1 and stay readable by every version; newer versions read all older
snapshots. Upgrade miraviz (`npm install -g @mirastacklabs/miraviz`, or update the plugin) or run `miraviz fetch <spec>`
with the version you have. A different message, `miravizSnapshot must be the integer 1 or 2`, means the file is damaged:
fetch it again.

## `E_COUNTER_NO_RATE`, `E_TOO_MANY_SERIES`, `E_INTENT_CHART_MISMATCH`

Validation caught a misleading chart. Apply the suggestion in the diagnostic and see [error codes](errors.md).

## `E_PATH`: outside the working directory

Paths must be under the current directory. Move the file, or for outputs use `--out <dir>`.

## `E_FILE_EXISTS`

`init` and `examples copy` never overwrite. Choose another name.

## `E_FORMAT_UNKNOWN` or `E_PARSE`

The file is not one of the supported formats, or is damaged. The suggestion lists supported formats; re-export the data.

## The live page shows 401 or 403

The token is for one server process, so use the URL printed by the current `serve --live` run, and open it at `127.0.0.1`. A reverse proxy or another host name is refused (`E_HOST`).

## The browser does not open

`serve` ignores a missing opener and still prints the URL. Open it yourself, or use `--no-open`.

## A panel shows a notice such as "timestamps averaged" or "too many buckets to zero-fill"

The page reduced the data to stay small: a heatmap past 500 columns averages consecutive timestamps, and `count_over_time` over a very long span skips zero-filling, so an empty bucket is absent rather than 0. Narrow the time range or use a larger `step`.

## Still stuck

Run the command with `--json` and read the diagnostics: each has a code, a pointer and a suggestion. For `E_INTERNAL`, open an issue with the spec attached.
