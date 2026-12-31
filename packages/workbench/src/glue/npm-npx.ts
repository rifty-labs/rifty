import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { matchesGlob, relative, resolve } from '@riftydev/runtime-js/builtins/path';
import type { ShellOptions } from '@riftydev/shell';
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { type NpmSettings, npmSettings } from './npm-config.ts';
import { lifecycleEnv, npmCommandEnv } from './npm-lifecycle.ts';
import { npmLog, validateLogLevel } from './npm-log.ts';
import { quoteShellWord } from './npm-script-arguments.ts';
import {
  type NpmProject,
  checkSettings,
  includesWorkspace,
  npmProject,
  npmWorkspaceDeclaration,
  otherPackages,
  readManifestFile,
} from './npm-scripts.ts';

/** npm exec runs in the caller's directory, or the member's root in a workspace.
 * Package variables and .npmrc come from the local prefix in either case. Packages a setting
 * chooses are npm's own exec's, as those of `-w`: the setting is the answer. */
export const localNpxContext: NonNullable<ShellOptions['npxContext']> = async (
  vfs,
  ctx,
  bin,
  binDir,
  noInstall,
) => {
  let project: NpmProject | undefined;
  const config = await npmSettings(vfs, {
    cwd: ctx.cwd,
    env: ctx.env,
    args: noInstall ? ['exec', '--no-yes'] : ['exec'],
    async findPrefix() {
      project = await npmProject(vfs, ctx.cwd);
      return project.prefix;
    },
  }).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'EWORKSPACESCONFIG'))
      throw error;
    ctx.stderr.write(`Exit prior to config file resolving\ncause\n${error.cause}\n`);
    return 1 as const;
  });
  if (config === 1) return config;
  const member = project?.member;
  const cwd = member ?? ctx.cwd;
  const chosenBy = otherPackages({ config, isMember: member !== undefined });
  if (chosenBy) {
    // Where npm finds none, or cannot read them, it is npm that says so.
    const chosen = await chosenPackages(vfs, config, member, ctx.cwd).catch(() => []);
    if (chosen.length !== 1 || chosen[0] !== cwd) return chosenBy;
  }
  if (bin === undefined) return { cwd, env: ctx.env };
  try {
    validateLogLevel(config);
  } catch {
    // No level at which npm can print the error.
    return 1;
  }
  const given = { ...ctx, config, calledFrom: ctx.cwd };
  checkSettings(given, npmLog(given));
  // The bin runs without a shell: any of sh's kin would start the same program.
  const shell = config.get('script-shell');
  if (shell && !/^(?:\/(?:usr\/)?bin\/)?(?:ba|da)?sh$/.test(String(shell)))
    throw new NotImplementedError('npm.exec.script-shell', String(shell));
  const env = lifecycleEnv(npmCommandEnv(config.env, 'exec', !!(member || chosenBy)), {
    event: 'npx',
    command: quoteShellWord(bin, true),
    path: cwd,
    // npm 11.21.3 still starts a local bin with absent or malformed package.json.
    manifest:
      project?.manifest ?? (await readManifestFile(vfs, config.localPrefix).catch(() => ({}))),
    binDir,
  });
  // dash drops environment entries it cannot import as variables, bash passes them on.
  if (!/bash$/.test(String(shell)))
    for (const key of Object.keys(env)) if (!/^[A-Za-z_]\w*$/.test(key)) delete env[key];
  return { cwd, env };
};

/** The directories npm starts in, once in each: `lib/utils/get-workspaces.js` of npm 11.21.3. */
async function chosenPackages(
  vfs: Vfs,
  config: NpmSettings,
  member: string | undefined,
  cwd: string,
): Promise<string[]> {
  if (config.get('workspaces') === false) return [];
  const root = config.localPrefix;
  const { name, workspaces } = await readManifestFile(vfs, root);
  const named = config.get('workspace') as readonly string[];
  const words = named.length === 0 && member ? [member] : named;
  // By name, as npm: one of the root's name takes its place.
  const chosen = new Map<unknown, string>();
  if (config.get('include-workspace-root')) chosen.set(name, root);
  for (const [own, path] of await members(vfs, root, workspaces)) {
    const at = relative(cwd, path);
    const isNamed = (word: string) =>
      word === own ||
      resolve(cwd, word) === path ||
      [relative(root, resolve(cwd, word)), word].some((dir) =>
        minimatch(word.startsWith('./') ? `./${at}` : at, `${dir}/*`),
      );
    if (words.length === 0 || words.some(isNamed)) chosen.set(own, path);
  }
  return [...chosen.values()];
}

/** `matchesGlob`, and a leading `!` says every other. */
const minimatch = (path: string, pattern: string): boolean =>
  pattern.startsWith('!') ? !minimatch(path, pattern.slice(1)) : matchesGlob(path, pattern);

/** `@npmcli/map-workspaces`: each directory with a package.json that `workspaces` names, by its name. */
async function members(vfs: Vfs, root: string, workspaces: unknown): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!workspaces) return found;
  const patterns = npmWorkspaceDeclaration(workspaces);
  const depth = patterns.some((pattern) => pattern.includes('**'))
    ? Number.POSITIVE_INFINITY
    : Math.max(...patterns.map((pattern) => pattern.split(/[\\/]/).length));
  const visit = async (at: string, level: number): Promise<void> => {
    const dir = joinPath(root, at);
    if (includesWorkspace(at, patterns) && (await vfs.exists(joinPath(dir, 'package.json')))) {
      const { name } = await readManifestFile(vfs, dir);
      const own = name ? String(name) : (/\/(@[^/]*\/[^/]+|[^/]+)$/.exec(dir)?.[1] ?? dir);
      if (found.has(own)) throw new Error(`two workspaces named ${own}`);
      found.set(own, dir);
    }
    if (level === depth) return;
    for (const entry of await vfs.readdir(dir)) {
      const below = at === '.' ? entry.name : `${at}/${entry.name}`;
      // As glob: `**` goes through no link.
      const isDirectory =
        entry.isDirectory ||
        (entry.isSymbolicLink &&
          depth !== Number.POSITIVE_INFINITY &&
          (await vfs.stat(joinPath(root, below)).catch(() => entry)).isDirectory);
      if (isDirectory && entry.name !== 'node_modules') await visit(below, level + 1);
    }
  };
  await visit('.', 0);
  return found;
}
