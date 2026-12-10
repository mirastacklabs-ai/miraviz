# @mirastacklabs/miraviz

## 0.4.0

### Minor Changes

- 0.4.0: decision-review fixes (D-187). Pages say when data was reduced: a notice when a heatmap averages more than 500 timestamps into columns, a notice when `count_over_time`/`group_by_level` buckets are too many to zero-fill, and "…" on cut log messages and trace attribute values (D-188). A Zipkin span without a timestamp is skipped and flagged ("skipped N spans without a timestamp") instead of failing the file. `sources discover` prints names exactly: names with whitespace, invisible or control characters are quoted as JSON strings, unsafe characters escaped. `W_LOG_SCALE` is not raised for an axis with values ≤ 0 and names the axis. A snapshot from a newer miraviz suggests upgrading (D-189). Compatibility: a fetched Zipkin snapshot that recorded skipped spans (`spansWithoutTimestamp`) is rejected by miraviz 0.3.0 and earlier.

## 0.3.0

### Minor Changes

- 0.3.0: profile snapshots store each distinct frame name and stack once (snapshot format v2 for profiles; v1 snapshots still load, D-184, E2); speedscope files past the 128 MiB per-value limit are read by streaming, all profile bounds kept (D-185, E3).

## 0.2.0

### Minor Changes

- 0.2.0: heatmaps join synced zoom (D1); `miraviz sources discover` (D2); the npm `postinstall` installs the Claude Code skills, plus `miraviz skills install|uninstall|status` (D3); first-use docs and the day-0 skill test (D4).
