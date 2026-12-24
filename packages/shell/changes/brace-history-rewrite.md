### Changed

- Brace expansion is rewritten from observed behaviour and checked against recorded answers of live bash.

### Fixed

- `{1..3{a,b}}` stays text, as in bash: a group whose two sides of `..` both begin with a number is not expanded inside.
