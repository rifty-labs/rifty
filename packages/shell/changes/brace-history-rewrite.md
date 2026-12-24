### Changed

- Brace expansion is rewritten from observed behaviour and checked against recorded answers of live bash.

### Fixed

- `{1..3{a,b}}` stays text, as in bash 5.3: a group whose two sides of `..` both begin with a number is not expanded inside. So do `{a..z..{1,2}}` and `{a.b{c,d}..e}`.
- `{+01..3}` is `1 2 3`, as in bash: a zero after `+` does not pad.
