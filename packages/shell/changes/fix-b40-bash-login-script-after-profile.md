### Fixed

- `bash -l <file>` (`--login`, `#!/bin/bash -l`) opens its file after the login profiles, as bash: in the directory a profile `cd`s to, by the `PATH` it sets, with the content it writes. Before, it ran the file of the starting directory.
