import '@riftydev/runtime-js';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { loadBuiltin, registerBuiltin } from '../../../packages/io/src/index.ts';
import { createHttp2 } from '../../../packages/runtime-js/src/builtins/null-net-stubs.ts';
import { installNodeStartupOptions } from '../../../packages/runtime-js/src/internal/node-startup-options.ts';

const http2 = createHttp2();
type ChildProcess = typeof import('node:child_process');

describe('node:http2 loud-throw facade', () => {
  it('imports with class identities for adapter instanceof checks', () => {
    expect(typeof http2.Http2ServerRequest).toBe('function');
    expect(http2.Http2ServerRequest.name).toBe('Http2ServerRequest');
    expect(typeof http2.Http2ServerResponse).toBe('function');
    expect(http2.Http2ServerResponse.name).toBe('Http2ServerResponse');
  });

  it('throws NotImplementedError when request/response classes are constructed', () => {
    expect(() => new http2.Http2ServerRequest()).toThrow(
      expect.objectContaining({ name: 'NotImplementedError' }),
    );
    expect(() => new http2.Http2ServerResponse()).toThrow(
      expect.objectContaining({ name: 'NotImplementedError' }),
    );
  });
});

it("a key a program adds to `http2.constants` stays its own, though a child shares its realm and its loader's files", async () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/lib/import.mjs': "import * as all from 'node:http2'; export default all;",
  });
  const loader = createModuleLoader(vfs, { cwd: '/' });
  const { constants } = loader.require('node:http2', '/x.js') as { constants: typeof own };
  const own: Record<string, unknown> = constants;
  own.parent = 1;
  const { writeFileSync } = loader.require('node:fs', '/x.js') as typeof import('node:fs');
  writeFileSync(
    '/child.cjs',
    `const { constants } = require('http2');
const all = require('module').createRequire('/lib/')('./import.mjs').default;
constants.child = 1;
process.stdout.write([constants.parent, all.constants === constants, all.default === require('http2')].join());`,
  );
  const { execFile } = loader.require('node:child_process', '/x.js') as ChildProcess;
  const said = await new Promise((resolve) =>
    execFile('node', ['/child.cjs'], (error, stdout, stderr) => resolve([error, stdout, stderr])),
  );
  expect(said).toEqual([null, ',true,true', '']);
  expect([own.parent, own.child]).toEqual([1, undefined]);
  // biome-ignore lint/performance/noDelete: the realm's one object, as it was
  delete own.parent;
});

it('a program that starts after another in the realm has neither its key nor its order of `dns`', () => {
  const program = () => {
    installNodeStartupOptions(new Map());
    return [loadBuiltin('http2'), loadBuiltin('dns')] as unknown as [
      { constants: Record<string, unknown> },
      typeof import('node:dns'),
    ];
  };
  const [first, dns] = program();
  first.constants.own = 1;
  dns.setDefaultResultOrder('ipv4first');
  expect([first.constants.own, dns.getDefaultResultOrder()]).toEqual([1, 'ipv4first']);

  const [next, nextDns] = program();
  expect([next.constants.own, nextDns.getDefaultResultOrder()]).toEqual([undefined, 'verbatim']);
});

it("a child has the host's `http2` where the host replaced it", async () => {
  const loader = createModuleLoader(new MemoryFsSync(), { cwd: '/' });
  const { writeFileSync } = loader.require('node:fs', '/x.js') as typeof import('node:fs');
  writeFileSync('/child.cjs', "process.stdout.write(require('http2').host)");
  const { execFile } = loader.require('node:child_process', '/x.js') as ChildProcess;
  registerBuiltin('http2', () => ({ host: 'own' }));
  try {
    const said = await new Promise((resolve) =>
      execFile('node', ['/child.cjs'], (error, stdout) => resolve([error, stdout])),
    );
    expect(said).toEqual([null, 'own']);
  } finally {
    registerBuiltin('http2', createHttp2);
  }
});
