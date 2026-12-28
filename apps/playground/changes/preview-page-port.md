- The preview panel shows a program's page, not its API: a port that answers `/` with HTML (2xx or 3xx) displaces
  one that does not, whenever each opened; the port picked by hand stays. Before, the newest port took the
  panel, so an API started after Vite did. An answer without `Content-Type: text/html` counts as no page.
  To know, the panel sends `GET /` to every open port until it answers: an API logs a line for it.
- The preview's frame is no longer loaded again when another port opens or closes.
