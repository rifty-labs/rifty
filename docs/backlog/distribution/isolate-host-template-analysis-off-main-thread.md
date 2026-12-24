---
area: distribution
status: draft
title: A template's loader analysis stalls the consumer's event loop for seconds at its first registration
created: 2026-12-24
why: Since PR #993 the first `registerTemplate` of the four-library template holds the service's main thread ~4 s instead of ~0.55 s (once per artifact per process); the user accepted it as declared with moving it off the main thread as the next step (manager's reading, 2026-12-24).
sources: [docs/adr/distribution/0572-run-a-sandbox-over-an-immutable-template-layer-kept-out-of-the-sandbox-s-state.md, packages/isolate-host/README.md, docs/backlog/distribution/reference/isolate-host-exec-phase-breakdown/README.md]
code: [packages/isolate-host/src/template.ts, packages/isolate-host/src/codec.ts, packages/runtime-js/src/module-loader/module-analysis.ts, packages/isolate-host/scripts/measure-edges.mjs]
---

## Context

- PR #993 (ADR-0572 Corrections 2026-12-21, the manager's decision): `packEntries`
  (`template.ts`) runs runtime-js `analyzeModule` on each template `.js` / `.cjs` (4 543 files,
  38 MB for the four libraries) inside the synchronous decode of `registerTemplate` / the first
  `createSandbox({ template: bytes })`, on the consumer's event loop, once per artifact per process.
- Measured (linux-x64 WSL2, i5-13600KF, Node 24.16.0, `pair.mjs` template-build line, median of 8
  processes, load1 ~2): `registerTemplate` 553 → 4 163 ms (2026-12-24, after main's ADR-0641, `edge-pair.mjs`, 30
  processes: 628 → 3 538 ms on the merged tree); the analysis alone 3.0–3.9 s (2.3–2.9 s on 2026-12-24)
  (`pack-cost.mjs`, n 3, load ~3); the longest event-loop gap 4.6–5.4 s at load ~6
  (`scripts/measure-edges.mjs`, row «`registerTemplate`, the four libraries»).
- Declared: README §Sandbox template, Intake («about 5 s»), watched nightly by `measure-edges`.
- The manager's question (2026-12-24, verbatim): «Пауза при регистрации шаблона (#993). Первая
  регистрация занимает около 4–5 с вместо 0,55 с, основной поток сервиса это время стоит. Один раз
  на шаблон на процесс. — Принять и вынести из основного потока следующим шагом (рекомендую). — Не
  сливать #993, пока не вынесено. «Ок» — принять.» The user (2026-12-24, verbatim, one answer to
  four questions): «ок по всем четырём вопросам. Только учти есть еще тред isotape - это собственная
  более быстрая прослойка между нодой и v8. Так что оптимизируй только то, что касается внутренностей
  rifty, там где замедляет isolates-vm не трогай пока». The manager's reading: accepted as declared;
  moving the analysis off the consumer's main thread is the next step, rifty-internal (no
  isolated-vm cost involved: the analysis is rifty's code in the consumer's own process).

## Question

How does the analysis leave the consumer's main thread while `registerTemplate` keeps its contract
(one decode per artifact per process, concurrent calls included; the identity and refusals as
today)? Unmeasured costs to weigh: a `worker_threads` worker in the consumer (its start, the files'
bytes to it and the records back — copied or transferred), vs slicing the analysis across loop turns
(no thread; total CPU unchanged), vs computing it in the pool's worker process (records then built
per worker, not per consumer). The README line and the `measure-edges` row change with it.

Owner: isolate-host template intake. Trigger: built right after PR #993 (the manager's plan).

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)
