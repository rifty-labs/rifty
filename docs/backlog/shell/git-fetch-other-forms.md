---
area: shell
status: draft
title: rarer forms of git fetch, pull and remote that answer otherwise than git
created: 2026-12-24
why: each fails aloud or leaves refs git deletes; the ordinary forms are done
sources: [host git 2.53.0 and 2.56.1 beside rifty, review of PR 1490]
code: [packages/git/src/fetch-plan.ts, packages/git/src/git.ts, packages/git/src/merge.ts]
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
| `git fetch -p`, no branch is left on the server | deletes `origin/*` | leaves them |
| `git fetch --tags origin side` | moves `origin/side` alone | `origin/main` too |
| `git fetch`, the server's HEAD names another branch now | `origin/HEAD` stays | follows it |
| `git push -u <url> main`, then `git pull` | pulls from the address | 128, `The function requires a "remote OR url" parameter …` |

`planFetch` decides what is asked for.
