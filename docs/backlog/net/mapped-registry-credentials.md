---
area: net
status: draft
title: "Mapped public registry cannot carry private installs or authenticated publishing"
created: 2026-12-16
why: forwarding guest credentials to a host registry route would expose them to its operator
sources: [tests/browser-unit/npm-registry.spec.ts, tests/no-coi/npm-registry.spec.ts, docs/public/compat/http.md]
code: [packages/net/src/http/registry-route.ts]
---

## Context

Set `registryOrigin` with `registryUrl`. Send an HTTPS request to that origin
with `auth`, URL userinfo or a final Authorization, Proxy-Authorization, Cookie
or npm-otp header. Chromium Workbench and no-COI refuse before dispatch
(`http.registry.credentials`). The local Node 24.16.0 oracle receives the
request. No private registry or publishing attempt against an external host.

The route admits GET, HEAD and audit POST under `/-/npm/v1/security/` only.
Other requests fail before upload with `http.registry.credentials` naming method
and path. A legacy login PUT carries account data in its body without an
Authorization header. Both browser hosts refuse npm 11.21.3 legacy login,
web login POST and publish PUT. Audit POST reaches the local registry.

## Question

What host authority, if any, could permit an authenticated private install
or publish without giving a public proxy the guest's credentials?
