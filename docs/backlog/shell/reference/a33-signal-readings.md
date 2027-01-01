# A33 readings: a signal to a `sh` line over a shell command (2027-01-01)

Main `2d2a9d4be3`, in-process host: `child_process.spawn('sh'|'bash', ['-c', LINE])` in rifty; live dash 0.5.12
(`/bin/sh`), bash 5.3.9, git 2.53.0, Node 24.16.0, GNU xargs 4.10, coreutils `timeout` uutils 0.10 (the GNU 9.7
reading is below). The live child runs in a group of its own; the signal goes to that one pid (`pid`) or its
group (`group`), when a program prints `UP`. `term`: the terminal model (`Shell` + Workbench
`ForegroundPrograms`).

Lines: `plain` `sh -c 'CMD; echo st=$?'`, `trap` `sh -c "trap 'echo t' INT; CMD; echo st=$?"`, `bash>sh`
`bash -c "sh -c 'CMD'; echo st=$?"`. CMD: `git commit -q -m next` with `.git/hooks/pre-commit`
`#!/bin/bash\nexec node h.cjs` (`h0`: exits 0 of INT/TERM, `hdef`: no listener, both print `UP` and exit 9
after a while); `printf '1\n2\n' | xargs -n1 node h0.cjs`; `env X=1 node h.cjs`; `timeout 20 node h.cjs`; `sleep 2`.
Row: `runs` = programs started (`term` counts each twice: the probe printed its output twice), `log` = the last commit's subject.

Probe: `a33-axis.test.ts` (copied into `tests/integration/`), the manager's evidence
`/home/user/rifty-manager/evidence/A33/`.

```
git h0 plain SIGINT pid live: 3/3 st=- exit=SIGINT runs=1 log:first
git h0 plain SIGINT pid rifty: 3/3 st=0 exit=0 runs=1 log:next
git h0 trap SIGINT pid live: 3/3 st=1 exit=0 runs=1 trap-ran log:first
git h0 trap SIGINT pid rifty: 3/3 st=0 exit=0 runs=1 log:next
git h0 bash>sh SIGINT pid live: 3/3 st=1 exit=0 runs=1 log:first
git h0 bash>sh SIGINT pid rifty: 3/3 st=- exit=SIGINT runs=1 log:first
git hdef plain SIGINT pid live: 3/3 st=- exit=SIGINT runs=1 log:first
git hdef plain SIGINT pid rifty: 3/3 st=1 exit=0 runs=1 log:first
git hdef trap SIGINT pid live: 3/3 st=1 exit=0 runs=1 trap-ran log:first
git hdef trap SIGINT pid rifty: 3/3 st=1 exit=0 runs=1 log:first
xargs h0 plain SIGINT pid live: 3/3 st=- exit=SIGINT runs=2
xargs h0 plain SIGINT pid rifty: 3/3 st=- exit=SIGINT runs=1
xargs h0 trap SIGINT pid live: 3/3 st=123 exit=0 runs=2 trap-ran
xargs h0 trap SIGINT pid rifty: 3/3 st=123 exit=0 runs=2 trap-ran
xargs h0 bash>sh SIGINT pid live: 3/3 st=123 exit=0 runs=2
xargs h0 bash>sh SIGINT pid rifty: 3/3 st=- exit=SIGINT runs=2
env h0 bash>sh SIGINT pid live: 3/3 st=9 exit=0 runs=1
env h0 bash>sh SIGINT pid rifty: 3/3 st=- exit=SIGINT runs=1
env hdef bash>sh SIGINT pid live: 3/3 st=9 exit=0 runs=1
env hdef bash>sh SIGINT pid rifty: 3/3 st=- exit=SIGINT runs=1
timeout h0 trap SIGINT group live: 3/3 st=9 exit=0 runs=1 trap-ran
timeout h0 trap SIGINT group rifty: 3/3 st=0 exit=0 runs=1 trap-ran
timeout h0 trap SIGINT term rifty: 3/3 st=0 exit=0 runs=2 trap-ran
timeout hdef trap SIGINT group live: 3/3 st=9 exit=0 runs=1 trap-ran
timeout hdef trap SIGINT group rifty: 3/3 st=130 exit=0 runs=1 trap-ran
timeout hdef trap SIGINT term rifty: 3/3 st=130 exit=0 runs=2 trap-ran
sleep none trap SIGINT pid live: 3/3 st=0 exit=0 runs=0 trap-ran
sleep none trap SIGINT pid rifty: 3/3 st=130 exit=0 runs=0 trap-ran
sleep none bash>sh SIGINT pid live: 3/3 st=0 exit=0 runs=0
sleep none bash>sh SIGINT pid rifty: 3/3 st=- exit=SIGINT runs=0
```

GNU coreutils 9.7 (`/usr/bin/gnutimeout` as `timeout`), the same harness run by hand (the script was not kept), SIGINT to the group:

```
trap 'echo t' INT; timeout --foreground 20 node h0.cjs; echo st=$?   →  UP, heard SIGINT, t, st=0
trap 'echo t' INT; timeout 20 node h0.cjs; echo st=$?                →  UP, t, st=9
```

`git merge side` (GIT_MERGE_AUTOEDIT=no, a merge commit), `.git/hooks/pre-merge-commit` `#!/bin/bash` + `exec node h0.cjs`, SIGINT
to the group at `UP` (`a33-matrix.test.ts`; `HOOK-NOT-RUN`: no `UP`, no key sent; `log:other` = no merge commit):

```
pre-merge-commit bash-exec h0 trap live: 3/3 st=130 sh-exit=0 log:other
pre-merge-commit bash-exec h0 trap rifty: 3/3 st=0 sh-exit=0 log:Merge branch 'side' HOOK-NOT-RUN
pre-merge-commit bash-exec h0 direct live: 3/3 exit=SIGINT sh-exit=SIGINT log:other
pre-merge-commit bash-exec h0 direct rifty: 3/3 exit=0 sh-exit=0 log:Merge branch 'side' HOOK-NOT-RUN
pre-merge-commit bash-exec h0 term rifty: 3/3 st=0 sh-exit=0 log:Merge branch 'side' HOOK-NOT-RUN
```

## A bash under a line (2027-01-01)

SIGINT to the group at `UP`, main 77e867be0e, `term`. `EXIT`: `trap 'echo bye >&2; rm -f lk' EXIT; touch lk; node h.cjs`;
`goes on`: `node h.cjs; echo rest:$? >&2`. `file`: `bash ./x; echo st=$?`, `hook`: a `pre-commit` of `git commit -q -m next; echo st=$?`.

```
bash file EXIT h0       live: UP bye st=0    lk removed   rifty: UP, 130   lk stays
bash file EXIT hdef     live: UP bye, SIGINT lk removed   rifty: UP, 130   lk stays
bash file goes on h0    live: UP rest:0 st=0              rifty: UP, 130
bash file goes on hdef  live: UP, SIGINT                  rifty: UP, 130
bash hook EXIT h0       live: UP bye, SIGINT lk removed   rifty: UP, 130   lk stays
bash hook EXIT hdef     live: UP bye, SIGINT lk removed   rifty: UP, 130   lk stays
bash hook goes on h0    live: UP rest:0, SIGINT           rifty: UP, 130
bash hook goes on hdef  live: UP, SIGINT                  rifty: UP, 130
```

The same eight with `sh` (dash 0.5.12): `UP`, SIGINT, no trap, `lk` stays, in both.
