/** A script that logs caught errors as pino does: their class, own keys and stack head, and `node:vm` values. */
export const ERROR_SERIALIZER_LOCK = 'e2e-error-serializer';

export const ERROR_SERIALIZER_MAIN = `const { err } = require('pino-std-serializers');
const vm = require('node:vm');
const { mkdirSync, writeFileSync } = require('node:fs');
const log = (error) => {
  const { stack, ...rest } = err(error);
  const text = JSON.stringify({ ...rest, head: stack.split('\\n')[0] });
  console.log(text.replaceAll(__dirname, '.'));
};
try { require('./missing'); } catch (error) { log(error); }
mkdirSync('node_modules/closed', { recursive: true });
writeFileSync('node_modules/closed/package.json', '{"exports":{"./open":"./open.js"}}');
try { require('closed/inner.js'); } catch (error) { error.message = 'plugin: ' + error.message; log(error); }
log(vm.runInNewContext('new TypeError("bad order")'));
log(vm.runInNewContext('class Declined extends Error {}; new Declined("card")'));
console.log(vm.runInNewContext('({ created: new Date(0), sku: /^A-/ })'), \`\${vm.runInNewContext('new Date(0)').constructor.name}\`);
`;

/** Node v24.16.0's output, checked against the live one in `no-coi/no-coi-error-serializer.spec.ts`. */
export const ERROR_SERIALIZER_OUTPUT = `{"type":"Error","message":"Cannot find module './missing'\\nRequire stack:\\n- ./main.js","code":"MODULE_NOT_FOUND","requireStack":["./main.js"],"head":"Error: Cannot find module './missing'"}
{"type":"Error","message":"plugin: Package subpath './inner.js' is not defined by \\"exports\\" in ./node_modules/closed/package.json","code":"ERR_PACKAGE_PATH_NOT_EXPORTED","head":"Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: plugin: Package subpath './inner.js' is not defined by \\"exports\\" in ./node_modules/closed/package.json"}
{"type":"TypeError","message":"bad order","head":"TypeError: bad order"}
{"type":"Declined","message":"card","head":"Error: card"}
{ created: 1970-01-01T00:00:00.000Z, sku: /^A-/ } Date
`;
