---
area: shell
status: draft
title: rifty git keeps a leading UTF-8 BOM in repo and patch bytes, as real git
created: 2026-11-17
why: shell git drops a leading UTF-8 BOM in config/stash and refuses BOM'd patches git applies, so rewritten files differ from real git
sources: [ADR-0167, docs/adr/runtime-js/0069-readable-set-encoding.md, docs/backlog/shell/git-command-isomorphic.md, docs/public/compat/git.md]
code: [packages/git/src/fs-adapter.ts, packages/git/src/git.ts, packages/shell/src/commands/git.ts]
---

## Context

REV-12 discovery of the UTF-8 BOM decode fix (2026-11-17), outside its io/runtime-js scope.
`git diff`, `git show` and `git apply` keep the bytes since A22 (`DiffEntry.byteHunks`, `git-diff-apply-bytes.integration.test.ts`); `DiffHunk.lines` stays UTF-8 text.

Default `new TextDecoder()` strips leading `EF BB BF` at:

- `git/src/worktree-entry.ts` — retarget a tracked symlink to U+FEFF followed by `target`, then `git stash push` and `git stash pop`. Git 2.43.0 keeps the prefix. On cf674b2a0 the Memory VFS link reads `target`.
- `git/src/fs-adapter.ts:112` — iso-git `fs.promises.readFile(p,'utf8')` emulation (Node keeps BOM). BOM'd `.git/config` + `git config foo.bar baz` → rifty file starts `5b636f72655d0a09`, real git keeps `efbbbf5b636f7265`. Same read-modify-write: packed-refs, stash reflog append.

Not decoded, but of the same patches: a BOM before a patch is refused (`git.apply.format`). Git 2.53 applies the one with `diff --git`, exit 0, and refuses the traditional one, exit 128 `patch fragment without header at line 3` (`shell/git-apply-header-search`).

Probes: sweep scratch (real shell builtin + Memory VFS) vs docker git 2.39.5; show/config/diff re-run local git 2.50.1 (Apple Git-155), same bytes.
Parse side safe with BOM kept: GitConfig `trim` eats U+FEFF; ignore@5.3.2 strips `^\uFEFF` (= real git check-ignore); BOM'd HEAD fails in real git too.
Fault: corrupt-input (bytes dropped on output/write-back; malformed patch admitted) + lossy-aggregate (`lineDiff` collides BOM/no-BOM) at the git decode boundary.
Compat: `docs/public/compat/git.md` rows `apply`, `config` (BOM unnamed).
Dedup: searched docs/backlog, traps.md, ADR §Declined for bom/FEFF/TextDecoder/git show/apply/lineDiff/fs-adapter — no match. Nearest: `git-state-workflows-reflog-conflicts-patches` (apply scope, no decode), `byte-exact-command-output` (head/tail U+FFFD).

Also (sweep critic, code read): iso-git `mergeFile` (isomorphic-git@1.38.5
`index.js:8087-8123`) decodes with the global Buffer = io's, so since the
2026-11-17 io fix a 3-way merge keeps the BOM (git 2.50.1 probe: merged head
`efbbbf41310a`) — no regression case yet.

## Next

Owner shell (`packages/git` + shell git builtin); trigger: next git byte-fidelity or `git apply` work, or a user BOM'd-repo report.
RED first: BOM'd `.git/config` + `git config foo.bar baz` keeps `efbbbf`.
With `shell/git-apply-header-search`, RED: BOM'd traditional patch → exit 128 `patch fragment without header`; BOM'd git-format patch → exit 0, applied.
