---
area: shell
status: draft
title: rarer forms of git fetch, pull, clone and remote that answer otherwise than git
created: 2026-12-24
why: each fails aloud or leaves refs git deletes; the ordinary forms are done
sources: [host git 2.53.0 and 2.56.1 beside rifty, review of PR 1490, "audit 2026-12-29 A26", docs/backlog/shell/reference/git-audit-2026-12-29-b/a26.mts]
code: [packages/git/src/fetch-plan.ts, packages/git/src/git.ts, packages/git/src/merge.ts, packages/git/src/shallow.ts]
---

## Context

| Case | git | rifty |
|---|---|---|
| `git pull` in a clone of one branch, that branch deleted on the server | 1, `couldn't find remote ref …` | 128, `Could not find …` |
| the server's HEAD names a branch that is not there, `git fetch` where nothing is followed | 0 | fails |
| `git pull` without any remote | 1, `There is no tracking information …` | 128, `The function requires a "remote OR url" parameter …` |
| `git fetch --depth 1 origin side` in a clone of `--depth 1` | brings what differs | the files again: that takes a thin pack, which git does not read from `.git` |
| `git fetch <fork>`, over 256 commits behind and none of its refs here | brings what is new | the history again |
| `git fetch --prune-tags`, a tag of the server moved here | 1, `would clobber existing tag` | 0, the tag stays as here |
| `git remote remove origin` | deletes `origin/*` | leaves them |
| `git fetch origin +side:refs/remotes/origin/side` | writes that ref | 128, `Could not find +side.` |
| the first `git fetch` of a remote added by hand with one branch | makes `<remote>/HEAD` | does not |
| `git fetch`, the server's HEAD names another branch now | `origin/HEAD` stays | follows it |
| `git fetch --tags`, a line `^refs/tags/*` | brings no tag | brings them |
| `git fetch -p`, a line with a short name of the server or none (`side:refs/heads/work`, `:refs/heads/work`) | deletes `work`, though the server feeds it; exit 1 where it had to move | keeps and moves it, 0 |
| `remote.origin.fetch = +refs/pull/*/head:refs/remotes/origin/pr/*` | brings them | 128, `git.fetch.refspec` |
| a `fetch` line for `refs/pull/*`, `refs/notes/*`, for `refs/tags/*` without `--tags` | brings them | 0, brings none |
| a line without `+` onto a tag that is here (`refs/heads/main:refs/tags/v1`) | 1, `would clobber existing tag` | 0, the tag moves: a commit only it named is lost |
| branches into `refs/tags/*`, the server has a tag of that name | 128, `Cannot fetch both …` | 0, the branch goes there; `-p` prunes; also beside a line with `*` in the middle (`refs/heads/*/x:…`), which was an internal error before PR 2133 |
| `git fetch -p` with such a line, the server has the tag | the tag is there afterwards, but not with `--tags` or `tagOpt = --no-tags` | deletes it |
| `git fetch -p --prune-tags` with such a line, a branch of the server feeds a tag that has not changed | the tag is there afterwards | deletes it |
| `HEAD` on a branch that is a symbolic ref, or `ref:` and two blanks in `.git/HEAD`; a branch whose file is a link to the current one's (none is made by rifty's git) | 128; the branch alone moves | 0, the current branch moves |
| `git fetch --depth 1`, the branch here is just behind that commit | 1, `[rejected]` | 0, moves forward |
| `fetch = +refs/tags/x:refs/heads/y`, an annotated tag | 1, `y` stays | 0, `y` names the tag |
| `git push -u <url> main`, then `git pull` | pulls from the address | 128, `The function requires a "remote OR url" parameter …` |
| `git fetch` in a clone of one branch, another one followed: two requests, the second breaks off | 128, `origin/*` stays | 128, `origin/main` has moved |
| `git fetch -p --prune-tags`, a new annotated tag `dir` where `dir/x` was, its pack breaks off | 128 | 0, no `dir` until the next one |
| `git fetch origin shallow-fix`, `git clone -b shallow-fix`, any branch with `shallow` in its name that the server has not | `couldn't find remote ref …` | 128, `git push from a shallow clone is not supported …` (`isShallowPushError`) |
| `git fetch --deepen=<n>`, the branch asked for by a second request (the one followed is gone or another) | n commits more | 2n where both reach |
| `git fetch --deepen=<n>`, ids in capitals or CRLF in `.git/shallow` | deepens | the boundary stays |
| `git fetch --tags`, a tag `v1` where an empty directory `refs/tags/v1` is left | brings `v1` | 0, no `v1`; `-p --prune-tags` brings it |
| `git fetch` without `-p`, `dir/x` here and `dir` there, or the reverse | 1, the other refs move | 128 `ENOTDIR`, those before it have moved; 0 and both stay where they are packed |
| `git pull` where the fetch fails | 1 | 128 |
| `git ls-remote`, an annotated tag | a line `refs/tags/x^{}` too | without it |
| a `.git` file whose path ends with a space, `fetch` breaks off (by the API; the shell takes no such file) | `origin/*` stays | it names what is not here |
| a password in an address with three slashes, `http:///u:p@host/r`: advice and server's words of `git push` | shown | shown; with two slashes it is hidden |
| a server that says `version 1` before its list | 0 | 128 |
| `git pull` with `remote.origin.fetch = +refs/heads/*:refs/heads/*` | 0, the branch and the files are the server's | 128, `git.pull.into-current-branch` |
| `git clone --no-tags` | writes `remote.origin.tagOpt = --no-tags` | does not |
| `git clone --single-branch -b <tag>`; the server's HEAD is a commit | `remote.origin.fetch` names the tag; there is none | names all branches |
| `git clone` of an empty repository whose HEAD is `trunk` | the branch is `trunk` | `main` |
| the same with short ref `none`, by the API | 128 | 0 |
| `clone` by the API into an empty `.git` of the caller, no space for the pack | refuses that directory at once | leaves `origin/*`, and the next one refuses |
| `git clone --single-branch` or `--depth 1`, the server's HEAD is a commit, or `-b <tag>` | brings the tags of its commits | no tags; of `-b <tag>` that one |
| `git clone --no-tags -b <tag>` | keeps the tag | its commit alone |
| `git clone --single-branch` or `--depth 1`, the server's HEAD is a commit and also the tip of a branch | the branch | 128, `Could not find …` |
| `git clone`, the server's HEAD is a commit | no `origin/HEAD` | `origin/HEAD` with its id |
| `git clone`, HEAD is a commit after it (`-b <tag>` too) | the advice on a detached HEAD | silent |
| `clone` by the API with short ref `v2`, both a branch and a tag | the branch | the tag |
| `git clone`, also with `-b`, the server's HEAD names a branch that is not there | 0 with a warning, no warning with `-b` | 128, `Could not find HEAD.` |
| `clone` by the API into a `.git` with `origin` and several `fetch` lines | refuses the directory | the last line becomes the pattern of all branches |
| `git init` where `.git/config` is empty | writes `[core]` | leaves it empty |

`planFetch` decides what is asked for.

Ids in capitals (audit 2026-12-29 A26, S4, silent): `clone --depth 1` of 3 commits over `git http-backend`, the id in
`.git/shallow` upper-cased by hand. Three `fetch --deepen=50` in a row: 0 each, `.git/shallow` and the one commit stay,
`rev-parse --is-shallow-repository` `true`. Git 2.53.0, same steps from `file://`: the whole history after one. Id as
written (control): rifty too. `getCommitsThatAddFiles` of `@changesets/git` 4.0.2 repeats `fetch --deepen=50` while
the commit has no parent and the repository is shallow, with no bound: read in its `dist/index.mjs` (the version
`tests/registry-locks/nocoi-changesets` locks). `changeset version` (CLI 3.2.0 on host Node, its `git` rifty's) was still
fetching when cut after 10 s; exit 0 with the id as written, and with host git: `changesets.mts`, `changesets.txt`
beside `reference/git-audit-2026-12-29-b/a26.mts`, output `a26.txt`. Where: `packages/git/src/shallow.ts` (ids read in any case),
isomorphic-git's `_fetch` (the server's `unshallow` id is taken out of those of the file as written).

14 forms of `.git/shallow`, `rows-deepen.mts`, output `rows-deepen.txt`, same folder. One capital: as all. CRLF, a space or
a tab after the id: git deepens, rifty 128, `Could not find <id>…`. An empty file: git 1, `Could not read <id>`, rifty 0.
No newline at the end, a line twice, an id that is not here, an empty line or a space before the id (128): as git.
