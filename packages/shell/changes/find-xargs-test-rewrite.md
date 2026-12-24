### Changed

- How `find` reads its expression, which words `xargs` puts in one command line, and how `test` reads its words are rewritten from observed behaviour.

### Fixed

- `xargs -I '' -n 2` (or `-L 1`) drops `-I` with the warning of GNU xargs. Before, it kept the empty `-I` and stopped with `command too long`.
- `xargs -I '' cmd ''` puts the item in place of the empty word, as GNU xargs. Before, the word stayed empty.
- `find ( ( … -true … ) )` and bash's `test ( ( … ) )` read tens of thousands of parentheses in one another. Before, some thousands ended in `Maximum call stack size exceeded`.
