/** Which removed nodes a collection frees; run by `write-stream-lets-go.test.ts`, `--expose-gc`. */
import { MemoryBackend, MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { createWriteStream } from '../../src/builtins/fs-streams.ts';

const store = new MemoryBackend();
const fs = new MemoryFsSync(store);
setSyncMirror(fs);
const turn = () => new Promise((resolve) => setTimeout(resolve, 10));

/** A stream over `/<name>/log`, a file beside it, and what tells whether the two nodes are still held. */
async function opened(name) {
  fs.mkdirSync(`/${name}`, {});
  fs.writeFileSync(`/${name}/beside`, new Uint8Array(1));
  const stream = createWriteStream(`/${name}/log`);
  await new Promise((resolve) => stream.on('open', resolve));
  const held = ['log', 'beside'].map((file) => new WeakRef(store.resolve(`/${name}/${file}`)));
  return { stream, held };
}
async function dropped() {
  const { stream, held } = await opened('dropped');
  stream.write('x');
  await turn();
  return held;
}
async function closed() {
  const { stream, held } = await opened('closed');
  await new Promise((resolve) => stream.on('close', resolve).end('x'));
  return { stream, held };
}
async function open() {
  const { stream, held } = await opened('open');
  return { stream, held };
}

const rows = { dropped: await dropped() };
const kept = [await closed(), await open()];
rows.closed = kept[0].held;
rows.open = kept[1].held;
for (const name of Object.keys(rows)) fs.rmSync(`/${name}`, { recursive: true });
for (let i = 0; i < 5; i++) {
  await turn();
  globalThis.gc();
}
const out = Object.entries(rows).map(
  ([name, held]) => `${name}: ${held.map((ref) => (ref.deref() ? 'held' : 'free')).join(' ')}`,
);
console.log(JSON.stringify([...out, `streams ${kept.length}`]));
