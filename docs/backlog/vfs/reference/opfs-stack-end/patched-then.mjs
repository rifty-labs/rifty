// A program wraps `Promise.prototype.then` with a tracer that writes a file, and then writes one. How often is its `then` called
// inside that one `writeFileSync`, and does the write pass?
// node --no-warnings --experimental-transform-types patched-then.mjs     (TREE: another checkout)
import { TREE, load, perFile, replica, turns } from './lib.mjs';

const store = await load();
const pass = async () => {};
for (const layout of ['files', 'replica']) {
  const { fs } = layout === 'files' ? perFile(store, pass) : await replica(store, pass);
  const native = Promise.prototype.then;
  let calls = 0;
  let inside = false;
  let error;
  Promise.prototype.then = function (...handlers) {
    if (inside) {
      calls += 1;
      fs.writeFileSync('/trace', new Uint8Array([calls]));
    }
    return native.apply(this, handlers);
  };
  inside = true;
  try {
    fs.writeFileSync('/q', new Uint8Array([1]));
  } catch (thrown) {
    error = thrown;
  }
  inside = false;
  Promise.prototype.then = native;
  await turns(3);
  const { total, failures } = await fs.flush();
  console.log(
    `${layout}: ${calls} calls of the program's then; ${error ? `threw ${error.name}` : 'returned'}; flush(): ${total} failures ${failures.map(({ path }) => path)}`,
  );
}
console.log(TREE);
process.exit(0);
