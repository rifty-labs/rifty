### Fixed

- `npxContext` may answer with the setting that chooses the packages: local `npx` then hands its words to `npxPackages`, as for its options, or throws `NotImplementedError('npm.exec.<setting>')` without it; also before npx says that a package here has no program to run.
