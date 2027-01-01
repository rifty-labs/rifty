// The `git` of changesets.mts: the repository at $RIFTY_REPO is copied from the disk into Memory VFS and rifty's shell
// git answers. `fetch` asks the host's `git http-backend` in process, for `up` beside the repository, and its `.git`
// goes back to the disk. Each call is a line of $RIFTY_LOG.
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { git } from '../../../../../packages/shell/src/commands/git.ts';
import { startGitServer } from '../../../../../packages/shell/tests/_git-http-server.ts';
import { syncMirror } from '../../../../../packages/vfs/src/index.ts';
import { installMemoryFs } from '../../../../../packages/vfs/src/internal/index.ts';

const { RIFTY_REPO: root = '', RIFTY_LOG: log = '', HOST_PATH } = process.env;
process.env.PATH = HOST_PATH;
const args = process.argv.slice(2);
installMemoryFs();
const disk = syncMirror();
const load = (at: string): void => {
  disk.mkdirSync(at, { recursive: true });
  for (const name of readdirSync(at)) {
    const p = join(at, name);
    if (name === 'node_modules') continue;
    if (statSync(p).isDirectory()) load(p);
    else disk.writeFileSync(p, readFileSync(p));
  }
};
load(root);

const config = join(root, '.git/config');
const shallow = join(root, '.git/shallow');
const fetches = args[0] === 'fetch';
const settings = readFileSync(config);
if (fetches) {
  const { port } = await startGitServer(dirname(root));
  const text = settings.toString().replace(/url = .*/, `url = http://localhost:${port}/up/.git`);
  disk.writeFileSync(config, new TextEncoder().encode(text));
}
const out: Buffer[] = [];
const err: Buffer[] = [];
const into = (list: Buffer[]) => ({
  write: (s: string | Uint8Array) => void list.push(Buffer.from(s as string)),
});
const env = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
};
const status = await git(args, { cwd: process.cwd(), env, stdout: into(out), stderr: into(err) });
if (fetches) {
  disk.writeFileSync(config, settings);
  const save = (at: string): void => {
    mkdirSync(at, { recursive: true });
    for (const { name, isDirectory } of disk.readdirSync(at)) {
      const p = join(at, name);
      if (isDirectory) save(p);
      else {
        rmSync(p, { force: true });
        writeFileSync(p, disk.readFileBytesSync(p));
      }
    }
  };
  save(join(root, '.git'));
  if (!disk.existsSync(shallow)) rmSync(shallow, { force: true });
}
const stdout = Buffer.concat(out).toString();
const stderr = Buffer.concat(err).toString();
appendFileSync(
  log,
  `git ${args.join(' ')} -> ${status} ${JSON.stringify(stdout)} ${JSON.stringify(stderr)}\n`,
);
process.stdout.write(stdout);
process.stderr.write(stderr);
process.exit(status);
