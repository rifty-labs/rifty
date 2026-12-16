import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';

function npmFiles() {
  const archive = fileURLToPath(new URL('../../fixtures/npm/npm-11.21.3.tgz', import.meta.url));
  expect(createHash('sha512').update(readFileSync(archive)).digest('base64')).toBe(
    '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==',
  );
  const dir = mkdtempSync(join(tmpdir(), 'rifty-http-lookup-'));
  try {
    execFileSync('tar', [
      'xzf',
      archive,
      '-C',
      dir,
      '--strip-components=1',
      'package/node_modules',
    ]);
    const files: Record<string, string> = {};
    for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      if (/\.(?:c?js|mjs|json)$/.test(path)) files[path] = readFileSync(join(dir, path), 'utf8');
    }
    return files;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type Log = (string | number)[];
function read(output: string) {
  const { rows, uncaught, hung } = JSON.parse(output) as {
    rows: Record<string, Log>;
    uncaught: string[];
    hung?: boolean;
  };
  expect(uncaught).toEqual([]);
  expect(hung).toBeUndefined();
  expect(Object.keys(rows)).toHaveLength(102);
  return rows;
}

function expected(id: string, node: Log): Log {
  const [owner, op, action] = id.split('/');
  const cancelled = action === 'abort-now' || action === 'abort-pending' || action === 'destroy';
  // An address cannot select the peer of a fetch. npm waits for DNS before handing off.
  if (op === 'address' && (owner === 'npm' || !cancelled))
    return owner === 'npm'
      ? ['http.Agent.lookup', 'close']
      : ['socket', 'http.Agent.lookup', 'close'];
  // npm waits for connect before assignment. A late delegation cannot proceed there.
  if (owner === 'npm' && op === 'delegate-late') return ['http.Agent.lookup', 'close'];
  // An inline resolver failure is delivered on a later turn, after cancellation.
  if (op === 'fail-sync' && owner !== 'npm' && cancelled)
    return [action === 'destroy' ? 'ECONNRESET' : 'ABORT_ERR', 'close'];
  return node;
}

it('npm 11.21.3 DNS and socket assignment: two failure traces and 4 owners × 5 lookups × 5 actions', async () => {
  const server = createServer((_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('expected a TCP listener');
    const url = `http://${hostname().toLowerCase()}:${address.port}/`;
    const code = `const base = ${JSON.stringify(url)};\n${readFileSync(new URL('./agent-lookup.cjs', import.meta.url), 'utf8')}`;
    const cfg = {
      kind: 'http' as const,
      code,
      setup: { files: npmFiles() },
      patchesSharedRealm: true as const,
      drainCapMs: 20000,
    };
    const node = read(await runInNode(cfg, { timeoutMs: 30000 }));
    const rifty = read(await runInRifty(cfg, { caseTimeoutMs: 30000 }));
    expect(node.late).toEqual(['dns failed', 'close']);
    expect(node.early).toEqual(['socket', 'no dns', 'close']);
    for (const [id, trace] of Object.entries(node)) {
      const wanted = expected(id, trace);
      if (wanted !== trace) expect(wanted, id).not.toEqual(trace);
      expect.soft(rifty[id], id).toEqual(wanted);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 90000);
