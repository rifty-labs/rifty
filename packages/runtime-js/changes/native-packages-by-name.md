- Without cross-origin isolation `spawnSync('<name> …', { shell: true })` and `execSync` of a command that is not there
  end as in Node (127, `/bin/sh: 1: <name>: not found`); they threw `Not implemented: child_process.spawnSync`.
