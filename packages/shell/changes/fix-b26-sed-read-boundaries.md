### Fixed

- `sed` keeps a line whole when a stdin source reuses its buffer between reads.
- `sed` on a closed stdin (`<&-`, a run given no stdin) says `sed: read error on stdin: Bad file descriptor` and exits 4, as GNU sed does; it used to read nothing and exit 0.
- `timeout` and Stop end a `sed` that is busy with a large file or with fast input; it used to run to the end and exit 0.
