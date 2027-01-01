### Fixed

- Toolchain host: a `toolchain-terminal` frame that carries `activationState` (a no-COI resident bin that ended by itself in memory storage) becomes the recovery image the next Worker is restored from, checked as a command's result is. One that fails the check is told on `stderr` and leaves the page's image as it was. `residentUnvouched()` of the internal controller says whether a resident was started in memory storage and its files were not taken.
