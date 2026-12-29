import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { serveByNode } from '../fixtures/node-server.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rifty-node-server-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const program = (text: string) => {
  const file = join(dir, 'main.mjs');
  writeFileSync(
    file,
    `import { existsSync, writeFileSync } from 'node:fs';\nimport { createServer } from 'node:http';\nconst serve = (port, then) => createServer((_, res) => res.end('hello')).listen(port, then);\nconst [first, second] = process.argv.slice(2).map(Number);\n${text}`,
  );
  return file;
};

it('gives the server other ports where one was taken', async () => {
  const { ports, stop } = await serveByNode(
    program(`if (!existsSync('ran')) { writeFileSync('ran', String(first)); serve(first, () => serve(first)); }
else serve(first, () => serve(second, () => console.log('up up')));`),
    { count: 2 },
  );
  try {
    for (const port of ports)
      expect(await (await fetch(`http://localhost:${port}`)).text()).toBe('hello');
  } finally {
    stop();
  }
});

it('says why a server that ends has not come up, and which finds no port at all', async () => {
  await expect(serveByNode(program("throw new Error('of the program');"))).rejects.toThrow(
    /ended before.*of the program/s,
  );
  await expect(serveByNode(program('serve(first, () => serve(first));'))).rejects.toThrow(
    /in 5 attempts.*EADDRINUSE/s,
  );
});
