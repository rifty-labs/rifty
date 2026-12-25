/** registry.npmjs.org as it answered the first time: npm, main and this tree install one state. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

export const NPMJS = 'https://registry.npmjs.org';

/** Serves `dir`, fetching what it lacks. Resolves to the registry's origin and its `close`. */
export async function serveSnapshot(dir: string) {
  await mkdir(dir, { recursive: true });
  let origin = '';
  const load = async (path: string, accept: string): Promise<Buffer | null> => {
    const key = createHash('sha256').update(`${path} ${accept}`).digest('hex').slice(0, 32);
    const file = join(dir, key);
    const hit = await readFile(file).catch(() => null);
    if (hit) return hit;
    const response = await fetch(`${NPMJS}${path}`, { headers: { accept } });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    const body = Buffer.from(await response.arrayBuffer());
    const partial = `${file}.${process.pid}.${Math.random()}`;
    await writeFile(partial, body);
    await rename(partial, file);
    return body;
  };
  const server = createServer(async (request, response) => {
    const path = request.url ?? '/';
    const isTarball = path.endsWith('.tgz');
    try {
      const body = await load(path, isTarball ? '*/*' : (request.headers.accept ?? '*/*'));
      if (body === null) return response.writeHead(404).end('{}');
      if (isTarball) return response.end(body);
      response.setHeader('content-type', 'application/json');
      return response.end(body.toString().replaceAll(`${NPMJS}/`, `${origin}/`));
    } catch (error) {
      return response.writeHead(502).end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  return { origin, close };
}
