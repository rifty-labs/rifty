---
area: net
status: draft
title: A preview page that tells its charset in the body is garbled in a tab of its own
created: 2026-12-27
why: "the preview's script (23 KB) stands before a `<meta charset>` in `<body>`, and Chromium looks for one there in the first 1024 bytes only"
user_story: As a developer opening my server's page in a tab of the preview, I want its text as on localhost, but today Cyrillic or accents are garbled if only a `<meta charset>` in `<body>` tells the charset
sources: ["review of the preview's untyped answers, 2026-12-27: Chromium 148 and 108 against a real Node server"]
code: [packages/net/src/cross-realm/preview-html.ts, packages/net/src/cross-realm/preview-html-inject.ts]
---

## Context

```js
res.end('<body><meta charset="utf-8"><h1>Привет</h1>');
```

With `content-type: text/html` or none; one without a type was right until the preview's script went into it too.
Localhost: UTF-8. The preview: windows-1252 in a tab, the parent's charset in a frame, so right in a frame of a UTF-8
page. A charset in the header, a byte order mark, or a `<meta>` in `<head>` is right, but for one behind a
`<template>` there.

## Question

Where can the script stand, or how small can it be before the document, so that Chromium still finds the charset?

Measured and rejected:

- The script behind the first `<meta … charset …>` a regular expression finds: it landed inside a `<textarea>`, a
  `srcdoc`, an attribute, a `<title>`, so the page showed the script's code and had no bridge. One that steps over quotes,
  comments and raw text agreed with Node on 111 of 119 documents; not with a `<script>`, `<template>` or
  `<noscript>` before the `<meta>`.
- A bare copy of the `<meta>` before the script: Chromium shows an answer without a type that starts with `<meta` as text.
  Behind a `<head>` of its own it stays HTML in the charset told; which `<meta>` to copy is open, not tried further.
- A byte order mark before it: shown as text as well.
