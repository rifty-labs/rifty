---
name: rifty-release
description: Publish a GitHub Release and summarize new capabilities and fixes.
disable-model-invocation: true
---

Make a release through GitHub Releases. Invoking this skill authorizes publication.

1. Read `docs/public/publishing.md` and `.github/workflows/release.yml`.
   Run `pnpm changes:fold`; when it folds anything, land that diff on the
   default branch as a PR first. Select an up-to-date default-branch SHA with
   no changelog fragment left, green CI and an unused stable `vX.Y.Z` tag: the
   user's version, otherwise the next SemVer justified by changes.
2. Read the diff and CHANGELOGs from the previous release to that SHA. Write
   concise bullet lists grouped under "New" and "Fixed", each bullet describing
   one user-visible capability or fix. Omit empty groups; use the user's language.
3. Create and push the tag at the selected SHA. Verify it as
   `docs/public/publishing.md` §After the tag says: `release.yml` green for that
   exact tag and SHA, every name it publishes on the registry, a clean install. On
   failure, report the failed step and error link, and stop.
4. Publish the GitHub Release with
   `gh release create <tag> --verify-tag --title <tag> --notes-file <file>` and
   check that it is there.

After success, return the release version/link and those bullet lists. Keep it brief.
