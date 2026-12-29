- `ChildCommandLookup` of `sh -c` with one plain command tells how it ends when the command is not there (`miss`), so a
  host that cannot wait for a child answers `spawnSync` as Node does.
