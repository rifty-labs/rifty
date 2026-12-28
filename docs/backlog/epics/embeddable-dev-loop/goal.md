---
kind: epic
status: ready
title: Embeddable dev-loop — rifty inside your app, your UI
created: 2026-07-10
value: A SaaS team embeds a full rifty dev-loop (editor + terminal + npm install + live preview) into its existing React app under its own layout/branding — from published packages, no playground fork.
user_story: As a SaaS developer, I want to mount a runnable Node sandbox (edit → npm install → vite dev → live preview) inside my existing React app with my own UI, but today that wiring is locked inside the Solid playground app — my only option is forking it.
tier: works
---

## Outcome

The primary distribution scenario: rifty consumed by embedding into an EXISTING product, not by visiting rifty.dev. Ladder strategy (user call 2026-07-10): deep project-session package (`@riftydev/workbench`) first, then ready components (`@riftydev/react`); the ready-solution tiers (iframe embed, `<RiftyIDE/>`, vue) come later and are NOT this epic. Mission anchor: every embed = real Node software (vite dev server, express, real npm install) running in a browser tab of someone else's product, self-hosted, no rifty.dev runtime dependency.

## User scenario

A SaaS developer with an existing Vite + React app:

1. `npm i @riftydev/sdk @riftydev/workbench @riftydev/react`.
2. Follows the embedding host doc (`embedding.md` in `docs/public/`, deliverable of `distribution/embed-host-vite-example`): COOP/COEP headers, host-resolved Worker/SW/WASM URLs in `deployment`, required self-hosted `packageAcquisition.registryUrl`, optional Eddy fields, and explicit storage policy (no default external endpoint — D-004).
3. Mounts own layout: `<RiftyProvider options={…} project={projects.vite(…)}>` wrapping `<RiftyEditor/>`, `<RiftyTerminal/>`, `<RiftyPreview/>` placed inside the SaaS's own components, branded via CSS custom properties.
4. End user opens the SaaS page: terminal runs real `npm install` (output scrolls), vite dev server boots, preview goes LIVE; user edits a file in the editor → preview updates via HMR.
5. Everything runs on the SaaS origin. Non-COI page / unsupported browser → the host's own fallback UI via `CapabilitiesGate`, never a broken mount.

Done when the in-repo reference host (a plain Vite React app standing in for the SaaS, importing only published-surface packages) passes exactly this flow as a CI e2e — against the BUILT app, not just dev.

## Invariants

<!-- main f8b838ebc, git 2.43.0:
     git ls-tree -r --name-only f8b838ebc -- packages/{workbench,react}/package.json apps/embed-example/package.json docs/public/embedding.md
     → packages/workbench/package.json only (I1, I6).
     git grep -lE 'RiftyProvider|RiftyFileTree|RiftyEditor|RiftyPreview|CapabilitiesGate' f8b838ebc -- packages apps
     → no matches (I2–I5). The existing packed Workbench fixture calls handles directly. -->

1. I1. Following the embedding guide, an existing Vite + React app builds from installed public packages and self-hosted assets with explicit deployment, registry and storage, without Playground or a rifty.dev runtime dependency.
2. I2. One provider owns one Workbench and active project. The host places and brands the four components independently without wiring handles or leaking styles into the page. Closing the terminal and project leaves no project route or worker.
3. I3. Real registry-backed npm install output scrolls in the embedded xterm. The guest Vite page renders through the host service worker.
4. I4. The file tree browses, opens, creates, renames and deletes project files. A dirty Monaco edit saved conditionally survives reopening with durable storage and updates the live preview via Vite HMR without reloading it.
5. I5. On a non-isolated page or unsupported browser, CapabilitiesGate shows the host fallback without mounting the sandbox components.
6. I6. Chromium CI exercises the journey on the built reference host installed from first-party tarballs outside workspace resolution.

## Challenge

challenge: 2026-12-27 — clear

Workbench already supplies project handles, but each React host still has to wire the editor, terminal, files and preview together. An iframe or Playground fork loses independent placement in the host’s layout. Thin React components over the public Workbench root directly meet the confirmed need. A built Vite host installed from packed packages tests the actual consumer path. No unresolved material user choice found.

## Decisions

- Tier works — prove the scenario and both ready children’s explicit obligations, including fallback, conditional durable save and owner teardown. Other reachable faults may fail loudly.
- User confirmed React components for editor, terminal, files and preview in their own app. Headless atoms follow DD-4 over ADR-0263 and ADR-0273.
- rejected route: hand-wire Workbench in each React app — violates I2.
- rejected route: iframe or Playground fork — violates Outcome and I2.
