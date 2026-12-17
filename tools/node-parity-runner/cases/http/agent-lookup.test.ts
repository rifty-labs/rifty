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
  const archive = fileURLToPath(
    new URL('../../fixtures/npm/vendor/npm-11.21.3.tgz', import.meta.url),
  );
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
  expect(Object.keys(rows)).toHaveLength(109);
  return rows;
}

function expected(id: string, node: Log): Log {
  const [owner, op, action] = id.split('/');
  if (op === 'delegate-sync' || id === 'clear') return node;
  if (op === 'write') {
    expect(node, id).toEqual([
      'socket:true',
      action === 'destroy' ? 'error:ECONNRESET' : 'error:no dns',
      'close',
      'write:ERR_SOCKET_CLOSED_BEFORE_CONNECTION',
    ]);
  }
  // Fetch resolves names. Only synchronous delegation to dns.lookup can proceed.
  if (owner === 'http' || owner === 'agent') return ['throw:http.Agent.lookup'];
  if (owner === 'factory')
    return [op === 'write' ? 'error:http.Agent.lookup' : 'http.Agent.lookup'];
  return ['http.Agent.lookup', 'close'];
}

it('npm 11.21.3 DNS and socket assignment: handoff, writes, clearTimeout and 4 owners × 5 lookups × 5 actions', async () => {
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
    expect(node.clear).toEqual([
      'socket:true',
      'cleared:0',
      'response:200:timer=0',
      'end',
      'close',
    ]);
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
