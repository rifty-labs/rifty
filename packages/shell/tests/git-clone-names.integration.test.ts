/** The branch a clone checks out beside a tag of its name, and what a later checkout makes of `-n`. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackend, gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, native, root, save, state } from './_host-git.ts';

const real = gitHttpBackendAvailable();
let served: Awaited<ReturnType<typeof startGitServer>>;
let serial = 0;

beforeAll(async () => {
  for (const tag of ['main', 'origin/main', 'v1', 'noted']) {
    const repo = new Repo(join(root, tag.replace('/', '-'))).mkdir('.').git('init', '-qb', 'main');
    repo.write('item', 'old\n').write('d/kept', '').git('add', '.').git('commit', '-qm', 'old');
    repo
      .git('branch', 'side')
      .git('branch', '@')
      .git('tag', ...(tag === 'noted' ? ['-am', 'x'] : []), tag);
    repo.write('item', 'new\n').write('added', '').git('add', '.').git('commit', '-qm', 'new');
  }
  served = await startGitServer(root);
});
afterAll(() => new Promise<void>((resolve) => served.server.close(() => resolve())));

/** `lines` after a clone by each: git's reading of both repositories. */
async function cloned(repo: string, flags: string[], lines: string[] = [], file?: string) {
  const [host, back] = [join(root, `host-${++serial}`), join(root, `back-${serial}`)];
  const git = [native(root, ['clone', '-q', ...flags, `file://${root}/${repo}`, host]).code];
  installMemoryFs();
  const shell = new Shell({ cwd: '/', env: ENV });
  const url = `http://localhost:${served.port}/${repo}/.git`;
  const clone = await shell.run(`git clone -q ${flags.join(' ')} ${url} r`);
  expect(clone.stderr).toBe('');
  const rifty = [clone.exitCode];
  if (file) {
    new Repo(host).write(file, 'mine\n');
    await shell.run(`echo mine > r/${file}`);
  }
  for (const line of lines) {
    git.push(native(host, line.split(' ')).code);
    rifty.push((await shell.run(`git -C r ${line}`)).exitCode);
  }
  save('/r', back);
  // The address differs, and rifty writes what its disk lacks.
  const own = /^(remote\.origin\.url=.*|core\.(symlinks|ignorecase)=false)\n/gm;
  const read = (dir: string) => {
    const all = state(dir);
    return { ...all, config: all.config.replace(own, '') };
  };
  return { git: { codes: git, ...read(host) }, rifty: { codes: rifty, ...read(back) } };
}

for (const tag of ['main', 'origin-main', 'v1'])
  for (const flags of ['', '--single-branch', '--depth 1', '--depth 1 --no-single-branch', '-n'])
    it.runIf(real)(`clone ${flags} takes the branch beside the tag ${tag}`, async () => {
      const { git, rifty } = await cloned(tag, flags.split(' ').filter(Boolean));
      expect(git.head).toBe('ref: refs/heads/main\n');
      expect(rifty).toEqual(git);
    });

it.runIf(real)('without tags too', async () => {
  const { git, rifty } = await cloned('main', ['--no-tags']);
  // `remote.origin.tagOpt`: backlog shell/git-fetch-other-forms.
  expect(rifty).toEqual({ ...git, config: git.config.replace(/^.*tagopt=.*\n/m, '') });
});

// @npmcli/git takes `#v1` of a dependency so.
for (const line of [
  '-b v1',
  '-b v1 --depth=1 --recurse-submodules',
  '-b v1 --single-branch',
  '-b noted',
  '-b noted --depth=1',
  '-b noted --single-branch',
  '-b noted -n',
])
  it.runIf(real)(`clone ${line} takes the tag where no branch has the name`, async () => {
    const { git, rifty } = await cloned(line.split(' ')[1] as string, line.split(' '));
    const fetchOf = (config: string) =>
      config.replace(/^remote\.origin\.(fetch|tagopt)=.*\n/gm, '');
    // `fetch` names the tag in git: backlog shell/git-fetch-other-forms.
    expect({ ...rifty, config: fetchOf(rifty.config) }).toEqual({
      ...git,
      config: fetchOf(git.config),
    });
  });

it.runIf(real)('clone -b <tag> --no-tags has the commit', async () => {
  const { git, rifty } = await cloned('noted', ['-b', 'noted', '--no-tags']);
  // git keeps the tag as well: backlog shell/git-fetch-other-forms.
  expect([rifty.head, rifty.files, rifty.status]).toEqual([git.head, git.files, git.status]);
});

it.runIf(real)('a branch `@` is one to git', async () => {
  const { git, rifty } = await cloned('v1', ['-b', '@']);
  expect(git.head).toBe('ref: refs/heads/@\n');
  expect(rifty).toEqual(git);
});

it.runIf(real)('checkout main after the clone stays on the branch', async () => {
  const { git, rifty } = await cloned('main', [], ['checkout main']);
  expect(git.files).toContain('item new\n');
  expect(rifty).toEqual(git);
});

const after: [line: string, file?: string][] = [
  ['checkout'],
  ['checkout main'],
  ['checkout side'],
  ['checkout v1'],
  ['switch main'],
  ['checkout -b x'],
  ['checkout -b x v1'],
  ['checkout --detach'],
  ['switch --detach'],
  ['switch --detach HEAD'],
  ['switch -C x'],
  ['checkout -B x'],
  ['checkout side', 'added'],
  ['switch --detach', 'item'],
  ['checkout main', 'item'],
  ['checkout side', 'other'],
];
for (const [line, file] of after)
  it.runIf(real)(`clone -n, then ${line}${file ? ` over a file ${file}` : ''}`, async () => {
    const { git, rifty } = await cloned('v1', ['-n'], [line], file);
    expect(rifty).toEqual(git);
  });

it.runIf(real)('clone -b of an empty repository finds no branch', async () => {
  new Repo(join(root, 'empty')).mkdir('.').git('init', '-qb', 'main');
  installMemoryFs();
  const shell = new Shell({ cwd: '/', env: ENV });
  const url = `http://localhost:${served.port}/empty/.git`;
  const git = native(root, ['clone', '-q', '-b', 'main', `file://${root}/empty`, 'none']);
  const rifty = await shell.run(`git clone -q -b main ${url} r`);
  expect([rifty.exitCode, rifty.stderr]).toEqual([git.code, git.err]);
  expect((await shell.run('test -e r')).exitCode).toBe(1);
});

// The branch is asked for by the first request, the tag by the second.
for (const broken of [1, 2])
  it.runIf(real)(`clone -b <tag>, request ${broken} fails: said so, nothing left`, async () => {
    let request = 0;
    const { server, port } = await startGitServer(root, (env) =>
      ++request === broken
        ? { cgi: spawn('printf', ['Status: 500\\r\\n\\r\\n']) }
        : gitHttpBackend(env),
    );
    try {
      installMemoryFs();
      const shell = new Shell({ cwd: '/', env: ENV });
      const run = await shell.run(`git clone -q -b v1 http://localhost:${port}/v1/.git r`);
      expect(run.exitCode).toBe(128);
      expect(run.stderr).toContain('500');
      expect(request).toBe(broken);
      expect((await shell.run('test -e r')).exitCode).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
