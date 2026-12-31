### Fixed

- Local `npx <bin>` in a monorepo whose packages a setting chooses (`workspace`, `workspaces`, `include-workspace-root` from `.npmrc` or `npm_config_*`) is answered by npm's own exec of the image, as `npx -w` is: the program runs in each chosen member, as many times, and `workspaces=false` in a member exits 1 with npm's error, as npm 11.21.3. It used to run once where it was called. Without the image it throws `NotImplementedError('npm.exec.workspace')` (and the like) instead.
- A directory `workspaces` names that has no `package.json` is no member, as in npm: local `npx` below it stays in its own directory, without the root's `npm_package_*`; `npm run` and `npm install` there no longer take it for a member.
