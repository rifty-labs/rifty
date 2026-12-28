- **Fixed:** a page of the preview that sends a blank frame to an address of its own (`frame.contentWindow.location.replace('/a')`)
  at the moment it adds another one with a `src` gets its own page in both: the first one showed the host's page.
