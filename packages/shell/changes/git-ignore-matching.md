### Fixed

- `git status` and `git add` ignore exactly the files git ignores (rules inside an ignored directory, directories brought back with `!`).
- `git status` no longer lists an ignored file as untracked beside its staged deletion.
- `git status --porcelain` lists untracked files last, as git does.
- `git add .` and `git add -A` keep a staged file whose directory is a file in HEAD. Before, they took it out of the index.
- `git add` with ignored paths among others adds the others and exits 1. Before, it added nothing. `git add .` with nothing to add exits 0.
- `git add -A -f` adds ignored files. Before, `-f` did nothing there.
- `git add` and `git commit -a` that add many files do not read and write the index for each one: 1000 files took 4-5 s, now about 0.5 s.
- `git add <directory>` with nothing to add exits 0 and says nothing. Before, it called the directory ignored and exited 1.
- `git add build` with `build/` ignored and just taken out of the index says that it is ignored and exits 1.
