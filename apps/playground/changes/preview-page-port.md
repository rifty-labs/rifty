- The preview panel shows a program's page, not its API: a port that answers `/` with HTML (2xx or 3xx) displaces
  one that does not, whenever each opened; the port picked by hand stays. Before, the newest port took the
  panel, so an API started after Vite did. An answer without `Content-Type: text/html` counts as no page.
- The preview's frame is no longer loaded again when another port opens or closes.
