/** npm 11.21.3 and rifty's npm over the same files and one local registry: what each leaves. */
import { execFile } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RegistryClient, computeIntegrity } from '@riftydev/npm-client';
import { type ProcessExit, Shell } from '@riftydev/shell';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { registerBuiltins } from '../../../packages/io/src/index.ts';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { createInstallStampAuthority } from '../../../packages/workbench/src/glue/install-stamp-authority.ts';
import { createTestNpmPackageAcquisitionAuthority } from '../../../packages/workbench/src/glue/npm-shell-command.test-fixture.ts';
import { createNpmShellCommand } from '../../../packages/workbench/src/glue/npm-shell-command.ts';
import { runNestedShellCommand } from '../../../packages/workbench/src/glue/run-nested-shell-command.ts';
import { createInstallClaimFs } from '../../../packages/workbench/src/workers/install-claim-fs.ts';
import { extractNpm } from '../../browser-unit/fixtures/npm-express/oracle.ts';

// As every worker entry does.
registerBuiltins([baseBuiltins]);

/** package.json fields by name and version; `latest` is the last one. */
export type Published = Readonly<Record<string, Readonly<Record<string, object>>>>;

export type Files = Readonly<Record<string, string>>;
export interface Outcome {
  readonly code: number;
  readonly output: string;
  /** The project's own files. */
  readonly own: Files;
  /** Below node_modules; of a launcher only that it is there. */
  readonly installed: Files;
  /** `node_modules/.package-lock.json`. */
  readonly record: Record<string, unknown> | null;
  /** Of each launcher in `.bin`, the package it runs. */
  readonly commands: Files;
}
export type Run = (files: Files, line: string) => Promise<Outcome>;
/** One that stays from command to command. */
export interface Project {
  write(files: Files): Promise<void>;
  run(line: string): Promise<Outcome>;
  /** When `path` and all below it were written. */
  date(path: string, at: Date): Promise<void>;
  /** A link at `path`, in place of what is there. */
  link(target: string, path: string): Promise<void>;
}
export interface NpmProject extends Project {
  /** Remembers the project; the result puts it back. */
  keep(): Promise<() => Promise<void>>;
}
export interface RiftyProject extends Project {
  /** Goes on in another session, over what this one has stored. */
  reopen(): Promise<void>;
}
const LAUNCHED = /\.\.\/((?:@[^/]+\/)?[^/]+)\//;

function outcome(code: number, output: string, files: Files, commands: Files): Outcome {
  const own: Record<string, string> = {};
  const installed: Record<string, string> = {};
  for (const [path, text] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!path.startsWith('node_modules/')) own[path] = text;
    else if (path.includes('/.bin/')) installed[path] = '';
    else if (!/^node_modules\/\.(?:package-lock|rifty-install-stamp)\.json$/.test(path))
      installed[path] = text;
  }
  const record = files['node_modules/.package-lock.json'];
  return { code, output, own, installed, record: record ? JSON.parse(record) : null, commands };
}

export interface NpmBesideRifty {
  readonly origin: string;
  /** `urls` gets the names whose metadata npm asks for. */
  npmAsking(urls: string[]): Run;
  readonly npm: Run;
  npmProject(urls?: string[]): Promise<NpmProject>;
  /** `urls` gets what rifty asks the registry for. */
  riftyOn(runtimeTier: 'coi' | 'no-coi', urls?: string[]): Run;
  riftyProject(runtimeTier: 'coi' | 'no-coi', urls?: string[]): Promise<RiftyProject>;
  close(): Promise<void>;
}

/** `archives`, by `name@version`, are served as they are; null: the tarball is gone. `needsKey`: the
 * paths that need a key, and what they answer without one. */
export async function npmBesideRifty(
  published: Published,
  archives: Readonly<Record<string, Uint8Array | null>> = {},
  needsKey: Readonly<Record<string, number>> = {},
): Promise<NpmBesideRifty> {
  const tarballs = new Map<string, Uint8Array>();
  const packuments = new Map<string, object>();
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/').slice(1);
    const refused = request.headers.authorization ? undefined : needsKey[path];
    if (refused) return response.writeHead(refused).end('{}');
    const tarball = tarballs.get(path);
    if (tarball) return response.end(tarball);
    const found = packuments.get(path);
    return response.writeHead(found ? 200 : 404).end(JSON.stringify(found ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no registry address');
  const origin = `http://127.0.0.1:${address.port}`;
  for (const [name, publishedVersions] of Object.entries(published)) {
    const versions: Record<string, object> = {};
    for (const [version, fields] of Object.entries(publishedVersions)) {
      const manifest = { name, version, ...fields };
      const archive = archives[`${name}@${version}`];
      const bytes = archive ?? (await tarballOf(manifest));
      const path = `${name}/-/${version}.tgz`;
      if (archive !== null) tarballs.set(path, bytes);
      const integrity = await computeIntegrity(bytes);
      versions[version] = {
        ...manifest,
        bundled: undefined,
        dist: { tarball: `${origin}/${path}`, integrity },
      };
    }
    const latest = Object.keys(publishedVersions).at(-1);
    packuments.set(name, { name, 'dist-tags': { latest }, versions });
  }
  const scratch = await mkdtemp(join(tmpdir(), 'rifty-npm-ci-'));
  // Not the host's: the npm in Node 24.16.0 is 11.13.0.
  extractNpm(scratch);
  await mkdir(join(scratch, 'bin'));
  await symlink('../package/bin/npm-cli.js', join(scratch, 'bin/npm'));

  const npmProject = async (urls: string[] = []): Promise<NpmProject> => {
    const cwd = await mkdtemp(join(scratch, 'app-'));
    const write = async (files: Files) => {
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(cwd, path)), { recursive: true });
        await writeFile(join(cwd, path), text);
      }
    };
    const run = async (line: string) => {
      const env = {
        PATH: `${join(scratch, 'bin')}:${process.env.PATH}`,
        HOME: scratch,
        npm_config_registry: origin,
        npm_config_cache: join(scratch, 'cache'),
        npm_config_logs_dir: `${cwd}-logs`,
        npm_config_update_notifier: 'false',
        npm_config_fetch_retries: '0',
        npm_config_audit: 'false',
        npm_config_fund: 'false',
      };
      const [code, output] = await new Promise<[number, string]>((resolve) => {
        execFile('/bin/sh', ['-c', line], { cwd, env, timeout: 30_000 }, (error, stdout, stderr) =>
          resolve([error ? Number(error.code ?? Number.NaN) : 0, `${stdout}${stderr}`]),
        );
      });
      const after: Record<string, string> = {};
      const commands: Record<string, string> = {};
      for (const entry of await readdir(cwd, { recursive: true, withFileTypes: true })) {
        if (entry.isDirectory()) continue;
        const path = join(entry.parentPath, entry.name);
        // A command may be a link to nothing.
        const at = path.slice(cwd.length + 1);
        after[at] = await readFile(path, 'utf8').catch(() => '');
        if (!entry.isSymbolicLink()) continue;
        const target = await readlink(path);
        if (at.includes('/.bin/')) commands[at] = LAUNCHED.exec(target)?.[1] ?? '?';
        after[at] = `-> ${target}`;
      }
      for (const log of await readdir(`${cwd}-logs`)) {
        const text = await readFile(join(`${cwd}-logs`, log), 'utf8');
        for (const [, url] of text.matchAll(/ http (?:fetch|cache) (?:GET \d+ )?(\S+)/g))
          if (url!.startsWith(origin) && !url!.includes('/-/'))
            urls.push(decodeURIComponent(url!.slice(origin.length + 1)));
      }
      return outcome(code, output, after, commands);
    };
    const keep = async () => {
      const kept = `${cwd}-kept`;
      await rm(kept, { recursive: true, force: true });
      await cp(cwd, kept, { recursive: true, verbatimSymlinks: true });
      return async () => {
        await rm(cwd, { recursive: true });
        await rename(kept, cwd);
      };
    };
    const date = async (path: string, at: Date) => {
      const top = join(cwd, path);
      for (const below of ['', ...(await readdir(top, { recursive: true }))])
        await utimes(join(top, below), at, at);
    };
    const link = async (target: string, path: string) => {
      await rm(join(cwd, path), { recursive: true, force: true });
      await symlink(target, join(cwd, path));
    };
    return { write, run, date, link, keep };
  };
  const npmAsking =
    (urls: string[]): Run =>
    async (files, line) => {
      const project = await npmProject(urls);
      await project.write(files);
      return await project.run(line);
    };

  const riftyProject = async (
    runtimeTier: 'coi' | 'no-coi',
    urls: string[] = [],
  ): Promise<RiftyProject> => {
    const open = async (stored: { files: Files; links: Files } = { files: {}, links: {} }) => {
      const memory = createMemoryFs();
      // As the product's: a path goes through links.
      const fileSystem = new LinkResolvingFsSync(memory.fsSync);
      const vfs = new LinkResolvingVfs(memory.vfs, fileSystem);
      await vfs.mkdir('/project', { recursive: true });
      const write = async (files: Files) => {
        for (const [path, text] of Object.entries(files)) {
          await vfs.mkdir(dirname(`/project/${path}`), { recursive: true });
          await vfs.writeFile(`/project/${path}`, text);
        }
      };
      await write(stored.files);
      for (const [path, text] of Object.entries(stored.links)) {
        await vfs.mkdir(dirname(`/project/${path}`), { recursive: true });
        await vfs.symlink(text, `/project/${path}`);
      }
      const deps = {
        vfs,
        runtimeTier,
        registry: new RegistryClient({
          baseUrl: origin,
          maxRetries: 0,
          fetch: (url, init) => {
            urls.push(decodeURIComponent(String(url).slice(origin.length + 1)));
            return fetch(url, init);
          },
        }),
        runScript: (
          _name: string,
          command: string,
          ctx: Parameters<typeof runNestedShellCommand>[2],
        ) =>
          runNestedShellCommand(
            new Shell({ cwd: ctx.cwd, env: ctx.env, fileSystem }),
            command,
            ctx,
          ),
        packageScripts: {
          run: async (
            command: string,
            at: { cwd: string; env: Readonly<Record<string, string>> },
          ) => {
            const shell = new Shell({ cwd: at.cwd, env: { ...at.env }, fileSystem, shName: 'sh' });
            const { exitCode: code, stdout, stderr } = await shell.run(command);
            return { code, signal: null, stdout, stderr } as ProcessExit & {
              stdout: string;
              stderr: string;
            };
          },
          rename: async (from: string, to: string) => fileSystem.renameSync(from, to),
          remove: (path: string) => vfs.rm(path, { recursive: true, force: true }),
          toGuestPath: (path: string) => path,
        },
      };
      // As in the owner's worker.
      const { fs: fsSync, claims: claimIo } = createInstallClaimFs(fileSystem);
      const packageAcquisitionAuthority = createTestNpmPackageAcquisitionAuthority(deps, {
        stamps: createInstallStampAuthority({ vfs, fsSync, claimIo }),
      });
      const shell = new Shell({ cwd: '/project', fileSystem });
      shell.registerCommand('npm', createNpmShellCommand({ ...deps, packageAcquisitionAuthority }));
      const read = async () => {
        const files: Record<string, string> = {};
        const links: Record<string, string> = {};
        const walk = async (at: string): Promise<void> => {
          for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(`/project/${at}`)) {
            if (isDirectory) await walk(`${at}${name}/`);
            else if (isSymbolicLink)
              links[`${at}${name}`] = await vfs.readlink(`/project/${at}${name}`);
            else files[`${at}${name}`] = await vfs.readFileText(`/project/${at}${name}`);
          }
        };
        await walk('');
        return { files, links };
      };
      const run = async (line: string) => {
        const { exitCode, stdout, stderr } = await shell.run(line);
        await packageAcquisitionAuthority.quiesce();
        const { files, links } = await read();
        const commands = Object.entries(links)
          .filter(([path]) => path.includes('/.bin/'))
          .map(([path, target]) => [path, LAUNCHED.exec(target)?.[1] ?? '?']);
        const shown = Object.entries(links).map(([path, target]) => [path, `-> ${target}`]);
        return outcome(
          exitCode,
          `${stdout}${stderr}`,
          { ...files, ...Object.fromEntries(shown) },
          Object.fromEntries(commands),
        );
      };
      const date = async (path: string, at: Date): Promise<void> => {
        const top = `/project/${path}`;
        if ((await vfs.stat(top)).isDirectory)
          for (const { name } of await vfs.readdir(top)) await date(`${path}/${name}`, at);
        await vfs.utimes(top, +at, +at);
      };
      const link = async (target: string, path: string) => {
        await vfs.rm(`/project/${path}`, { recursive: true, force: true });
        await vfs.symlink(target, `/project/${path}`);
      };
      return { write, read, run, date, link };
    };
    let session = await open();
    return {
      write: (files) => session.write(files),
      run: (line) => session.run(line),
      date: (path, at) => session.date(path, at),
      link: (target, path) => session.link(target, path),
      async reopen() {
        session = await open(await session.read());
      },
    };
  };
  const riftyOn =
    (runtimeTier: 'coi' | 'no-coi', urls: string[] = []): Run =>
    async (files, line) => {
      const project = await riftyProject(runtimeTier, urls);
      await project.write(files);
      return await project.run(line);
    };

  return {
    ...{ origin, npmAsking, npm: npmAsking([]), npmProject, riftyOn, riftyProject },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(scratch, { recursive: true, force: true });
    },
  };
}

type Bundled = Readonly<Record<string, object & { readonly bundled?: Bundled }>>;
type Manifest = Readonly<Record<string, unknown>> & {
  readonly bundleDependencies?: readonly string[];
};

/** What is bundled is `<name>@1.0.0` with the fields `bundled` has for it; theirs is inside it. */
export function tarballOf({ bundled, ...manifest }: Manifest): Promise<Uint8Array> {
  const files: Record<string, string> = {
    'package.json': JSON.stringify(manifest),
    'index.js': `// ${manifest.version}\n`,
  };
  const add = (dir: string, names: readonly string[], all: Bundled = {}) => {
    for (const name of names) {
      const { bundled: within, ...fields } = all[name] ?? {};
      const inside = { name, version: '1.0.0', ...fields };
      files[`${dir}node_modules/${name}/package.json`] = JSON.stringify(inside);
      add(`${dir}node_modules/${name}/`, Object.keys(within ?? {}), within);
    }
  };
  add('', manifest.bundleDependencies ?? [], bundled as Bundled);
  const members = Object.entries(files).flatMap(([file, text]) => {
    const body = new TextEncoder().encode(text);
    return [buildHeader(`package/${file}`, body.length), padToBlock(body)];
  });
  return gzip(concat(...members, TAR_TRAILER));
}
