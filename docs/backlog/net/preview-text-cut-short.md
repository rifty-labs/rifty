---
area: net
status: draft
title: The preview can show a `text/plain` answer that broke before 1024 bytes
created: 2026-12-28
why: Chromium shows nothing of such an answer from the network, and by chance its bytes when a service worker gives it
user_story: As a developer whose server breaks in the middle of a short text answer, I want the preview to show a failed page as localhost does, but at times it shows the text as if it were whole
sources: ["issue #1923: Chromium 148.0.7778.96 against a real Node server, 2026-12-28"]
code: [packages/net/src/cross-realm/preview-html.ts]
---

## Context

Chromium waits for 1024 bytes, or the end, of a `text/plain` body too, in case it is binary. `Report`, then a break:

| | network | service worker, error 200 ms later |
| --- | --- | --- |
| `text/plain` | nothing | shown 2 of 120 |
| `text/plain; charset=utf-8` | nothing | shown 14 of 120 |
| `application/json` | shown | shown |

An answer without a type is held for that long (`TOLD_AT`); one with a type goes past `withPageScript`'s look at the body.

## Next

Hold a navigation's `text/plain` in the same way; first measure which spellings of the type Chromium looks into.
