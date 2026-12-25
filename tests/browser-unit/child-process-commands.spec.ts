import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { GIT_PROGRAM, GIT_PROGRAM_OUTPUT } from '../fixtures/git-program.ts';
import {
  SCRIPT_RUNNER_FILES,
  nodeScriptRunnerOutput,
} from '../fixtures/script-runner-acceptance.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

const SUBMODULE_PROGRAM = `
const { execFile, execFileSync } = require('node:child_process');
const args = ['branch', '-m', 'taken'];
const say = (error, out, err) =>
  console.log([error?.code ?? error?.status, JSON.stringify(out), err.split(' (')[0]].join(' '));
try {
  execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' });
} catch (error) {
  say(error, error.stdout, error.stderr);
}
execFile('git', args, say);
`;

// COI Workbench terminal: a guest runs `sh -c '<script>'` with `.bin` on PATH (ADR-0595).
test('a script runner guest runs sh -c with PATH bins as Node does', async ({ page }) => {
  test.setTimeout(120_000);
  const expected = nodeScriptRunnerOutput({ terminal: true });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'child-process-commands',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(SCRIPT_RUNNER_FILES)) {
      await writeOwnerFile(page, `/scratch/${path}`, body);
    }
    const result = await execLine(page, 'node runner.cjs');
    expect(result.exit, result.out).toBe(0);
    expect(result.out.replaceAll('\r\n', '\n')).toBe(expected);
  } finally {
    await closeOwner(page);
  }
});

const LOG_PROGRAM = `
const git = require('simple-git')();
(async () => {
  const { latest, total } = await git.log();
  console.log(JSON.stringify([total, latest.message, latest.refs]));
  const between = await git.log({ from: 'HEAD~1', to: 'HEAD' });
  console.log(JSON.stringify([between.total, between.latest.hash === latest.hash]));
  const own = await git.log({ format: { who: '%an', at: '%ad' }, '--date': 'raw' });
  console.log(JSON.stringify([own.latest.who, /^\\d+ [+-]\\d{4}$/.test(own.latest.at)]));
  const { diff } = (await git.log(['--stat=4096'])).latest;
  console.log(JSON.stringify(diff));
  const { files, insertions } = await git.diffSummary(['HEAD~1', 'HEAD']);
  console.log(JSON.stringify([files, insertions]));
  const named = await git.log({ from: 'HEAD~1', to: 'HEAD', '--name-status': null });
  console.log(JSON.stringify([named.total, named.latest.diff.files[0].status]));
  const kept = await git.stashList();
  console.log(JSON.stringify([kept.total, kept.latest.message]));
})();
`;
const LOG_PROGRAM_OUTPUT = `[3,"one line","HEAD -> main"]
[1,true]
["T",true]
{"changed":1,"deletions":0,"insertions":1,"files":[{"file":".npmrc","changes":1,"insertions":1,"deletions":0,"binary":false}]}
[[{"file":".npmrc","changes":1,"insertions":1,"deletions":0,"binary":false}],1]
[1,"M"]
[1,"On main: kept"]
`;

// Readings: Node 24.16.0, git 2.53.0, simple-git 3.36.0 on Linux, 2026-12-23.
test('programs run git: a script, simple-git, an npm script', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'child-process-git',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
  });
  const files = {
    ...registryLockFile('package-lock.json', 'bu-simple-git'),
    'package.json':
      '{"name":"bu-simple-git","private":true,"scripts":{"changed":"git status --porcelain"},"dependencies":{"simple-git":"3.36.0"}}',
    '.npmrc': 'update-notifier=false\naudit=false\nprogress=false\n',
    '.gitignore': 'node_modules\npackage-lock.json\n',
    'simple.cjs': `
const git = require('simple-git')();
(async () => {
  console.log(JSON.stringify((await git.init()).existing));
  await git.add('.');
  console.log(JSON.stringify(await git.diff(['--cached', '--name-only'])));
  await git.raw('config', 'user.name', 'T');
  console.log(JSON.stringify(await git.raw('config', 'user.name')));
  const said = await git.raw('commit', '-m', 'one path', '.npmrc');
  console.log(JSON.stringify(said.replace(/ \\w{7}\\]/, ' …]')));
})();
`,
    'status.cjs': `
const git = require('simple-git')();
const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');
const status = async () => {
  const { current, tracking, ahead, behind, not_added, created, modified } = await git.status();
  console.log(JSON.stringify({ current, tracking, ahead, behind, not_added, created, modified }));
};
(async () => {
  await status();
  await git.raw('commit', '-m', 'files');
  await git.raw('checkout', '-b', 'topic');
  await git.raw('config', 'branch.topic.remote', '.');
  await git.raw('config', 'branch.topic.merge', 'refs/heads/main');
  await git.raw('commit', '--amend', '-m', 'again');
  mkdirSync('new dir');
  writeFileSync('new dir/note one', '1');
  appendFileSync('.npmrc', '\\n');
  await status();
})();
`,
  };
  const run = async (line: string) => {
    const { exit, out } = await execLine(page, line);
    expect(exit, `${line}\n${out}`).toBe(0);
    return out.replaceAll('\r\n', '\n');
  };
  try {
    for (const [name, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    await run('npm install --ignore-scripts');
    expect(await run('node simple.cjs')).toBe(
      `true\n${JSON.stringify('.gitignore\n.npmrc\npackage.json\nsimple.cjs\nstatus.cjs\n')}\n${JSON.stringify('T\n')}\n${JSON.stringify('[main …] one path\n 1 file changed, 3 insertions(+)\n create mode 100644 .npmrc\n')}\n`,
    );
    // The template's own first commit holds package.json; the commit of one path left the rest staged.
    expect(await run('npm run --silent changed')).toBe(
      'A  .gitignore\nM  package.json\nA  simple.cjs\nA  status.cjs\n',
    );
    expect((await run('node status.cjs')).trimEnd().split('\n')).toEqual([
      '{"current":"main","tracking":null,"ahead":0,"behind":0,"not_added":[],"created":[".gitignore","simple.cjs","status.cjs"],"modified":["package.json"]}',
      '{"current":"topic","tracking":"main","ahead":1,"behind":1,"not_added":["new dir/note one"],"created":[],"modified":[".npmrc"]}',
    ]);
    // Without -u a new directory is one row.
    expect(await run('npm run --silent changed')).toBe(' M .npmrc\n?? "new dir/"\n');
    await writeOwnerFile(page, '/scratch/program/note one.txt', 'note\n');
    await writeOwnerFile(page, '/scratch/program/program.cjs', GIT_PROGRAM);
    await run('cd program');
    expect(await run('node program.cjs')).toBe(GIT_PROGRAM_OUTPUT);
    // In a submodule `.git` is a file: its git is refused, the repository around it stays.
    await writeOwnerFile(page, '/scratch/lib/.git', 'gitdir: ../.git/modules/lib\n');
    await writeOwnerFile(page, '/scratch/lib/rename.cjs', SUBMODULE_PROGRAM);
    await run('cd ../lib');
    expect(await run('node rename.cjs')).toBe('128 "" Not implemented: git.gitfile\n'.repeat(2));
    expect((await execLine(page, 'git branch -m taken')).exit).toBe(128);
    expect(await run('cd .. && git branch --show-current')).toBe('topic\n');
    await run('git commit -m files');
    await writeOwnerFile(page, '/scratch/.npmrc', `${files['.npmrc']}fund=false\n`);
    await run("git add .npmrc && git commit -m 'one line'");
    await writeOwnerFile(page, '/scratch/.npmrc', '');
    await run('git stash push -m kept');
    await writeOwnerFile(page, '/scratch/log.cjs', LOG_PROGRAM);
    expect(await run('node log.cjs')).toBe(LOG_PROGRAM_OUTPUT);
  } finally {
    await closeOwner(page);
  }
});

// Real git serializes or refuses them (`.git/index.lock`); an `add` that answered 0 is never missing.
test('two processes that stage files in one repository lose none [fault: concurrent-same-key]', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'child-process-git-lock',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  const files = {
    'add.cjs': `
const { execFile } = require('node:child_process');
const [, , name] = process.argv;
const next = (i) => {
  if (i === 12) return;
  execFile('git', ['add', name + i], (error) => {
    if (error) throw error;
    next(i + 1);
  });
};
next(0);
`,
    'dies.cjs': `
const fs = require('node:fs');
for (let i = 0; i < 300; i++) fs.writeFileSync('many' + i, String(i));
require('node:child_process').spawn('git', ['add', '.']);
const objects = () => fs.readdirSync('.git/objects').length;
const before = objects();
setInterval(() => { if (objects() > before) process.exit(7); }, 1);
`,
    'race.cjs': `
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const run = promisify(execFile);
(async () => {
  for (const name of ['p', 'q']) for (let i = 0; i < 12; i++) fs.writeFileSync(name + i, name + i);
  await Promise.all(['p', 'q'].map((name) => run('node', ['add.cjs', name])));
  const { stdout } = await run('git', ['diff', '--cached', '--name-only']);
  console.log(String(stdout.split('\\n').filter((name) => /^[pq]/.test(name)).length));
})();
`,
  };
  try {
    for (const [name, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/race/${name}`, text);
    expect((await execLine(page, 'cd race && git init')).exit).toBe(0);
    const { exit, out } = await execLine(page, 'node race.cjs');
    expect(exit, out).toBe(0);
    expect(out.trim()).toBe('24');
    // A program that ends (Ctrl-C, exit) takes its git with it: the repository stays usable.
    expect((await execLine(page, 'node dies.cjs')).exit).toBe(7);
    const next = await execLine(page, 'git add p0 && git commit -m after');
    expect(next.exit, next.out).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
