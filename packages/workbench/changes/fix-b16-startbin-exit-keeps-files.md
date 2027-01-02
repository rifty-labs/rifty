### Fixed

- No-COI toolchain Worker, memory storage: when a resident bin ends by itself, the `toolchain-terminal` frame carries the recovery image that a retiring `runBin` hands over. An image that cannot be read or cloned is reported on `stderr`, and the frame is still sent without it. On OPFS the frame is unchanged.
