### Changed

- `git commit`, `status`, `checkout`, `restore` and `reset` take `app/[slug]/page.tsx` as the file of that name. Where the pattern fits another file too, these and `git add` and `git rm` refuse it before they write.
