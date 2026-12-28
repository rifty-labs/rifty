# ADR 0679: Headless React views over one Workbench project

Status: Accepted
Date: 2026-12

## Context

An existing React product supplies layout, branding and deployment. A styled IDE
would own those choices. Per-view runtimes would compete for the origin claim.

## Decision

DD-4. React 18+ peer. Headless client components, host children and fallback,
className, inline style and CSS custom properties. No global stylesheet.

CapabilitiesGate checks the Workbench COI mode. RiftyProvider opens one
Workbench and project, sharing the session and run before readiness. Only
run.ready supplies the iframe URL. Workbench owns installation, proof,
admission and cascading close (ADR-0263, ADR-0273).

React cleanup cannot await close. Each mount waits for prior unmounts in the
same binding, including opens still settling. No queue of live callers:
Workbench alone arbitrates the page and origin. Keep options and project
identities stable across renders. Changing either replaces the session.

## Consequences

Hosts supply an error boundary and styling. Views can attach to the live run
without reopening it. The reference Vite app copies ADR-0390 assets and tests
the packed public API without Playground.
