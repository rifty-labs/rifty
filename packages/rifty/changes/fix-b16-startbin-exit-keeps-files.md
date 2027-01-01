### Fixed

- No-COI, memory storage (`ephemeral`, or the `preferred` fallback): a server of `toolchain.startBin` that ends by itself (`process.exit()`, an uncaught error, `server.close()`) no longer takes the files it wrote with its Worker. `restart()` and `stopResident()` start the next Worker over them: new, overwritten and removed files, directories, links, and what its `exit` and `beforeExit` listeners or a pending `fs.writeFile` callback wrote last. If the files cannot be handed over, `stderr` says `[rifty] the files it wrote are not kept`. OPFS storage is unchanged.
