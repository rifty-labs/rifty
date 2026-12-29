import type { ParityCase } from '../../src/types.ts';

// SQLite's `now` is the machine's under a program's fake clock.
export default {
  kind: 'sqlite',
  patchesSharedRealm: true,
  code: `
    const { DatabaseSync } = require('node:sqlite');
    const { now } = Date;
    Date.now = () => 0;
    const db = new DatabaseSync(':memory:');
    const said = db.prepare("select strftime('%s', 'now') > '1700000000' as now, CURRENT_TIMESTAMP > '2023' as stamp").get();
    Date.now = now;
    console.log(said.now, said.stamp);
  `,
} satisfies ParityCase;
