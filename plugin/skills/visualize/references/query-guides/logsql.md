# Query guide: LogsQL (VictoriaLogs)

For sources of type `victorialogs`. Signal guide: [logs](../signal-guides/logs.md).

## Discover names first

Never guess a field or stream. Before writing `expr`, list the real ones (names only):

```text
miraviz sources discover <source> --kind labels --json                       # field names
miraviz sources discover <source> --kind label-values --label service --json # values of one field
miraviz sources discover <source> --kind logs --json                         # streams, e.g. {service="checkout"}
```

`--match` takes a LogsQL filter (default `*`). Values of `_msg`, `_time`, `_stream` and `_stream_id` are refused
(they are log content, not names). Pass the spec's range as `--from`/`--to` when it is not the last hour.
Use only names from `names`.

## The `query` object

```json-fragment
{ "expr": "app:=checkout level:error", "limit": 2000 }
```

- `expr`: LogsQL, 1-4096 characters; `limit`: 1-100000, optional. No other fields (`E_QUERY_SHAPE`).
- **Two request kinds, picked by the text of `expr`.** An expression containing a `| stats` pipe (regex
  `\|\s*stats\b`) goes to `/select/logsql/stats_query_range` with `step` and becomes a `metric` matrix. Anything
  else goes to `/select/logsql/query` with `limit` and becomes `log` data. **Always write the explicit `| stats`
  pipe**; shorthands such as `| count()` are sent as a line query. The expression is never rewritten.
- Time comes from `time` (sent as `start`/`end`, RFC 3339). Do not add `_time:` filters; they would only narrow the
  range the user asked for.
- Which lines come back when more match than `limit` is up to VictoriaLogs; the result is flagged `W_TRUNCATED`
  (`maxLogLines`, default 100,000). Narrow the filter or aggregate with `| stats`.

## Cheatsheet

```text
# filters (space = AND, OR, NOT / !)
error                              word match, any field of the message
"payment timeout"                  phrase
app:=checkout                      exact field value          level:in(error, fatal)
msg:~"status=5[0-9]{2}"            regex
level:error OR level:fatal         !healthcheck               {app="checkout"}   stream filter (fast)
# pipes
... | fields _time, _msg, level    ... | sort by (_time desc)     ... | limit 100
... | uniq by (app)               ... | extract "status=<status> "
# statistics: always the explicit stats pipe
... | stats by (level) count() as hits
... | stats by (app, level) count() as hits
... | stats avg(duration) as avg_duration, quantile(0.95, duration) as p95
```

Stream filters (`{app="checkout"}`) and `field:=value` are cheapest; put them first, free-text last. Fields are
whatever the logs carry; `_msg`, `_time` and `_stream` are built in. The level comes from a `level` field of the
record when present.

## Pitfalls

| Symptom                                         | Fix                                                                                                                    |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `F_QUERY` "cannot parse query"                  | check quotes (`\"` inside JSON), parentheses and pipe names; use `:=` for exact matches                                |
| stats expected but lines came back              | write `\| stats ...` literally; `\| count()` alone is a line query                                                     |
| `table` panel on a stats query (or the reverse) | `E_SIGNAL_CHART_MISMATCH`: tables need a line query, `log-volume` needs lines (with `group_by_level`) or a stats query |
| huge result, `W_TRUNCATED`                      | add field filters, shorten the range, or use `\| stats by (...)`                                                       |

## Examples

Lines to a table:

```json
{
  "version": "1",
  "title": "Checkout errors",
  "ask": "show checkout errors from the last hour",
  "time": { "from": "now-1h", "to": "now" },
  "data": {
    "errors": {
      "source": "vlogs-prod",
      "query": { "expr": "{app=\"checkout\"} level:in(error, fatal)", "limit": 2000 }
    }
  },
  "panels": [
    {
      "id": "error-lines",
      "title": "Error lines",
      "intent": "log-table",
      "data": "errors",
      "chart": "table",
      "rationale": "The user wants the failing messages, newest first."
    }
  ]
}
```

Volume computed by VictoriaLogs:

```json
{
  "version": "1",
  "title": "Checkout log volume",
  "ask": "log volume by level for checkout over 6 hours",
  "time": { "from": "now-6h", "to": "now", "step": "5m" },
  "data": {
    "volume": {
      "source": "vlogs-prod",
      "query": { "expr": "{app=\"checkout\"} | stats by (level) count() as hits" }
    }
  },
  "panels": [
    {
      "id": "volume-by-level",
      "title": "Lines per 5 minutes, by level",
      "intent": "log-volume",
      "data": "volume",
      "chart": "bar",
      "rationale": "A stats query returns counts per level and step; the panel stacks them by level."
    }
  ]
}
```

Discouraged form: lines counted on the spec side. The plan says to push aggregation into live queries, so prefer the stats query above; use this only for small ranges:

```json
{
  "version": "1",
  "title": "Checkout levels",
  "ask": "how many lines per level in the last 30 minutes?",
  "time": { "from": "now-30m", "to": "now" },
  "data": {
    "logs": {
      "source": "vlogs-prod",
      "query": { "expr": "{app=\"checkout\"}", "limit": 10000 }
    }
  },
  "panels": [
    {
      "id": "levels",
      "title": "Lines per minute, by level",
      "intent": "log-volume",
      "data": "logs",
      "transform": [{ "op": "group_by_level", "step": "1m" }],
      "chart": "bar",
      "rationale": "Short range, so counting the fetched lines per level is cheap."
    }
  ]
}
```
