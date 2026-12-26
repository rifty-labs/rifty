---
area: shell
status: draft
title: "The terminal lacks `curl` to check a running guest server"
created: 2026-12-26
why: "A project's HTTP smoke check stops before it can request the local endpoint."
sources: [docs/public/compat/shell.md, curl 8.18.0]
code: [packages/shell/src/command-names.ts, packages/shell/src/command-miss.ts]
---

## Context

Workbench terminal (Chromium COI, `d6eca04747`). Run `node server.js &` with this
CommonJS file and wait for `listening`:

```js
require('http').createServer((q, r) => {
  r.setHeader('content-type', 'application/json')
  r.end(JSON.stringify({ ok: true, url: q.url }))
}).listen(3000, () => console.log('listening'))
```

`curl -s http://localhost:3000/api` gives `curl: command not found` (127).
In the same terminal, `node -e "fetch('http://localhost:3000/api').then(r=>r.text()).then(console.log)"`
prints `{"ok":true,"url":"/api"}` (0), as does curl 8.18.0 against Node 24.16.0 on Linux.
