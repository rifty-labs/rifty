- **Changed:** a preview page's WebSocket tells the server `Host` and `Origin` of a page on
  `http://localhost:<port>`, whatever site shows it. webpack-dev-server updates its page on a deployed
  site without `allowedHosts`; a server that named the site in an allow-list has to accept localhost
  (ADR-0702).
- **Fixed:** a preview page's WebSocket to another port reaches that port's server, and `error` with 1006
  if there is none. It reached the page's own server.
- **Fixed:** `wss://localhost:<port>` from a preview page on an `http:` site is refused, as by Node's
  server without TLS.
- **Fixed:** a WebSocket of a `srcdoc` or `blob:` frame reaches the project from any site. One of a page
  without an origin (`sandbox` without `allow-same-origin`) gets `error` and 1006 and a line in the
  console: it waited for ever.
