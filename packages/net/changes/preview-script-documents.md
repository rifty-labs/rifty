- **Fixed:** HTML that a page of the preview asks for with `fetch` or `XMLHttpRequest` is what its server sent: no `<script>` of
  rifty's in it, with its `content-length` and `etag`, and in parts as they come. Only pages and frames have the script.
- **Fixed:** a document the page makes itself (`srcdoc`, `about:blank`, `document.write`, a `blob:`, a window it opens) has a
  `WebSocket` that reaches the project.
