import { syncChildCase } from '../../src/sync-child-case.ts';

/** `'constants'`, which `graceful-fs` and Prisma's `tmp` read as they load, and the names in `'natives'`: yarn 1 lists them. */
export default syncChildCase(
  `
const all = process.binding('constants');
console.log(Object.keys(all), Object.getPrototypeOf(all), all === process.binding('constants'));
for (const id of ['fs', 'crypto', 'zlib']) console.log(id, all[id] === require('node:' + id).constants);
console.log(all.os.errno.ENOENT, all.os.signals.SIGINT, all.fs.O_RDONLY, JSON.stringify(all.trace), JSON.stringify(all.internal));
for (const name of ['nope', 'inspector_x', '']) {
  try {
    process.binding(name);
  } catch (error) {
    console.log(error.name, error.code, error.message);
  }
}
const natives = process.binding('natives');
console.log(Object.keys(natives).filter((id) => !id.startsWith('internal/')).join());
console.log(natives === process.binding('natives'), Object.getPrototypeOf(natives) === Object.prototype);
console.log(process.binding.name, process.binding.length);
console.log(process.constrainedMemory.name, process.constrainedMemory.length, typeof process.constrainedMemory());
`,
  { expectedPhysicalWorkers: 1 },
);
