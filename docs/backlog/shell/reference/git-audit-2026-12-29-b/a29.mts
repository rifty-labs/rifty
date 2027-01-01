// A29: RIFTY_GIT_CORS_PROXY as a page path, stock HTTP client (Node, Memory VFS). Controls: unset, `via/`.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { J, served } from './h.mts';

const s = await served('a29');
writeFileSync(join(s.home, 'up', 'f'), '1\n');
s.hostIn('up', ['add', '.']);
s.hostIn('up', ['commit', '-qm', 'base']);
for (const proxy of ['/via/', '/via', undefined, 'via/']) {
  const env: Record<string, string> = proxy === undefined ? {} : { RIFTY_GIT_CORS_PROXY: proxy };
  console.log(`\n== RIFTY_GIT_CORS_PROXY=${proxy ?? '<unset>'}`);
  const ls = await s.rifty('/', ['ls-remote', s.url], env);
  console.log(` ls-remote ${ls.status} ${J(ls.stdout.slice(0, 50))} ${J(ls.stderr.trim())}`);
  const dir = `c${String(proxy).replace(/\W/g, '_')}`;
  const c = await s.rifty('/', ['clone', s.url, dir], env);
  console.log(
    ` clone ${c.status} ${J(c.stderr.trim())} /${dir} left ${s.disk.existsSync(`/${dir}`)}`,
  );
}
await s.close();
process.exit(0);
