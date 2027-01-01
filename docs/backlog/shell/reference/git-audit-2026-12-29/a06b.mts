// A06 over HTTP: clone from the host's `git http-backend`, .git/MERGE_HEAD written, the server moves on,
// then `fetch origin main` + `merge FETCH_HEAD`, then `pull`. The host's git in the same state: a06.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startGitServer } from '../../../../../packages/shell/tests/_git-http-server.ts';
import { syncMirror } from '../../../../../packages/vfs/src/index.ts';
import { installMemoryFs } from '../../../../../packages/vfs/src/internal/index.ts';
import { J, WORK, guest, host } from './h.mts';

const home = mkdtempSync(join(WORK, 'a06b-'));
const up = (...a: string[]) => host(join(home, 'up'), home, a);
host(home, home, ['init', '-q', '-b', 'main', 'up']);
writeFileSync(join(home, 'up', 'a'), 'base\n');
up('add', '.');
up('commit', '-qm', 'base');
up('checkout', '-q', '-b', 'pending');
writeFileSync(join(home, 'up', 'p'), 'p\n');
up('add', '.');
up('commit', '-qm', 'pending');
up('checkout', '-q', 'main');
const { server, port } = await startGitServer(home);
installMemoryFs();
const disk = syncMirror();
console.log(
  'clone:',
  (await guest('/', ['clone', `http://localhost:${port}/up/.git`, 'r'])).status,
);
const pending = (await guest('/r', ['rev-parse', 'origin/pending'])).stdout.trim();
disk.writeFileSync('/r/.git/MERGE_HEAD', new TextEncoder().encode(`${pending}\n`));
writeFileSync(join(home, 'up', 'a'), 'server moved on\n');
up('commit', '-qam', 'other');
const before = (await guest('/r', ['rev-parse', 'HEAD'])).stdout.trim();
const f = await guest('/r', ['fetch', 'origin', 'main']);
const m = await guest('/r', ['merge', 'FETCH_HEAD']);
const after = (await guest('/r', ['rev-parse', 'HEAD'])).stdout.trim();
const a = new TextDecoder().decode(disk.readFileBytesSync('/r/a'));
console.log(
  `fetch origin main: ${f.status} | merge FETCH_HEAD: ${m.status} ${J((m.stdout + m.stderr).trim())} | HEAD moved: ${before !== after} | a = ${J(a)} | MERGE_HEAD there: ${disk.existsSync('/r/.git/MERGE_HEAD')}`,
);
writeFileSync(join(home, 'up', 'a'), 'server again\n');
up('commit', '-qam', 'again');
const p = await guest('/r', ['pull']);
const a2 = new TextDecoder().decode(disk.readFileBytesSync('/r/a'));
console.log(
  `server moved again, pull: ${p.status} ${J((p.stdout + p.stderr).trim())} | a = ${J(a2)} | MERGE_HEAD there: ${disk.existsSync('/r/.git/MERGE_HEAD')}`,
);
await new Promise<void>((done) => server.close(() => done()));
process.exit(0);
