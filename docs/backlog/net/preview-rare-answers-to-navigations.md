---
area: net
status: draft
title: Rare headers of an answer to a navigation are read in the preview otherwise than on localhost
created: 2026-12-27
why: "two header combinations no ordinary program is known to send are shown or saved otherwise than Chromium does from the network"
sources: ["review of the preview's untyped answers, 2026-12-27: Chromium 148 against a real Node server"]
code: [packages/net/src/cross-realm/preview-html.ts]
---

## Context

| Answer | Localhost | Preview |
|---|---|---|
| `content-type: unknown/unknown` or `application/unknown`, with `x-content-type-options: nosniff` | saved | shown as text |
| `content-disposition: file.name; …` or `a+b; …`, HTML | saved as sent | saved with the preview's script in it |
