### Fixed

- A commit from the source control panel takes `GIT_AUTHOR_DATE` with a zone, in ISO 8601 or RFC 2822; before, such a date silently became the current time.
- The author and the date of a commit from the source control panel are read at the commit, not when the project opens: a changed `user.name` counts at once.
