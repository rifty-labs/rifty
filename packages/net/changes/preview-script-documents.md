- **Fixed:** HTML that a page of the preview asks for with `fetch` or `XMLHttpRequest` is what its server sent: no `<script>` of
  rifty's in it, with its `content-length` and `etag`, and in parts as they come. Only pages and frames have the script.
  The host page's own `httpGet` of a preview's port gets HTML so too, in `br` and `zstd` as well (it was a 502).
- **Fixed:** a document the page makes itself (`srcdoc`, `about:blank`, `document.write`, a `blob:`, a window it opens) has a
  `WebSocket` that reaches the project.
- **Fixed:** a `WebSocket` a preview page makes while a debugger pauses it (Playwright does at each window the page opens)
  opens; it got `error`. Closed before its page could tell the server of it, it never reaches the server.
