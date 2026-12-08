# Query guide: Elasticsearch / OpenSearch query DSL

For sources of type `elasticsearch` (flavors `elasticsearch` 8-9 and `opensearch` 2-3; the flavor changes nothing in
the request). Signal guide: [logs](../signal-guides/logs.md). Elasticsearch yields log lines only: there are no
aggregations in this connector.

## Discover names first

Never guess an index, `timeField` or field name. Before writing the query, list the real ones (names only):

```text
miraviz sources discover <source> --kind logs --json                    # indices, aliases, data streams
miraviz sources discover <source> --kind labels --match 'logs-*' --json # field names of an index pattern
```

Pick `timeField` (usually `@timestamp`), `fields.message`, `fields.level` and `fields.labels` from `names`. Prefer the
`.keyword` variant of a text field for `term` filters and labels.

## The `query` object

```json-fragment
{
  "index": "logs-*",
  "query": { "bool": { "filter": [{ "term": { "service.name": "checkout" } }, { "match": { "message": "timeout" } }] } },
  "timeField": "@timestamp",
  "fields": { "message": "message", "level": "log.level", "labels": ["service.name", "host.name"] }
}
```

| Field            | Rule                                                                                                                          |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `index`          | required; letters, digits and `. * , : + -` (so `logs-*` and `logs-a,logs-b` work), no leading `_` (or exactly `_all`), 1-256 |
| `query`          | required; the query DSL clause only (what goes under `"query":` in a search body), at most 16 KiB and 32 levels deep          |
| `timeField`      | required; the date field the range filter and sort use, 1-128 chars                                                           |
| `fields.message` | required; the field shown as the log message                                                                                  |
| `fields.level`   | optional; the field holding the level (normalized: `err` -> `error`, `warning` -> `warn` ...)                                 |
| `fields.labels`  | optional; at most 20 unique field names kept as labels (use them in `filter`, `count_over_time.by`, `encoding.color`)         |

Anything else (`size`, `sort`, `aggs`, `_source`, a `range` on `timeField`) is not part of the object
(`E_QUERY_SHAPE`).

What the connector sends: `POST /<index>/_search` with
`bool.filter: [<your query>, range on timeField (inclusive, epoch_millis, from time)]`, sort `timeField` descending
then `_doc`, pages of at most 10,000 hits with `search_after`, until `maxLogLines` (100,000). So **do not add a time
range yourself**; the user's `time` is the only range.

Field names are dotted paths into `_source` (`log.level`, `service.name`); nested objects are flattened. Hits without
a usable `timeField` value make the whole fetch fail (`F_QUERY`, parse error).

## Limits and failure modes

- More than `maxLogLines` matches: newest lines kept, `W_TRUNCATED` (`maxLogLines`). With equal timestamps across
  shards, `search_after` may skip or repeat a few documents (no point-in-time in v1): do not use these tables for exact
  counts.
- `timed_out: true` or failed shards in the response: `F_QUERY` with the first failure reason (never partial data).
- Backend errors (unknown field type, bad DSL, `max_result_window`) come back as `F_QUERY` or `F_LIMIT` with the
  backend message (untrusted text). A wrong `index` pattern shape is `E_QUERY_SHAPE`; a missing index is `F_QUERY`.

## Cheatsheet

```text
{ "match_all": {} }                                                 everything in the time range
{ "match": { "message": "payment timeout" } }                       analysed text, any word (and: "operator": "and")
{ "match_phrase": { "message": "payment timeout" } }                exact phrase
{ "term": { "service.name": "checkout" } }                          exact value on a keyword field
{ "terms": { "log.level": ["error", "fatal"] } }                    any of
{ "range": { "http.response.status_code": { "gte": 500 } } }        numeric or date comparison
{ "exists": { "field": "error.message" } }                          field present
{ "wildcard": { "url.path": "/api/*" } }   { "regexp": { "host.name": "web-[0-9]+" } }
{ "query_string": { "query": "service.name:checkout AND message:timeout" } }
{ "bool": { "filter": [...], "must": [...], "should": [...], "must_not": [...] } }
```

Use `bool.filter` for exact conditions (cheap, not scored) and `must_not` to exclude; use `match` on text fields
and `term` on keyword fields (a `term` on an analysed `message` finds nothing). `fields.level` must name the field
that really holds the level, or every line shows `unknown`.

## Examples

Error lines from one service, with labels for filtering:

```json
{
  "version": "1",
  "title": "Checkout errors",
  "ask": "show checkout errors from the last 2 hours",
  "time": { "from": "now-2h", "to": "now" },
  "data": {
    "errors": {
      "source": "es-prod",
      "query": {
        "index": "logs-*",
        "query": {
          "bool": {
            "filter": [
              { "term": { "service.name": "checkout" } },
              { "terms": { "log.level": ["error", "fatal"] } }
            ]
          }
        },
        "timeField": "@timestamp",
        "fields": { "message": "message", "level": "log.level", "labels": ["service.name"] }
      }
    }
  },
  "panels": [
    {
      "id": "error-lines",
      "title": "Checkout errors",
      "intent": "log-table",
      "data": "errors",
      "chart": "table",
      "rationale": "The user wants to read the failing checkout lines, newest first."
    }
  ]
}
```

Counting what a text search finds, per minute:

```json
{
  "version": "1",
  "title": "Timeout volume",
  "ask": "how often do timeouts appear in the logs? last 6 hours",
  "time": { "from": "now-6h", "to": "now" },
  "data": {
    "timeouts": {
      "source": "es-prod",
      "query": {
        "index": "logs-*",
        "query": { "match_phrase": { "message": "timeout" } },
        "timeField": "@timestamp",
        "fields": { "message": "message", "level": "log.level" }
      }
    }
  },
  "panels": [
    {
      "id": "timeouts-per-5m",
      "title": "Timeout lines per 5 minutes",
      "intent": "log-volume",
      "data": "timeouts",
      "transform": [{ "op": "group_by_level", "step": "5m" }],
      "chart": "bar",
      "rationale": "Elasticsearch gives lines only, so the CLI buckets them by level; the line cap makes this approximate."
    }
  ]
}
```
