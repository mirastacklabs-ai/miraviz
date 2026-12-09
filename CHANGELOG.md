# @mirastacklabs/miraviz

## 0.3.0

### Minor Changes

- 0.3.0: profile snapshots store each distinct frame name and stack once (snapshot format v2 for profiles; v1 snapshots still load, D-184, E2); speedscope files past the 128 MiB per-value limit are read by streaming, all profile bounds kept (D-185, E3).

## 0.2.0

### Minor Changes

- 0.2.0: heatmaps join synced zoom (D1); `miraviz sources discover` (D2); the npm `postinstall` installs the Claude Code skills, plus `miraviz skills install|uninstall|status` (D3); first-use docs and the day-0 skill test (D4).
