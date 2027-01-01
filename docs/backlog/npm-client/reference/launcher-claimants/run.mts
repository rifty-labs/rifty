// What every form of `forms.mts` leaves, as JSON in `OUT`: `run.mts npm` or `run.mts rifty`. How to: `table.mjs`.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RegistryClient, install } from '../../../../../packages/npm-client/src/index.ts';
import { createMemoryFs } from '../../../../../packages/vfs/src/internal/index.ts';
import { extractNpm } from '../../../../../tests/browser-unit/fixtures/npm-express/oracle.ts';
import { type Form, manifestText, ownerIn, pool, serve } from './forms.mts';

if (!process.env.TMPDIR || !process.env.OUT) throw new Error('TMPDIR and OUT are not set');
/** `bin`: whose file the command runs; `seen`: the same, as the scripts that call it find it. */
interface Left {
  readonly exit: string;
  readonly bin: string | null;
  readonly seen: readonly (string | null)[];
  readonly top: readonly string[];
}
const { origin, close } = await serve();
const visible = (names: readonly string[]) => names.filter((name) => !name.startsWith('.')).sort();

async function npm(): Promise<(form: Form) => Promise<Left[]>> {
  const dir = await mkdtemp(join(tmpdir(), 'launcher-claimants-'));
  process.on('exit', () => console.log(`npm ran in ${dir}`));
  extractNpm(dir);
  for (const config of ['user', 'global']) await writeFile(join(dir, config), '');
  let projects = 0;
  return async ({ cmd, steps }) => {
    const cwd = join(dir, `p${projects++}`);
    await mkdir(cwd);
    const env = {
      ...{ PATH: process.env.PATH, HOME: dir, npm_config_registry: origin },
      npm_config_cache: join(cwd, '.npm'),
      npm_config_userconfig: join(dir, 'user'),
      npm_config_globalconfig: join(dir, 'global'),
      npm_config_update_notifier: 'false',
    };
    const left: Left[] = [];
    for (const step of steps) {
      if (step.ci) await rm(join(cwd, 'node_modules'), { recursive: true, force: true });
      await rm(join(cwd, 'w.txt'), { force: true });
      await writeFile(join(cwd, 'package.json'), manifestText(step));
      const command = [join(dir, 'package/bin/npm-cli.js'), step.ci ? 'ci' : 'install'];
      const options = ['--no-audit', '--no-fund', '--fetch-retries=0'];
      const exit = await new Promise<string>((done) => {
        const at = { cwd, env, timeout: 120_000 };
        execFile(process.execPath, [...command, ...options], at, (error, stdout, stderr) => {
          const said = stdout + stderr;
          const why = /command failed/.test(said) ? 'script' : said.slice(0, 200);
          done(error ? `FAIL ${error.code ?? error.signal} ${why}` : 'ok');
        });
      });
      const lines = (await readFile(join(cwd, 'w.txt'), 'utf8').catch(() => '')).trim().split('\n');
      left.push({
        exit,
        bin: await readlink(join(cwd, 'node_modules/.bin', cmd)).then(ownerIn, () => null),
        seen: lines.filter(Boolean).map((line) => ownerIn(line.split(' ')[1] ?? '') || null),
        top: visible(await readdir(join(cwd, 'node_modules')).catch(() => [])),
      });
    }
    await rm(cwd, { recursive: true });
    return left;
  };
}

async function rifty({ cmd, steps }: Form): Promise<Left[]> {
  const { vfs, fsSync } = createMemoryFs();
  await vfs.mkdir('/app', { recursive: true });
  const holder = () => vfs.readlink(`/app/node_modules/.bin/${cmd}`).then(ownerIn, () => null);
  const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  const left: Left[] = [];
  for (const step of steps) {
    const seen: (string | null)[] = [];
    if (step.ci) await vfs.rm('/app/node_modules', { recursive: true, force: true });
    await vfs.writeFile('/app/package.json', manifestText(step));
    const exit = await install({
      ...{ vfs, cwd: '/app', registry, onSubstitution: () => {}, onWarning: () => {} },
      ...(step.ci && { frozenLockfile: true }),
      ...(step.uninstall && { uninstall: step.uninstall }),
      scripts: {
        rename: async (from, to) => fsSync.renameSync(from, to),
        remove: (path) => vfs.rm(path, { recursive: true, force: true }),
        async run({ command }) {
          let code = command === 'false' ? 1 : 0;
          if (command.endsWith('--version')) {
            const at = await holder();
            seen.push(at);
            // 127: no command; the bin of `sass-embedded` is the declared refusal `sass-embedded.cli`.
            code = at === null ? 127 : at === 'sass-embedded' ? 1 : 0;
          }
          return { code, signal: null, stdout: '', stderr: '' };
        },
      },
    }).then(
      () => 'ok',
      ({ message }: Error) =>
        `FAIL ${/command failed/.test(message) ? 'script' : message.slice(0, 200)}`,
    );
    const names = (await vfs.exists('/app/node_modules'))
      ? await vfs.readdir('/app/node_modules')
      : [];
    left.push({ exit, bin: await holder(), seen, top: visible(names.map(({ name }) => name)) });
  }
  return left;
}

console.warn = () => {}; // rifty's words about what it leaves out
const out = await pool(4, process.argv[2] === 'npm' ? await npm() : rifty);
close();
await writeFile(process.env.OUT, JSON.stringify(out));
console.log(`${Object.keys(out).length} forms`);
