import { runPrograms } from './run-programs.ts';

// `process.domain` before the module loads and after: a plain `null`, then its accessor.
export default runPrograms({
  'process-domain.js': `
const shape = () => {
  const { get, set, ...rest } = Object.getOwnPropertyDescriptor(process, 'domain');
  return JSON.stringify([rest, typeof get, typeof set, Object.keys(process).includes('domain')]);
};
console.log(shape(), process.domain);
const domain = require('node:domain');
console.log(shape(), process.domain, domain.active);
const d = domain.create();
d.run(() => console.log(process.domain === d, domain.active === d));
process.domain = d;
console.log(process.domain === d, domain.active);
`,
});
