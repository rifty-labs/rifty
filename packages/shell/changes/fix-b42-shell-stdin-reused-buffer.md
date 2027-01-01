### Fixed

- `wc`, `head`, `tail`, `grep`, `cat` with options, `git commit -F -` and `git apply` keep their input whole when a stdin source reuses its buffer between reads; they used to read later bytes in place of earlier ones and exit 0. `StdinReader.read` documents it: the bytes are the reader's only until its next read.
