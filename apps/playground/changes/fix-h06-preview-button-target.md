- The editor's Preview button opens the port the preview panel shows, the one picked by hand too. Before, it opened
  the first port of the list: with an API that starts the page's server, the API.
- The preview panel asks each port's `/` with a document's `Accept`, as its frame does: a root that answers HTML only
  to it counts as a page and keeps the panel when a JSON API opens later. Before, it was asked with `*/*`.
