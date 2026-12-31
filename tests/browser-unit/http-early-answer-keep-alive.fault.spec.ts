import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import lateWrite from '../../tools/node-parity-runner/cases/http/late-write-after-early-answer-keep-alive.case.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

/**
 * C33. A server of the project answers before the upload's end, without `Connection: close`; a keep-alive agent
 * carries the request. Chromium alone: a tick there is not a task (on the Node host both are promise jobs).
 */
const PROGRAMS = {
  // Node: the request ends a tick after `end()`; a write after it is silent.
  'late-write.cjs': lateWrite.code,
  // The agent's next request after such an answer gets its own; the late write broke nothing.
  'next-request.cjs': String.raw`
    const http = require('node:http');
    const srv = http.createServer((req, res) => {
      if (req.url === '/early') return res.writeHead(413).end('no');
      req.resume().on('end', () => res.end('own ' + req.url));
    });
    srv.listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      const options = { port: srv.address().port, host: '127.0.0.1', agent };
      const out = [];
      const second = () => http.get({ ...options, path: '/second' }, (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (c) => (body += c)).on('end', () => {
          out.push(res.statusCode + ' ' + body);
          console.log(out.join(', '));
          agent.destroy();
          srv.close();
        });
      }).on('error', (e) => out.push('second error ' + e.code));
      const req = http.request({ ...options, method: 'PUT', path: '/early' }, (res) => {
        res.resume().on('end', () => {
          out.push(res.statusCode);
          req.end();
          queueMicrotask(() => req.end('z'));
          req.on('close', () => setImmediate(second));
        });
      });
      req.on('error', (e) => out.push('first error ' + e.code));
      req.write('a');
    });
  `,
  // Writes the socket took before an end() in the same tick: told in their order, then 'finish', ahead of a promise job.
  'end-after-writes.cjs': String.raw`
    const http = require('node:http');
    const srv = http.createServer((req, res) => res.writeHead(413).end('no'));
    srv.listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      const out = [];
      const req = http.request({ port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' }, (res) => {
        res.resume().on('end', () => {
          req.write('b', () => out.push('writecb b'));
          req.write('c', () => out.push('writecb c'));
          req.end(() => out.push('endcb'));
          queueMicrotask(() => out.push('job'));
        });
      });
      req.on('finish', () => out.push('finish'));
      req.on('close', () => setImmediate(() => {
        console.log(out.join(', '));
        agent.destroy();
        srv.close();
      }));
      req.write('a');
    });
  `,
};

function liveNode(entry: string, code: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-c33-'));
  try {
    writeFileSync(join(dir, entry), code);
    return execFileSync(process.execPath, [entry], {
      cwd: dir,
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('after an early answer on a keep-alive agent the request ends as in Node: a late write is silent', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-http-early-answer-keep-alive',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [entry, code] of Object.entries(PROGRAMS)) {
      await writeOwnerFile(page, `/scratch/${entry}`, code);
      const run = await execLine(page, `node ${entry} | cat`);
      expect
        .soft([run.exit, run.out.replaceAll('\r\n', '\n')], entry)
        .toEqual([0, liveNode(entry, code)]);
    }
  } finally {
    await closeOwner(page);
  }
});
