### Changed

- How `find` reads its expression, which words `xargs` puts in one command line, and how `test` reads its words are rewritten from observed behaviour.

### Fixed

- `xargs -I '' -n 2` (or `-L 1`) drops `-I` with the warning of GNU xargs. Before, it kept the empty `-I`: empty words in place of the items, or an error.
- `xargs -L x` and `-l 0` print only the error, as GNU xargs; before, with `-n` or `-I` also a warning.
- `xargs -P N`: of several failures the highest status is `xargs`' own, as with GNU; the last one's only when a failure kept a waiting command from starting. Before, always the last one's.
- `xargs -I '' cmd ''` puts the item in place of the empty word, as GNU xargs. Before, the word stayed empty.
- `find ( ( … -true … ) )` and bash's `test ( ( … ) )` read tens of thousands of parentheses in one another, and of `!`. Before, some thousands ended in `Maximum call stack size exceeded`.
