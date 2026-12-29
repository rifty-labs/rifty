// `gc` by the option, and by the flag for contexts made later: what is let go is gone when the call returns.
const box = [{ a: 1 }, { b: 2 }];
const [free, held] = box.map((one) => new WeakRef(one));
setTimeout(() => {
  box[0] = undefined;
  const collect = globalThis.gc ?? flagged();
  console.log(typeof gc, collect(), free.deref(), held.deref() === box[1]);
}, 5);
function flagged() {
  require('node:v8').setFlagsFromString('--expose_gc');
  return require('node:vm').runInNewContext('gc');
}
