### Fixed

- `wc`, `head`, `tail`, `grep`, `cat` with options, `git commit -F -` and `git apply` keep their input whole when a stdin source reuses its buffer between reads; they used to read later bytes in place of earlier ones and exit 0. `StdinReader.read` documents it: the bytes are the reader's only until the source's next read. The copy costs memory: backlog `shell/stdin-drain-memory`. Still wrong from such a source: a line of `. /dev/stdin` held while an INT trap that reads stdin runs, and two commands that read one source at once (backlog `runtime-js/stdin-bytes-kept-past-next-read`).
