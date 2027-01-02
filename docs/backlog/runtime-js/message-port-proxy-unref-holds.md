---
area: runtime-js
status: draft
title: "`unref()` and `hasRef()` of a `MessagePort` through a `Proxy` answer without effect, and the port keeps the program alive"
created: 2027-01-02
why: "a wrapper that falls back to the real port when the call throws, as it does in Node, gets no throw here: the port stays ref'd and the program does not end"
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/message-port-ref.ts, packages/runtime-js/src/internal/turn-events.ts]
---

## Context

No-COI SDK sandbox, `project.run('node …')`, Chromium 148, `main` 3bf532dad0, 3 runs, the same each time, 2027-01-02; Node v24.16.0,
one run:

```js
const { port1, port2 } = new MessageChannel();
port1.on('message', () => {});
try { console.log('proxy.unref() ->', new Proxy(port1, {}).unref()); } catch (e) { console.log('proxy.unref() throws', e.constructor.name); port1.unref(); }
console.log('end of main');
```

| | Node | main |
|---|---|---|
| this program | `proxy.unref() throws TypeError`, `end of main`, exit 0 | `proxy.unref() -> undefined`, `end of main`; not ended at 5 s, `stop()`: `cancelled`, 130 |
| after `port1.ref()`: `proxy.unref()`, `proxy.hasRef()`, `port1.hasRef()` | `TypeError: Illegal invocation` twice, `true` | `undefined`, `false`, `true` |

Probe: [probe.spec.ts](reference/message-port-proxy-unref-holds/probe.spec.ts) (a `tests/no-coi/` spec).

## Question

Should the call through a `Proxy` throw as Node's, or reach the port.
