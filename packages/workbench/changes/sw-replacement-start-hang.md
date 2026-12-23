- Fixed: the first open after a deploy of the host page could hang and fail about a minute later,
  because Chromium lost the owner Worker's script request while the new service worker took the page
  over. The first open on a page with a service worker now checks for a newer one and lets it take
  over first (at most 5 s; offline it goes on at once). Costs one extra request for the service worker
  script per page load (ADR-0642). Not covered: a new service worker that requests still running through
  the old one hold back for more than 5 s, the no-COI SDK, and a deploy that another tab brings in
  while this one is starting.
