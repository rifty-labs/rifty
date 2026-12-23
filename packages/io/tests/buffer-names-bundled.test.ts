import { AsyncResource as NodeAsyncResource } from 'node:async_hooks';
import { Buffer as NodeBuffer, transcode as nodeTranscode } from 'node:buffer';
/**
 * `Buffer`'s names are live Node's whatever a bundler does to identifiers: io's `buffer.ts` bundled by
 * real esbuild plain, minified (Vite's default, no keepNames: `Buffer.name === 'n'` on c13cc2fb0) and
 * minified with keepNames. Checked: `Buffer.name` and its descriptor, an instance's constructor name,
 * its tag, `util.inspect(Buffer)`'s head, the `name` of every own static and prototype method; the
 * same for `transcode` (`buffer-transcode.ts`): its `name`, `length`, own keys.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { build } from 'esbuild';
import { afterAll, expect, it } from 'vitest';

type AnyBuffer = typeof NodeBuffer;
type Internal = typeof import('../src/util/index.ts');
const ENTRY = fileURLToPath(new URL('../src/buffer.ts', import.meta.url));
const TRANSCODE_ENTRY = fileURLToPath(new URL('../src/buffer-transcode.ts', import.meta.url));
const INTERNAL_ENTRY = fileURLToPath(new URL('../src/util/index.ts', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'io-buffer-names-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const methodNames = (o: object): Record<string, string> =>
  Object.fromEntries(
    Object.getOwnPropertyNames(o)
      .filter((k) => k !== 'constructor')
      .map((k) => [k, Object.getOwnPropertyDescriptor(o, k)?.value] as const)
      .filter(([, v]) => typeof v === 'function')
      .map(([k, v]) => [k, (v as () => unknown).name]),
  );

const shape = (B: AnyBuffer) => ({
  name: B.name,
  nameDescriptor: Object.getOwnPropertyDescriptor(B, 'name'),
  instance: B.from('a').constructor.name,
  tag: Object.prototype.toString.call(B.from('a')),
  inspect: inspect(B).split('\n')[0],
});
const node = {
  ...shape(NodeBuffer),
  statics: methodNames(NodeBuffer),
  methods: methodNames(NodeBuffer.prototype),
};
/** Node's names for the keys rifty defines (a key Node lacks reads `undefined`: a difference). */
const nodeFor = (got: Record<string, string>, all: Record<string, string>) =>
  Object.fromEntries(Object.keys(got).map((k) => [k, all[k]]));

const BUILDS = [
  ['plain', {}],
  ['minified', { minify: true }],
  ['minified, keepNames', { minify: true, keepNames: true }],
] as const;

async function bundled(entry: string, label: string, options: object): Promise<unknown> {
  const out = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    logLevel: 'silent',
    ...options,
  });
  const file = join(dir, `${label.replace(/\W+/g, '-')}.mjs`);
  writeFileSync(file, out.outputFiles[0]?.text ?? '');
  return import(pathToFileURL(file).href);
}

const fnShape = (fn: { name: string; length: number }) => ({
  name: fn.name,
  length: fn.length,
  keys: Object.getOwnPropertyNames(fn),
});

function callWithoutNew(ctor: new (type: string) => object): string {
  try {
    Reflect.apply(ctor, undefined, ['test']);
  } catch (error) {
    if (error instanceof TypeError) return error.message;
    throw error;
  }
  throw new Error('Expected a class constructor');
}

for (const [label, options] of BUILDS) {
  it(`AsyncResource keeps Node's name in inspection, formatting and errors: ${label}`, async () => {
    const io = (await bundled(INTERNAL_ENTRY, `internal-${label}`, options)) as Internal;
    const observed = (Ctor: new (type: string) => object) => {
      const instance = new Ctor('test');
      return {
        name: Object.getOwnPropertyDescriptor(Ctor, 'name'),
        instance: instance.constructor.name,
        inspect: io.inspect(Ctor),
        // Without the async ids a Node instance holds under own symbols (rifty: no async ids).
        format: io.format('%O', Object.create(Ctor.prototype)),
        error: io.invalidArgTypeMessage('value', 'string', instance),
        withoutNew: callWithoutNew(Ctor),
      };
    };
    expect(observed(io.AsyncResource)).toEqual(observed(NodeAsyncResource));
  });

  it(`transcode's name = Node's: ${label}`, async () => {
    const { transcode } = (await bundled(TRANSCODE_ENTRY, `transcode-${label}`, options)) as {
      transcode: typeof nodeTranscode;
    };
    expect(fnShape(transcode)).toEqual(fnShape(nodeTranscode));
  });
}

for (const [label, options] of BUILDS) {
  it(`names = Node's: ${label}`, async () => {
    const { Buffer } = (await bundled(ENTRY, label, options)) as { Buffer: AnyBuffer };
    const statics = methodNames(Buffer);
    const methods = methodNames(Buffer.prototype);
    expect({ ...shape(Buffer), statics, methods }).toEqual({
      ...shape(NodeBuffer),
      statics: nodeFor(statics, node.statics),
      methods: nodeFor(methods, node.methods),
    });
  });
}
