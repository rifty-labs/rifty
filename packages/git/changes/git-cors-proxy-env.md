### Fixed

- Read the repository’s `http.corsProxy` before realm defaults when `corsProxy` is omitted. Clone saves the proxy URL without its login.
- Refuse logins in both URLs before the first request. The proxy and repository share one `Authorization` header.
