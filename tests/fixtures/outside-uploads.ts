import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registryLockFile } from '../registry-locks/locks.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** `output`: Node 24.16.0's, of the same project against the same server. */
export const outsideUploads = {
  files: {
    'package.json': read('../registry-locks/nocoi-axios/package.json'),
    ...registryLockFile('package-lock.json', 'nocoi-axios'),
    'main.mjs': read('./outside-uploads/main.mjs'),
  },
  output: read('./outside-uploads/output.txt'),
};

/** A host outside that speaks HTTP/1.1 and allows any origin; `seen`: the paths asked for. */
export function uploadServer() {
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-headers', '*');
      res.setHeader('access-control-allow-methods', '*');
      return res.writeHead(204).end();
    }
    const { url = '', method } = req;
    seen.push(url);
    if (url === '/moved')
      return req.resume().on('end', () => res.writeHead(307, { location: '/echo' }).end());
    const parts: Buffer[] = [];
    try {
      for await (const part of req) parts.push(part as Buffer);
    } catch {
      return;
    }
    const body = Buffer.concat(parts);
    if (url === '/echo') return res.end(`${method} ${body.length} ${body.subarray(0, 9)}`);
    const names = [...body.toString('latin1').matchAll(/name="(\w+)"/g)].map(([, name]) => name);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ names, whole: body.length > 5_000_000 }));
  });
  return { server, seen };
}
