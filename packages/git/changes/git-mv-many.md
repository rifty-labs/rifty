### Changed

- `move()` takes a list of `[from, to]` pairs and writes the index once. It returns the new names the index cannot have (`.git/x`): git leaves those entries out.

### Fixed

- `move()` keeps the `assume-unchanged` mark of an entry, and the stages of a conflict below the new name.
