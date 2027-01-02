---
area: playground
status: draft
title: A failed Playground project open reports "construction and cleanup failed" and never its cause
created: 2027-01-02
why: When session tools fail to build, the cleanup's preview fence writes to a project output that does not exist yet, so a second error joins the first, and the page gets only the AggregateError's headline without either cause
user_story: As a developer whose project fails to reopen, I want the message to say why (the file, the line), but today it says only "Playground project session-tools construction and cleanup failed".
sources: [docs/backlog/playground/reference/h60-failed-reopen-evidence.md, H60 (fix manager 2, 2027-01-02)]
code: [packages/workbench/src/workers/workbench-owner-runtime.ts, packages/workbench/src/workers/workbench-project-runtime.ts, packages/workbench/src/workers/workbench-owner-controller.ts, packages/workbench/src/workbench/errors.ts]
---

## Context

Observed 2027-01-02 on main `ed02364895`, Chromium, Playground with COI, a `.git/config` line
git refuses, reload. Owner-side log (temporary `console.error` in the `catch`): first failure
`NotImplementedError … bad config line 8 in file .git/config`, second `AggregateError: Workbench
project runtime close failed: preview-fence: ClosedHandleError: Workbench project output is
closed`. Page toast: `Project reopen failed: Playground project session-tools construction and
cleanup failed`. Evidence: `reference/h60-failed-reopen-evidence.md`.

Two defects (code):

- Cleanup fails on its own: the `catch` around `createOwnerPlaygroundSessionTools`
  (`workbench-owner-runtime.ts`) calls `runtime.close()`; `previews.close()`
  (`workbench-project-runtime.ts`, phase `preview-fence`) emits through the controller's `emit`,
  which throws `ClosedHandleError('Workbench project output')` while `project === null`
  (`performPlaygroundOpen`, `workbench-owner-controller.ts`). Result:
  `AggregateError('Playground project session-tools construction and cleanup failed')`.
- The cause is dropped on the wire: `serializeWorkbenchOwnerError` (`errors.ts`) keeps `name` and
  `message`, not `AggregateError.errors` nor `cause` (the runtime's phase errors carry theirs in
  `cause`, `workbench-project-runtime.ts`).

On a healthy disk only both together hide the cause: when cleanup succeeds, the `catch` rethrows the
single original failure (for a `.git/config` line, its message names the file and line). On a failing
one the cleanup's own flush can fail too (`assertCleanFlush`), and the second defect alone hides it.

Reach after H60, user path: unborn HEAD + a `.git/config` line git refuses still lands here
through the starter initial commit in the same `try`
(`starter-initial-commit-git-refusal-keeps-project-closed.md`; evidence row on the H60 fix). Any
other session-tools construction failure does too (archive recovery; a failing disk under the
first SCM read — H60's contract row `[fault: quota-perm-fail]`). Dedup:
`session-close-pre-admission-run-rejects` is the session's own close cancellation, not this
cleanup; no item on owner error serialization.
