---
area: shell
status: draft
title: "`nodemon --exec ts-node` reports a clean exit and no server starts"
created: 2026-12-26
why: "A TypeScript Express project developed through nodemon gets a watcher and no server, though the same ts-node command serves on its own."
sources: [docs/public/compat/process.md, nodemon 3.1.14, ts-node 10.9.2]
---

## Context

`package.json` without `type`; dependencies express 5.3.0, ts-node 10.9.2, nodemon 3.1.14,
typescript 5.9.3, @types/express 5.0.6, @types/node 24.19.5. `tsconfig.json`:

```json
{"compilerOptions":{"module":"commonjs","target":"es2022","esModuleInterop":true,"skipLibCheck":true}}
```

`src/index.ts`:

```ts
import express from 'express'
const app = express()
app.get('/', (_req, res) => { res.json({ id: 1 as number }) })
app.listen(3111, () => console.log('ts up'))
```

After `npm install` on Linux (Node 24.16.0), `npx ts-node src/index.ts` and
`npx nodemon --exec ts-node src/index.ts` each print `ts up` and answer `GET /` with 200 `{"id":1}`.

Workbench terminal (Chromium COI, `d6eca04747`):

- `npx ts-node src/index.ts` answers the same; once stopped, its port is free. The nodemon command
  run next prints ``starting `ts-node src/index.ts` ``, then
  `clean exit - waiting for changes before restart`.
- In a fresh session the nodemon command alone prints the same.

Both times, a minute later there is no `ts up`, `pgrep -af "nodemon|ts-node|index.ts"` in a second
terminal lists only nodemon, `http.get` there gives `ECONNREFUSED` and the preview 503. Cause not
established.
