/** `node --run`: Node's `src/node_task_runner.cc`. No preload, env file or program of this process runs. */

export interface ScriptTools {
  readonly process: {
    readonly argv: readonly string[];
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly stderr: { write(text: string): unknown };
    exitCode?: unknown;
    cwd(): string;
  };
  readonly fs: {
    readFileSync(path: string, encoding: 'utf8'): string;
    realpathSync(path: string): string;
    statSync(
      path: string,
      options: { throwIfNoEntry: false },
    ): { isDirectory(): boolean } | undefined;
  };
  spawn(
    file: string,
    args: readonly string[],
    options: { cwd: string; env: Record<string, string | undefined>; stdio: 'inherit' },
  ): { on(event: 'exit', listener: (code: number | null) => void): unknown };
}

interface PackageJson {
  readonly directory: string;
  readonly text: string;
  /** Each directory's `node_modules/.bin` on the way up, `:` after each. */
  readonly path: string;
}

/** The nearest with a text; never the root's. */
function findPackageJson({ fs }: ScriptTools, cwd: string): PackageJson | undefined {
  let [found, path] = [undefined as { directory: string; text: string } | undefined, ''];
  for (let directory = cwd; directory !== '/' && directory !== ''; ) {
    const bin = `${directory}/node_modules/.bin`;
    if (fs.statSync(bin, { throwIfNoEntry: false })?.isDirectory()) path += `${bin}:`;
    if (!found) {
      let text = '';
      try {
        text = fs.readFileSync(`${directory}/package.json`, 'utf8');
      } catch {
        // The next one up.
      }
      if (text) found = { directory, text };
    }
    directory = directory.slice(0, directory.lastIndexOf('/'));
  }
  return found && { ...found, path };
}

/** Node's, which leaves a lone `'` open: the shell says so. */
export function escapeShell(input: string): string {
  if (input === '') return "''";
  if (!/[[\t\n\r "#$&'()*;<>?\\`|~\]]/u.test(input)) return input;
  return `'${input.replaceAll("'", "\\'")}'`
    .replace(/^(?:'')+(?!$)/u, '')
    .replaceAll("\\'''", "\\'");
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The command of the script `name`, or what Node says instead. */
function commandOf(text: string, path: string, name: string): { command: string } | string {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/u, ''));
  } catch {
    return `Can't parse ${path}\n`;
  }
  if (!isRecord(json)) return `Root value unexpected not an object for ${path}\n\n`;
  const { scripts } = json;
  if (!Object.hasOwn(json, 'scripts') || !isRecord(scripts))
    return `Can't find "scripts" field in ${path}\n`;
  if (!Object.hasOwn(scripts, name)) {
    const listed = Object.entries(scripts).flatMap(([key, value]) =>
      typeof value === 'string' ? [`  ${key}: ${value}\n`] : [],
    );
    return `Missing script: "${name}" for ${path}\n\nAvailable scripts are:\n${listed.join('')}`;
  }
  const command = scripts[name];
  return typeof command === 'string'
    ? { command }
    : `Script "${name}" is unexpectedly not a string for ${path}\n\n`;
}

/** `argv` has the script's arguments behind a `--` (`classifyNodeInvocation`). */
export function runScript(tools: ScriptTools, name: string): void {
  const { process } = tools;
  // Node's is the directory itself, not the link the program came by.
  const cwd = tools.fs.realpathSync(process.cwd());
  const found = findPackageJson(tools, cwd);
  const path = `${found?.directory}/package.json`;
  const script = found
    ? commandOf(found.text, path, name)
    : `Can't find package.json for directory ${cwd}\n`;
  if (!found || typeof script === 'string') {
    process.stderr.write(script as string);
    process.exitCode = 1;
    return;
  }
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env))
    env[key] = key.toLowerCase() === 'path' ? found.path + value : value;
  env.NODE_RUN_SCRIPT_NAME = name;
  env.NODE_RUN_PACKAGE_JSON_PATH = path;
  const command = [script.command, ...process.argv.slice(2).map(escapeShell)].join(' ');
  tools
    .spawn('/bin/sh', ['-c', command], { cwd: found.directory, env, stdio: 'inherit' })
    // Node tells that it failed, not how; the end by a signal is no failure to it.
    .on('exit', (code) => {
      process.exitCode = code ? 1 : 0;
    });
}
