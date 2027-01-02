# H60: a Playground project that fails to reopen — evidence

Chromium 148 (Playwright 1.60), Playground with COI, starter `project-files`, dev server of the
checkout itself (`RIFTY_PLAYGROUND_PORT` of its own). 2027-01-02. Main `ed02364895` unless a row
names the H60 fix (branch `t3/fix-h60-panel-git-error-keeps-project`, `4ea4e02f34`).

## Repro (terminal of the project)

| Setup | Then | Observed |
|---|---|---|
| `echo '[broken' >> .git/config` | stay | banner `Source control refresh failed · Retry scm`; Git tab → `Could not open Git: Not implemented: git.config (bad config line 8 in file .git/config)`; repair in terminal → panel back |
| same | reload (main) | launcher `Choose project`, toast 4.2 s `Project reopen failed: Playground project session-tools construction and cleanup failed`; scratch listed `ACTIVE` |
| same | `Open` | toast `Project switch failed: …(same)`, launcher again |
| same | `Save as project` → name → `Save project` | nothing for 60 s: no toast, dialog stays |
| same | footer `Export archive` | disabled (code: `playground-app.tsx` `archiveBlock`; the scratch row has no row menu, `ProjectsTab.tsx`) |
| same | `Escape` | launcher stays, no close button |
| same | New from starter, same starter | `Starter open failed: …(same)` |
| same | New from starter, `node-worker` | opens, no Discard dialog; Projects lists only `Node worker map scratch`; its terminal sees only its own `/home/project` |
| `rm .git/refs/heads/main` (unborn HEAD) + `echo '[broken' >> .git/config`, Cmd-S | reload, **H60 fix** | toast `Project reopen failed: Playground project session-tools construction and cleanup failed`, launcher |

## Owner-side causes (temporary `console.error` in the `catch` of `workbench-owner-runtime.ts` at `createOwnerPlaygroundSessionTools`, main)

```
NotImplementedError: Not implemented: git.config (bad config line 8 in file .git/config)
    at configItems … configEntries … configValues … repoFiles … configText … getSetting
    … tracksFileMode … statusMatrix … Object.status
-----
AggregateError: Workbench project runtime close failed: preview-fence: ClosedHandleError: Workbench project output is closed
    at … Promise.allSettled (index 0) … createProject … performPlaygroundOpen … duringOpen
```

The page receives only `Playground project session-tools construction and cleanup failed`:
`serializeWorkbenchOwnerError` keeps `name` and `message`, not `AggregateError.errors`.

Probe specs and logs (outside the repo): the H60 evidence folder of the fix manager,
`h60-probe*.spec.ts`, `probe*-log.json`.
