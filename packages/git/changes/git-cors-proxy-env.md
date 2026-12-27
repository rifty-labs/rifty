### Fixed

- Read the repository’s `http.corsProxy` before realm defaults when `corsProxy` is omitted. Clone reads it too, and saves the `corsProxy` it was given without its login, not the realm’s.
- Refuse logins in both URLs before the first request. The proxy and repository share one `Authorization` header. A login from `onAuth` is refused when the proxy has one.
- A proxy address whose login cannot be read is refused without showing it. `%` and `\` in the login are escaped.
