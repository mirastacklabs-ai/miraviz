# CLI reference

```text
miraviz profile <data-file|snapshot> [--json]
miraviz sources list | test <name> | discover <source> [--kind <kind>] [--label <name>] [--service <name>] [--match <selector>] [--from <t> --to <t>] [--limit <n>] [--json]
miraviz fetch <spec> [--data <id>] [--from <t> --to <t>] [--source <dataId>=<name>]
miraviz validate <spec> [--json]
miraviz render <spec> [--html] [--svg] [--png] [--theme light|dark] [--out <dir>]
miraviz init <spec> [--from <data-file|source>]
miraviz examples list | show <name> | copy <name>
miraviz serve <file.html> | serve --live <spec> [--port <n>] [--no-open]
miraviz skills install | uninstall | status [--json]
```

`miraviz --help` prints this list, `miraviz --version` prints the version, and `--help` after a command prints that command's usage.

## Rules for every command

- All user paths must resolve under the working directory (`E_PATH`), except the `--out` directory. `skills` writes only
  in Claude Code's skills directory (see below).
- Only `fetch`, `sources test`, `sources discover` and `serve --live` use the network.
- Output is capped: `profile` at 4096 bytes, `validate` at 50 diagnostics, everything else at 16 KiB (lists are cut and `"truncated": true` is added).
- All text from data and backends is sanitized before it reaches the terminal.

## Commands

| Command | What it does |
| --- | --- |
| `profile <data-file\|snapshot>` | Prints a shape summary (kind, labels, ranges, hints) of a data file or snapshot, at most 4 KB. |
| `sources list` | Lists the sources in `miraviz.sources.json`. Never prints secrets. |
| `sources test <name>` | Probes one source. Exit 0 if reachable, 4 if not. |
| `sources discover <source>` | Lists names a source knows (metric names, labels and label values, log fields and streams, indices, trace services and operations, profile types) so queries use real names. Names only, never data; writes no file. See [sources](sources.md#discover-names). |
| `fetch <spec>` | Runs the spec's source queries and writes snapshots to `.miraviz/snapshots/`. |
| `validate <spec>` | Checks the spec against the schema and the representation rules. |
| `render <spec>` | Writes `<specName>.html` (default), `.svg` or `.png` next to the spec. No network. |
| `init <spec>` | Writes a starter spec. Never overwrites (`E_FILE_EXISTS`). Offline. |
| `examples list\|show\|copy` | Bundled examples; `copy <name>` creates `./<name>/` with the spec and data. |
| `serve <file.html>` | Opens an HTML file under the working directory in the default browser. No server. |
| `serve --live <spec>` | Starts the live server on `127.0.0.1`. |
| `skills install\|uninstall\|status` | Claude Code skills for the npm route: copies `visualize` and `export` to `~/.claude/skills/miraviz-visualize` and `miraviz-export` (or under `$CLAUDE_CONFIG_DIR`), removes those copies, or shows their state. Touches only directories it installed (marker file `.miraviz-managed.json`) and never writes through a symlink. See [Install](install.md#claude-code-skills-from-npm). |

### Flags

| Flag | Command | Meaning |
| --- | --- | --- |
| `--json` | all | One JSON document on stdout, nothing on stderr. |
| `--from <t> --to <t>` | `fetch` | Override the spec's time range. Both or neither. Times are `now`, `now-<duration>` (`now-6h`) or ISO-8601 with a zone. |
| `--data <id>` | `fetch` | Fetch only this data entry. Repeatable. |
| `--source <dataId>=<name>` | `fetch` | Use another configured source of the same type for an entry. Repeatable. |
| `--html`, `--svg`, `--png` | `render` | Output formats, any mix. None means HTML only. |
| `--theme light\|dark` | `render` | Overrides the spec's theme. |
| `--out <dir>` | `render` | Write outputs here (created if missing). |
| `--from <data-file\|source>` | `init` | Base the starter on a data file or a configured source's type. |
| `--kind <kind>` | `sources discover` | What to list: `metrics`, `labels`, `label-values`, `logs`, `services`, `operations` or `profile-types` (the kinds depend on the source type; default: the type's first). |
| `--label <name>` | `sources discover` | With `--kind label-values`: the label, field or attribute whose values are listed. |
| `--service <name>` | `sources discover` | With `--kind operations`: the service. |
| `--match <selector>` | `sources discover` | A backend-side filter: series selector, stream selector, LogsQL filter, index pattern, TraceQL or Pyroscope selector. |
| `--from <t> --to <t>` | `sources discover` | Time range to look in (default `now-1h` to `now`). Both or neither. |
| `--limit <n>` | `sources discover` | Names to return, 1-1000 (default 500). |
| `--port <n>` | `serve --live` | Port 1024-65535 (default: random). |
| `--no-open` | `serve --live` | Do not open the browser; print the URL only. |

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | OK (warnings allowed). |
| 1 | Validation error in the spec. |
| 2 | Input error: usage, path, file, config. |
| 3 | Internal error. |
| 4 | Backend error (`F_*`) from `fetch`, `sources test`, `sources discover` or `serve --live`. |

When several apply, the highest-priority one wins in the order 3, 2, 4, 1.

## `--json` envelope

With `--json`, stdout is exactly one compact JSON document plus a newline. On failure, every command prints:

```json-fragment
{ "ok": false, "diagnostics": [ { "code": "E_SCHEMA", "severity": "error", "pointer": "/panels/0/chart", "message": "...", "suggestion": "..." } ] }
```

with at most 50 diagnostics and the exit code from the table above. Successful outputs:

| Command | Output |
| --- | --- |
| `profile` | the shape summary, without an envelope |
| `sources list` | `{ ok, file, sources: [{ name, type, flavor?, url, auth, headers }] }` |
| `sources test` | `{ ok, result: { name, type, ok, latencyMs, error? } }` |
| `sources discover` | `{ ok, source, type, kind, label?, service?, names, count, truncated }` |
| `fetch` | `{ ok, entries: [...], diagnostics }` |
| `validate` | `{ ok, valid, errorCount, warningCount, diagnostics, truncated }` |
| `render` | `{ ok, outputs: [{ format, file, bytes }], diagnostics }` |
| `init` | `{ ok, file, from? }` |
| `examples list` | `{ ok, examples: [{ name, title, kind, intent, chart }] }` |
| `examples show` | `{ ok, name, title, description, spec, files }` |
| `examples copy` | `{ ok, dir, files }` |
| `serve <file.html>` | `{ ok, file }` |
| `serve --live` | `{ ok, url, port }`, then the server runs until SIGINT or SIGTERM |
| `--help` | `{ ok, usage: [...] }` |

Without `--json`, results are readable text on stdout and diagnostics go to stderr as
`<severity> <code> <file>#<pointer>: <message> (<suggestion>)`.

Error codes are listed on the [error codes page](errors.md).
