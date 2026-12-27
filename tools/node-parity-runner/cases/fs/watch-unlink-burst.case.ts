import type { ParityCase } from '../../src/types.ts';

/** A guest observing shift must never see pending events. Throws resume at the next name. */
export default {
  cwd: '/project',
  patchesSharedRealm: true,
  drainCapMs: 10_000,
  code: `
    const fs = require('fs');
    fs.mkdirSync('dir');
    const files = Array.from({ length: 32 }, (_, i) => 'f' + String(i).padStart(2, '0'));
    for (const name of files) fs.writeFileSync('dir/' + name, '');
    const log = [];
    process.on('uncaughtException', error => log.push('caught ' + error.message));
    const shift = Array.prototype.shift;
    let exposed = 0;
    const watcher = fs.watch('dir', (event, name) => {
      log.push(event + ' ' + name);
      if (name === 'f00' || name === 'f15') throw new Error(name);
      if (name === 'f30') watcher.close();
    });
    watcher.on('close', () => {
      Array.prototype.shift = shift;
      console.log(log.join(), 'exposed', exposed);
    });
    Array.prototype.shift = function () {
      const item = shift.call(this);
      if (Array.isArray(item) && item[0] === 'rename') exposed++;
      return item;
    };
    for (const name of files) fs.unlinkSync('dir/' + name);
  `,
} satisfies ParityCase;
