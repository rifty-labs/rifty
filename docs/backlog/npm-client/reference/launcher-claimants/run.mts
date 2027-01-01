// What every form of `forms.mts` leaves, as JSON in `OUT`: `run.mts npm` or `run.mts rifty`. How to: `table.mjs`.
import { execFile } from 'node:child_process';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RegistryClient, install } from '../../../../../packages/npm-client/src/index.ts';
import { createMemoryFs } from '../../../../../packages/vfs/src/internal/index.ts';
import { extractNpm } from '../../../../../tests/browser-unit/fixtures/npm-express/oracle.ts';
import { type Form, manifestText, ownerIn, pool, serve } from './forms.mts';

if (!process.env.TMPDIR || !process.env.OUT) throw new Error('TMPDIR and OUT are not set');
/** `exit`: `ok`, `script` (one failed) or `refused`. `bin`: whose file the command runs; `seen`: the same, as the
 * scripts that call it find it. `top`: the packages of `node_modules`. */
interface Left {
  readonly exit: string;
  readonly bin: string | null;
  readonly seen: readonly (string | null)[];
  readonly top: readonly string[];
}
const { origin, close } = await serve();
const failure = (said: string) => (/command failed/.test(said) ? 'script' : 'refused');
const toNothing = (target: string) => `nothing: ${target}`;
/** With those of a scope. */
async function packages(names: (dir: string) => Promise<readonly string[]>): Promise<string[]> {
  const top = (await names('')).filter((name) => !name.startsWith('.'));
  const of = async (name: string) =>
    name.startsWith('@') ? (await names(name)).map((one) => `${name}/${one}`) : [name];
  return (await Promise.all(top.map(of))).flat().sort();
}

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
      // `npm uninstall` takes the names out of package.json itself.
      if (!step.uninstall) await writeFile(join(cwd, 'package.json'), manifestText(step));
      const line = step.uninstall ? ['uninstall', ...step.uninstall] : [step.ci ? 'ci' : 'install'];
      const command = [join(dir, 'package/bin/npm-cli.js'), ...line];
      const options = ['--no-audit', '--no-fund', '--fetch-retries=0'];
      const exit = await new Promise<string>((done) => {
        const at = { cwd, env, timeout: 120_000 };
        execFile(process.execPath, [...command, ...options], at, (error, stdout, stderr) => {
          if (error?.killed) throw error; // the time is up: no answer of npm's
          done(error ? failure(stdout + stderr) : 'ok');
        });
      });
      const lines = (await readFile(join(cwd, 'w.txt'), 'utf8').catch(() => '')).trim().split('\n');
      left.push({
        exit,
        bin: await readlink(join(cwd, 'node_modules/.bin', cmd)).then(
          (target) =>
            access(join(cwd, 'node_modules/.bin', target)).then(
              () => ownerIn(target),
              () => toNothing(target),
            ),
          () => null,
        ),
        seen: lines.filter(Boolean).map((line) => ownerIn(line.split(' ')[1] ?? '') || null),
        top: await packages((at) => readdir(join(cwd, 'node_modules', at)).catch(() => [])),
      });
    }
    await rm(cwd, { recursive: true });
    return left;
  };
}

async function rifty({ cmd, steps }: Form): Promise<Left[]> {
  const { vfs, fsSync } = createMemoryFs();
  await vfs.mkdir('/app', { recursive: true });
  const holder = async () => {
    const target = await vfs.readlink(`/app/node_modules/.bin/${cmd}`).catch(() => null);
    if (target === null) return null;
    return (await vfs.exists(join('/app/node_modules/.bin', target)))
      ? ownerIn(target)
      : toNothing(target);
  };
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
            code = at === null || at.startsWith('nothing') ? 127 : at === 'sass-embedded' ? 1 : 0;
          }
          return { code, signal: null, stdout: '', stderr: '' };
        },
      },
    }).then(
      () => 'ok',
      ({ message }: Error) => failure(message),
    );
    const top = await packages(async (at) => {
      const dir = join('/app/node_modules', at);
      return (await vfs.exists(dir)) ? (await vfs.readdir(dir)).map(({ name }) => name) : [];
    });
    left.push({ exit, bin: await holder(), seen, top });
  }
  return left;
}

console.warn = () => {}; // rifty's words about what it leaves out
const isNpm = process.argv[2] === 'npm';
const forms = await pool(4, isNpm ? await npm() : rifty);
close();
const of = isNpm ? 'npm 11.21.3' : process.env.BASE ? `rifty at ${process.env.BASE}` : 'rifty';
await writeFile(process.env.OUT, JSON.stringify({ of: `${of}, node ${process.version}`, forms }));
console.log(`${Object.keys(forms).length} forms`);
