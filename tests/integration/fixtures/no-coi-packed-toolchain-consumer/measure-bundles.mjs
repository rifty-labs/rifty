import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build, version } from 'esbuild';

const root = dirname(fileURLToPath(import.meta.url));

export async function measureClientBundles({ injectLeaks = false } = {}) {
  const rows = [];
  const runtimeSources = new Map();
  /** Whether a packed runtime-js file was built from the source with this path suffix. */
  async function isBuiltFrom(input, suffix) {
    if (!input.includes('/@riftydev/runtime-js/dist/') || !input.endsWith('.js')) return false;
    if (!runtimeSources.has(input)) {
      const map = JSON.parse(await readFile(resolve(root, `${input}.map`), 'utf8'));
      runtimeSources.set(input, map.sources);
    }
    return runtimeSources.get(input).some((source) => source.endsWith(suffix));
  }
  async function isCompilerInput(input) {
    return (
      input.endsWith('/typescript/lib/typescript.js') ||
      (await isBuiltFrom(input, '/module-loader/generated/typescript-browser.js'))
    );
  }
  async function isQuickjsInput(input) {
    return (
      /\/node_modules\/(?:quickjs-emscripten-core|@jitl\/quickjs-[^/]+)\//u.test(`/${input}`) ||
      (await isBuiltFrom(input, '/builtins/vm/membrane.ts'))
    );
  }
  /** The shell with its commands, and git; not `child_process`'s program lookup, which boot needs. */
  async function isShellInput(input) {
    if (input.includes('/@riftydev/git/') || input.includes('/isomorphic-git/')) return true;
    if (!input.includes('/@riftydev/shell/dist/') || !input.endsWith('.js')) return false;
    const map = JSON.parse(await readFile(resolve(root, `${input}.map`), 'utf8'));
    return map.sources.some((source) => /\/src\/(?:shell\.ts|commands\/)/u.test(source));
  }
  /**
   * The installer: in npm-client every source but what reads an installed tree (`src/installed.ts`'s
   * closure; a new file is the installer's until listed here); the install op's own glue.
   */
  const INSTALLED_TREE =
    /\/src\/(?:dep-snapshot-envelope|tarball-integrity|semver|npm-alias|overrides|lockfile-lookup|package-bin|internal\/shadow\/(?:planner|registry-projection|schema-one-identity|admission|runtime-tier))\.ts$/u;
  const INSTALLER = {
    'npm-client': (source) => !INSTALLED_TREE.test(source),
    workbench: (source) =>
      /\/src\/(?:glue\/registry-fetch|workers\/no-coi-toolchain-install)\.ts$/u.test(source),
  };
  async function isInstallerInput(input) {
    const owner = /\/@riftydev\/(npm-client|workbench)\/dist\/.*\.js$/u.exec(input)?.[1];
    if (owner === undefined) return false;
    const map = JSON.parse(await readFile(resolve(root, `${input}.map`), 'utf8'));
    return map.sources.some(INSTALLER[owner]);
  }
  /** First-use parts of an install, by the source that carries each. */
  const PARTS = {
    claims: /\/src\/glue\/(?:install-stamp-authority|install-mirror-vfs)\.ts$/u,
    npmCommand: /\/src\/glue\/npm-shell-command\.ts$/u,
    twinPreparation:
      /\/src\/(?:workers\/no-coi-twin-(?:preparation|rules)|runtime\/twin-triggers)\.ts$/u,
    twinHook: /\/src\/module-loader\/twin-substitution\.ts$/u,
  };
  async function partsOf(input) {
    if (`/${input}`.includes('/node_modules/semver/')) return ['semver'];
    if (!/\/@riftydev\/(?:workbench|runtime-js|shadow-registry)\/dist\/.*\.js$/u.test(input))
      return [];
    const map = JSON.parse(await readFile(resolve(root, `${input}.map`), 'utf8'));
    return Object.keys(PARTS).filter((part) =>
      map.sources.some((source) => PARTS[part].test(source)),
    );
  }
  let leakedCompiler;
  if (injectLeaks) {
    const directory = 'node_modules/@riftydev/runtime-js/dist';
    for (const name of await readdir(resolve(root, directory))) {
      const input = `${directory}/${name}`;
      if (await isCompilerInput(input)) leakedCompiler = input;
    }
    if (!leakedCompiler) throw new Error('Missing packed browser compiler for leak calibration');
  }
  for (const [name, contents] of Object.entries({
    toolchainHost: "export { spawnToolchainRuntime } from '@riftydev/runtime-js/internal'",
    ioProbe:
      "export { Buffer, EventEmitter, Stream, Readable, Writable, Duplex, Transform, PassThrough } from '@riftydev/io'",
    runtimeHost: "export { spawnRuntime } from '@riftydev/runtime-js'",
    main: "export { createSandbox } from '@riftydev/sdk'",
    sw: "import '@riftydev/service-worker/sw'",
    generic: "import '@riftydev/runtime-js/worker'",
    toolchain: "import '@riftydev/workbench/no-coi-toolchain-worker'",
    eval: "import './src/compiler-probe.ts'",
  })) {
    const result = await build({
      absWorkingDir: root,
      stdin: {
        contents:
          contents +
          (injectLeaks && ['main', 'sw'].includes(name)
            ? "; import * as leakedIo from '@riftydev/io'; globalThis.__budgetLeak = leakedIo;"
            : injectLeaks && ['generic', 'toolchain'].includes(name)
              ? `; import * as leakedTs from './${leakedCompiler}'; globalThis.__budgetLeak = leakedTs;`
              : ''),
        resolveDir: root,
      },
      outdir: resolve(root, 'measure', name),
      bundle: true,
      splitting: true,
      minify: true,
      format: 'esm',
      platform: 'browser',
      target: 'chrome148',
      metafile: true,
      write: false,
    });
    const outputs = new Map(result.outputFiles.map((file) => [file.path, file.contents]));
    const entry = Object.entries(result.metafile.outputs).find(
      ([, output]) => output.entryPoint === '<stdin>',
    )?.[0];
    if (entry === undefined) throw new Error(`Missing ${name} entry output`);
    const outputsOf = (pattern) =>
      Object.entries(result.metafile.outputs)
        .filter(([, output]) => pattern.test(output.entryPoint ?? ''))
        .map(([path]) => path);
    const closure = (roots) => {
      const reached = new Set();
      const pending = [...roots];
      while (pending.length > 0) {
        const path = pending.pop();
        if (reached.has(path)) continue;
        reached.add(path);
        const output = result.metafile.outputs[path];
        if (output === undefined) throw new Error(`Unresolved output edge: ${path}`);
        pending.push(
          ...output.imports
            .filter((edge) => !edge.external && edge.kind !== 'dynamic-import')
            .map((edge) => edge.path),
        );
      }
      return reached;
    };
    const roots = [entry];
    // The owner's import() runs before toolchain-ready: boot, not first-use code.
    if (name === 'toolchain') {
      roots.push(...outputsOf(/\/@riftydev\/workbench\/dist\/no-coi-toolchain-owner-/u));
      if (roots.length !== 2) throw new Error('Missing toolchain owner boot output');
    }
    const eager = closure(roots);
    const sum = (paths) => {
      let min = 0;
      let gzip = 0;
      for (const path of paths) {
        const bytes = outputs.get(resolve(root, path));
        if (bytes === undefined) throw new Error(`Missing emitted bytes: ${path}`);
        min += bytes.length;
        gzip += gzipSync(bytes).length;
      }
      return { min, gzip };
    };
    const servedPath = (path) => `/${relative(root, resolve(root, path)).replaceAll('\\', '/')}`;
    // What the owner fetches beside opening, ready never awaits: the runner and the child's module.
    let runner = null;
    if (name === 'toolchain') {
      const program = outputsOf(
        /\/@riftydev\/workbench\/dist\/no-coi-(?:owner-program|child-entry)-/u,
      );
      if (program.length !== 2) throw new Error('Missing toolchain program or child output');
      const paths = [...closure(program)].filter((path) => !eager.has(path));
      runner = { ...sum(paths), eager: paths.map((path) => servedPath(path)) };
    }
    // The snapshot route after ready: apply, a saved open, runBin with its twin preparation.
    // Static imports only: what twin preparation loads on a twin trigger is not here.
    let snapshotRoute = null;
    if (name === 'toolchain') {
      const route = outputsOf(
        /\/@riftydev\/workbench\/dist\/no-coi-(?:snapshot-application|saved-toolchain|twin-preparation)-/u,
      );
      if (route.length !== 3) throw new Error('Missing toolchain snapshot route outputs');
      snapshotRoute = [...closure(route)].map((path) => servedPath(path));
    }
    let min = 0;
    let gzip = 0;
    const inputs = {};
    for (const path of eager) {
      const bytes = outputs.get(resolve(root, path));
      if (bytes === undefined) throw new Error(`Missing emitted bytes: ${path}`);
      min += bytes.length;
      gzip += gzipSync(bytes).length;
      for (const [input, info] of Object.entries(result.metafile.outputs[path].inputs)) {
        inputs[input] = (inputs[input] ?? 0) + info.bytesInOutput;
      }
    }
    const outputsHolding = async (isWanted) => {
      const wanted = new Set();
      for (const input of Object.keys(result.metafile.inputs)) {
        if (await isWanted(input)) wanted.add(input);
      }
      return Object.entries(result.metafile.outputs)
        .filter(([, output]) =>
          Object.entries(output.inputs).some(
            ([input, info]) => wanted.has(input) && info.bytesInOutput > 0,
          ),
        )
        .map(([path]) => servedPath(path));
    };
    const compiler = await outputsHolding(isCompilerInput);
    const installer = await outputsHolding(isInstallerInput);
    const quickjs = await outputsHolding(isQuickjsInput);
    if (['generic', 'toolchain', 'eval'].includes(name) && compiler.length === 0) {
      throw new Error(`${name}: compiler provenance missing from packed source maps`);
    }
    if (['generic', 'toolchain'].includes(name) && quickjs.length === 0) {
      throw new Error(`${name}: QuickJS provenance missing from packed source maps`);
    }
    const compilerLoads = {};
    for (const [operation, stem] of [
      ['eval', 'node-eval-typescript'],
      ['preload', 'tsconfig-paths'],
    ]) {
      const entry = Object.entries(result.metafile.outputs).find(([, output]) =>
        output.entryPoint?.includes(`/@riftydev/runtime-js/dist/${stem}-`),
      );
      if (entry) compilerLoads[operation] = servedPath(entry[0]);
      else if (name === 'eval') throw new Error(`Missing ${operation} lazy compiler entry`);
    }
    const backendEntry = Object.entries(result.metafile.outputs).find(
      ([, output]) =>
        output.entryPoint === 'node_modules/@riftydev/vfs/dist/index.js' ||
        /node_modules\/@riftydev\/sdk\/dist\/default-vfs-[^/]+\.js$/.test(output.entryPoint ?? ''),
    );
    const installSourceInputs = new Set();
    for (const input of Object.keys(result.metafile.inputs)) {
      let install =
        input.includes('/@riftydev/npm-client/') ||
        input.includes('/@riftydev/shadow-registry/') ||
        input.endsWith('/shadow-substitution-catalog.json');
      if (input.includes('/@riftydev/workbench/dist/') && input.endsWith('.js')) {
        const map = JSON.parse(await readFile(resolve(root, `${input}.map`), 'utf8'));
        install ||= map.sources.some((source) => source.endsWith('/generated/esbuild-runtime.js'));
      }
      if (install) installSourceInputs.add(input);
    }
    const install = Object.entries(result.metafile.outputs)
      .filter(([, output]) =>
        Object.entries(output.inputs).some(
          ([input, info]) => installSourceInputs.has(input) && info.bytesInOutput > 0,
        ),
      )
      .map(([path]) => servedPath(path));
    const entryOf = (prefix) =>
      Object.entries(result.metafile.outputs).find(([, output]) =>
        output.entryPoint?.includes(`/@riftydev/workbench/dist/${prefix}-`),
      );
    const installEntry = entryOf('no-coi-toolchain-install');
    const savedEntry = entryOf('no-coi-saved-toolchain');
    if (name === 'toolchain' && install.length === 0)
      throw new Error('Missing install machinery provenance');
    const shellInputs = new Set();
    for (const input of Object.keys(result.metafile.inputs)) {
      if (await isShellInput(input)) shellInputs.add(input);
    }
    const shell = Object.entries(result.metafile.outputs)
      .filter(([, output]) =>
        Object.entries(output.inputs).some(
          ([input, info]) => shellInputs.has(input) && info.bytesInOutput > 0,
        ),
      )
      .map(([path]) => servedPath(path));
    if (name === 'toolchain' && shell.length === 0)
      throw new Error('Missing shell and git provenance');
    const measured = { claims: [], npmCommand: [], semver: [], twinHook: [], twinPreparation: [] };
    const inputParts = new Map();
    for (const input of Object.keys(result.metafile.inputs))
      inputParts.set(input, await partsOf(input));
    for (const [path, output] of Object.entries(result.metafile.outputs))
      for (const part of Object.keys(measured))
        if (
          Object.entries(output.inputs).some(
            ([input, info]) => info.bytesInOutput > 0 && inputParts.get(input)?.includes(part),
          )
        )
          measured[part].push(servedPath(path));
    const { twinPreparation, ...parts } = measured;
    if (
      name === 'toolchain' &&
      ['claims', 'npmCommand', 'semver'].some((part) => !parts[part].length)
    )
      throw new Error('Missing provenance of the install parts');
    rows.push({
      install,
      installer,
      snapshotRoute,
      twinPreparation,
      parts,
      installLoad: installEntry ? servedPath(installEntry[0]) : null,
      savedLoad: savedEntry ? servedPath(savedEntry[0]) : null,
      shell,
      name,
      min,
      gzip,
      inputs,
      runner,
      entry: servedPath(entry),
      eager: [...eager].map(servedPath),
      compiler,
      compilerLoads,
      quickjs,
      backendLoad: backendEntry ? servedPath(backendEntry[0]) : null,
    });
    for (const file of result.outputFiles) {
      await mkdir(dirname(file.path), { recursive: true });
      await writeFile(file.path, file.contents);
    }
    await writeFile(
      resolve(root, 'measure', name, 'metafile.json'),
      JSON.stringify(result.metafile, null, 2),
    );
  }
  const report = { node: process.version, esbuild: version, rows };
  await writeFile(resolve(root, 'measure', 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}
