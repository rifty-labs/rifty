import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Loader, build, transform } from 'esbuild';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { EXTRACTION_MAP } from './extraction-map.ts';

const PACKAGE_ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const REPO_ROOT = resolve(PACKAGE_ROOT, '../..');
const APP_SRC_ROOT = resolve(REPO_ROOT, 'apps/playground/src');
const PACKAGE_SRC_ROOT = resolve(PACKAGE_ROOT, 'src');

const EXPORTED_SOURCE_ENTRIES = [
  'src/index.ts',
  'src/workbench/playground.ts',
  'src/workers/workbench-owner-bootstrap.ts',
  'src/workers/kernel-worker-entry.ts',
  'src/workers/node-entry-bootstrap.ts',
  'src/workers/dev-server-child-bootstrap.ts',
  'src/workers/ts-lsp-worker-entry.ts',
  'src/workers/no-coi-toolchain-worker.ts',
  // ADR-0622: the no-COI parts' homes, internal entries a composition imports.
  'src/workers/no-coi-worker.ts',
  'src/workers/no-coi-owner-part.ts',
  'src/workers/no-coi-program-core.ts',
  'src/workers/no-coi-project-shell.ts',
  'src/workers/no-coi-project-command.ts',
  'src/workers/no-coi-toolchain-install.ts',
  'src/workers/no-coi-install-claims.ts',
  'src/workers/no-coi-twin-preparation.ts',
  'src/workers/no-coi-twins-absent.ts',
] as const;

// ADR-0437: independently built static carriers; not new package subpath exports.
const SUPPORT_ASSET_ENTRIES = [
  'src/support/support-worker.ts',
  'src/support/support-child.ts',
  'src/support/support-module.ts',
  'src/support/support-service-worker.ts',
] as const;

const EXPECTED_EXTERNAL_PACKAGES = [
  '@riftydev/git',
  '@riftydev/io',
  '@riftydev/kernel',
  '@riftydev/net',
  '@riftydev/npm-client',
  '@riftydev/runtime-js',
  '@riftydev/service-worker',
  '@riftydev/shadow-registry',
  '@riftydev/shell',
  '@riftydev/ts-language-service',
  '@riftydev/vfs',
  'brotli-compress', // ADR-0546: lazy host-side snapshot encoder.
  'semver',
] as const;

interface PackageManifest {
  readonly exports: Readonly<Record<string, string>>;
  readonly dependencies: Readonly<Record<string, string>>;
}

interface ModuleReference {
  readonly importer: string;
  readonly specifier: string;
}

interface ClosureAudit {
  readonly files: ReadonlySet<string>;
  readonly externalPackages: ReadonlySet<string>;
  readonly escapedEdges: readonly string[];
  readonly unresolvedEdges: readonly string[];
  readonly allReferences: readonly ModuleReference[];
  readonly importMetaEnvFiles: readonly string[];
}

function isProductionSource(path: string): boolean {
  if (path.endsWith('.d.ts')) return false;
  return (
    /\.(?:[cm]?[jt]sx?|json)$/u.test(path) &&
    !/[\\/]test-fixtures[\\/]/u.test(path) &&
    !/(?:\.(?:contract\.)?(?:fault\.)?test|\.test-fixture)\.[cm]?[jt]sx?$/u.test(path)
  );
}

function readManifest(): PackageManifest {
  return JSON.parse(readFileSync(resolve(PACKAGE_ROOT, 'package.json'), 'utf8')) as PackageManifest;
}

function packageName(specifier: string): string {
  if (specifier.startsWith('@')) return specifier.split('/').slice(0, 2).join('/');
  return specifier.split('/')[0] ?? specifier;
}

function moduleReferences(path: string, sourceText: string): readonly ModuleReference[] {
  const source = ts.createSourceFile(path, sourceText, ts.ScriptTarget.Latest, true);
  const references: ModuleReference[] = [];

  function visit(node: ts.Node): void {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      references.push({ importer: path, specifier: node.moduleSpecifier.text });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];
      if (node.arguments.length === 1 && argument !== undefined && ts.isStringLiteral(argument)) {
        references.push({ importer: path, specifier: argument.text });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return references;
}

function usesImportMetaEnv(path: string, sourceText: string): boolean {
  const source = ts.createSourceFile(path, sourceText, ts.ScriptTarget.Latest, true);
  let found = false;

  function isImportMeta(node: ts.Node): boolean {
    return (
      ts.isMetaProperty(node) &&
      node.keywordToken === ts.SyntaxKind.ImportKeyword &&
      node.name.text === 'meta'
    );
  }

  function visit(node: ts.Node): void {
    if (
      (ts.isPropertyAccessExpression(node) &&
        node.name.text === 'env' &&
        isImportMeta(node.expression)) ||
      (ts.isElementAccessExpression(node) &&
        node.argumentExpression !== undefined &&
        ts.isStringLiteral(node.argumentExpression) &&
        node.argumentExpression.text === 'env' &&
        isImportMeta(node.expression))
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return found;
}

function relativeSource(importer: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(importer), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.json`,
    resolve(base, 'index.ts'),
    resolve(base, 'index.tsx'),
    resolve(base, 'index.js'),
  ];
  return (
    candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? base
  );
}

function isOutsidePackage(path: string): boolean {
  const fromPackage = relative(PACKAGE_ROOT, path);
  return (
    fromPackage === '..' ||
    fromPackage.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) ||
    isAbsolute(fromPackage)
  );
}

function sourceClosure(entries: readonly string[]): ClosureAudit {
  const pending = [...entries];
  const files = new Set<string>();
  const externalPackages = new Set<string>();
  const escapedEdges: string[] = [];
  const unresolvedEdges: string[] = [];
  const allReferences: ModuleReference[] = [];
  const importMetaEnvFiles: string[] = [];

  while (pending.length > 0) {
    const path = pending.pop();
    if (path === undefined || files.has(path)) continue;
    files.add(path);
    const sourceText = readFileSync(path, 'utf8');
    if (usesImportMetaEnv(path, sourceText)) importMetaEnvFiles.push(relative(PACKAGE_ROOT, path));

    const references = moduleReferences(path, sourceText);
    allReferences.push(...references);
    for (const reference of references) {
      const dependency = relativeSource(path, reference.specifier);
      if (dependency === null) {
        externalPackages.add(packageName(reference.specifier));
        continue;
      }
      const edge = `${relative(PACKAGE_ROOT, path)} -> ${reference.specifier}`;
      if (isOutsidePackage(dependency)) {
        escapedEdges.push(edge);
      } else if (!existsSync(dependency) || !statSync(dependency).isFile()) {
        unresolvedEdges.push(edge);
      } else {
        pending.push(dependency);
      }
    }
  }

  return {
    files,
    externalPackages,
    escapedEdges: escapedEdges.sort(),
    unresolvedEdges: unresolvedEdges.sort(),
    allReferences,
    importMetaEnvFiles: importMetaEnvFiles.sort(),
  };
}

function productionFiles(root: string): readonly string[] {
  const pending = [root];
  const files: string[] = [];
  while (pending.length > 0) {
    const path = pending.pop();
    if (path === undefined) continue;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = resolve(path, entry.name);
      if (entry.isDirectory()) pending.push(child);
      else if (entry.isFile() && isProductionSource(child)) files.push(child);
    }
  }
  return files.sort();
}

function resolvedExportEntries(): readonly string[] {
  return Object.values(readManifest().exports).map((target) => resolve(PACKAGE_ROOT, target));
}

function resolvedBuildEntries(): readonly string[] {
  return [
    ...resolvedExportEntries(),
    ...SUPPORT_ASSET_ENTRIES.map((path) => resolve(PACKAGE_ROOT, path)),
  ];
}

function sourceLoader(path: string): Loader {
  switch (extname(path)) {
    case '.ts':
    case '.mts':
    case '.cts':
      return 'ts';
    case '.tsx':
      return 'tsx';
    case '.jsx':
      return 'jsx';
    case '.json':
      return 'json';
    default:
      return 'js';
  }
}

async function runtimeBearingSourcesOutsideBuild(): Promise<readonly string[]> {
  const manifest = readManifest();
  const result = await build({
    absWorkingDir: PACKAGE_ROOT,
    entryPoints: resolvedBuildEntries(),
    bundle: true,
    external: Object.keys(manifest.dependencies).flatMap((dependency) => [
      dependency,
      `${dependency}/*`,
    ]),
    format: 'esm',
    logLevel: 'silent',
    metafile: true,
    outdir: resolve(PACKAGE_ROOT, '.runtime-reachability-output'),
    platform: 'browser',
    target: 'es2022',
    treeShaking: true,
    write: false,
  });
  const runtimeInputs = new Set(
    Object.keys(result.metafile.inputs).map((path) => resolve(PACKAGE_ROOT, path)),
  );
  const outsideBuild = productionFiles(PACKAGE_SRC_ROOT).filter((path) => !runtimeInputs.has(path));
  const emitted = await Promise.all(
    outsideBuild.map(async (path) => ({
      path,
      code: (
        await transform(readFileSync(path, 'utf8'), {
          format: 'esm',
          loader: sourceLoader(path),
          target: 'es2022',
          treeShaking: true,
        })
      ).code,
    })),
  );
  return emitted
    .filter(({ code }) => code.trim().length > 0)
    .map(({ path }) => relative(PACKAGE_ROOT, path))
    .sort();
}

describe('@riftydev/workbench extraction boundary', () => {
  it('pins the retained 221-file move, including all 106 tests and three fixtures', () => {
    expect(EXTRACTION_MAP).toHaveLength(221);
    expect(new Set(EXTRACTION_MAP.map(([source]) => source)).size).toBe(221);
    expect(new Set(EXTRACTION_MAP.map(([, target]) => target)).size).toBe(221);
    expect(
      EXTRACTION_MAP.filter(([, target]) =>
        /(?:[\\/]test-fixtures[\\/]|(?:\.(?:contract\.)?(?:fault\.)?test|\.test-fixture)\.[cm]?[jt]sx?$)/u.test(
          target,
        ),
      ),
    ).toHaveLength(109);

    expect(
      EXTRACTION_MAP.filter(([source]) => existsSync(resolve(APP_SRC_ROOT, source))).map(
        ([source]) => source,
      ),
    ).toEqual([]);
    expect(
      EXTRACTION_MAP.filter(
        ([, target]) =>
          !existsSync(
            target === 'glue/npm-shell-command.test.ts'
              ? resolve(PACKAGE_ROOT, '../../tests/integration/npm-shell-command.test.ts')
              : resolve(PACKAGE_SRC_ROOT, target),
          ),
      ).map(([, target]) => target),
    ).toEqual([]);
  });

  it('resolves exactly the sealed package source entries', () => {
    const entries = resolvedExportEntries();
    expect(entries.map((path) => relative(PACKAGE_ROOT, path))).toEqual(EXPORTED_SOURCE_ENTRIES);
    expect(
      entries.filter((path) => !existsSync(path)).map((path) => relative(PACKAGE_ROOT, path)),
    ).toEqual([]);
    expect(entries.filter(isOutsidePackage)).toEqual([]);
  });

  it('contains the whole production closure with no unreachable implementation files', () => {
    const entries = resolvedBuildEntries();
    const closure = sourceClosure(entries);
    const packageProductionFiles = productionFiles(PACKAGE_SRC_ROOT);

    expect(closure.escapedEdges).toEqual([]);
    expect(closure.unresolvedEdges).toEqual([]);
    // 136 → 139 (2026-08-16, #256 first-open unit): file-size-ratchet splits
    // riding the delivery — owner-protocol-inspect.ts + owner-protocol-pty.ts
    // (owner-protocol.ts was pushed past 800) and
    // workbench-browser-owner-spawn.ts (browser owner sat at its exact pin).
    // 139 → 140 (2026-08-19, #255 silence deadline): same ratchet, same
    // reason — open-workbench.ts sat at its exact pin, so the one options
    // validation authority moved to internal/workbench-options.ts.
    // 140 → 141 (2026-08-19, #247 item 5): emnapi install policy.
    // 141 → 143 (2026-08-24, ADR-0362): PTY pending-authority file-size split
    // and the owner-only `.bin` path classifier.
    // 143 → 142 (2026-08-31, ADR-0371): delete the N=1 owner asset authority.
    // 142 → 143 (2026-09-01, ADR-0375): public no-COI toolchain Worker.
    // 143 → 145 (2026-09-01, ADR-0375): generic finalizer + bounded gap provenance.
    // 145 → 146 (PR #122): browser-project-runtime.ts owns kind dispatch.
    // 146 → 147 (ADR-0379): deep resident-entry admission authority.
    // 147 → 148 (PR #313): first-use no-COI install/activation module.
    // ADR-0384: seven package implementations now belong to registry.
    // ADR-0386: standard dependency snapshot tar codec.
    // ADR-0387: published dependency snapshot producer.
    // ADR-0394: snapshot overlay, claim reading and owner type/tree helpers.
    // ADR-0407: stored catalog schema/projection extracted without another state owner.
    // ADR-0392: shared claim guard, thin claim FS, install context and durable-equality adapter.
    // ADR-0412: source-only dependency snapshot preparation validation.
    // ADR-0414/0415: companion package policy and pure package-runtime tree composition.
    // ADR-0418: project policy view and invocation command composition.
    // ADR-0420: explicit no-COI snapshot application composition.
    // PR #299: targeted page reads extracted from the ratcheted owner module.
    // ADR-0432: native storage diagnosis shares the owner's existing publication point.
    // ADR-0437: three diagnostic modules and four separately emitted probe assets.
    // ADR-0445: one no-COI invocation scope shared by project command and runBin.
    // ADR-0487: package JSON/spec helpers split from the ratcheted npm command.
    // ADR-0531: guest layout module; legacy index parsing split from the
    // ratcheted playground project authority.
    // ADR-0543: dependency snapshot projection selects the target runtime tier.
    // 176 → 175 (ADR-0135 correction 2026-11-17): stamp-miss restore's dev-boot predicate removed.
    // 175 → 176 (ADR-0586 §Presets): first-install lockfile root check, shared by define and owner admission.
    // 176 → 177 (PR #651): one byte-exact base64 helper replaces three copies in glue.
    // 177 → 178: glue/brotli-in-turns.ts, the producer's Brotli in steps with a turn between.
    // 178 → 184: link realm, owner VFS view, tree-image links, no-COI recovery tree, glue VFS
    // entries (ADR-0596); workers/node-entry-main.ts — the program off the entry's top-level await
    // (ADR-0595).
    // 184 → 186 (ADR-0599): workers/project-revision-reach.ts (Files frame reach, helpers moved out
    // of the ratcheted workbench-project-vfs.ts), workers/scm-revision-reach.ts.
    // 186 → 187 (PR #842): workers/owner-page-ipc.ts, shared by kernel and owner bootstrap.
    // 187 → 188 (ADR-0612): workers/npm-image.ts, loaded by the opted-in no-COI owner.
    // 188 → 189 (ADR-0615): glue/sqlite-owner.ts owns SQLite handles across Workers.
    // 189 → 190 (ADR-0615): glue/sqlite-files.ts maps SQLite paths to the owner.
    // 190 → 191: workers/no-coi-install-claims.ts, what only an install fetches.
    // 191 → 193: workers/no-coi-child-entry.ts, the child's own graph behind the shared Worker entry;
    // workers/no-coi-project-shell.ts, the shell that graph and the owner's share.
    // 193 → 195 (ADR-0614): no-COI twin preparation in the owner and rules shared with children.
    // 195 → 196 (ADR-0618): workers/node-entry-sh.ts, a sh file's process before its exec'd node.
    // 196 → 197 (ADR-0620): workers/no-coi-owner-program.ts, what the no-COI owner fetches beside opening.
    // 197 → 198: workers/no-coi-saved-toolchain.ts, a saved open and runBin without the installer.
    // 198 → 201 (ADR-0622): workers/no-coi-owner-core.ts and no-coi-program-core.ts, the no-COI owner
    // and its program without their lists; workers/no-coi-owner-composition.ts, what they run with.
    // 201 → 203: glue/pty-run-result.ts (a run's result and unread bytes, out of the ratcheted
    // pty-client.ts), workbench/project-terminal-deferred.ts (out of project-terminal.ts, ≤ 800).
    // 203 → 204: workers/no-coi-net.ts, net as a value the no-COI program module lists.
    // 204 → 205 (ADR-0624): glue/npm-script-env.ts, the env the built-in npm gives a script.
    // 205 → 206 (ADR-0628): workers/guest-vfs-mirror.ts, the metadata mirror a guest realm adopts.
    // 206 → 207 (ADR-0628): workers/owner-npm-image.ts, the npm image mount and its mirror publisher.
    // 207 → 206 (ADR-0592): workbench/internal/vite-project-policy.ts gone, one re-export was left in it.
    // 206 → 207 (ADR-0635): workbench/internal/deferred.ts, out of the ratcheted workbench-browser-owner.ts.
    // 207 → 209 (ADR-0631): workers/owner-esm-transform-store.ts, the project's ESM transform store;
    // workers/guest-esm-transform-store.ts, a direct guest realm's client.
    // 209 → 210: glue/npm-ignore-scripts.ts, npm's `--ignore-scripts` flag.
    // 210 → 212: glue/npm-log.ts, npm's `loglevel`; glue/npm-config.ts, where the environment and `.npmrc` set it.
    // 212 → 213: glue/npm-uninstall.ts, what `npm uninstall` takes out of package.json.
    // 213 → 214: glue/npm-script-arguments.ts, the words of `npm run <script>`, out of the ratcheted npm-shell-command.ts.
    // 214 → 220 (ADR-0650): glue/npm-route.ts and npm-names.ts, who answers an npm command;
    // glue/npm-image-mode.ts; glue/npm-scripts.ts, out of npm-shell-command.ts so that a guest's npm
    // loads no installer; workers/npm-process.ts and npm-process-run.ts, npm as a guest process.
    // 220 → 221 (ADR-0650): workers/npm-install-route.ts, an install a program starts, both ends.
    // 221 → 228 (ADR-0649): glue/npm-install-scripts.ts, how packages' scripts start and npm's
    // `allowScripts`; workers/no-coi-command-installs.ts, no-coi-install-turns.ts and npm-script-child.ts,
    // the no-COI owner's; glue/install-in-script.ts, what the owner's start graph needs of them;
    // glue/connected-registry.ts, what a script is told of it; glue/npm-entry.ts, npm's paths and names
    // without its code; glue/npm-script-env.ts became npm-lifecycle.ts, npm-ignore-scripts.ts went into npm-config.ts;
    // glue/install-stamp-contract.ts, the install stamp's contract.
    // 228 → 230: glue/npm-install-report.ts, what an install tells the terminal, out of npm-shell-command.ts;
    // workers/owner-package-inputs.ts, the project's own files, out of owner-package-state.ts.
    // 230 → 231: glue/shell-processes.ts, the terminal's jobs in the project's process table.
    // 231 → 232 (ADR-0666): workers/owner-child-commands.ts, the owner's child commands (out of
    // workbench-owner-runtime.ts, ≤ 800).
    // 232 → 234 (ADR-0651): glue/foreground-programs.ts, the programs a terminal's keys signal;
    // workbench/project-terminal-port.ts, out of project-terminal.ts (≤ 800).
    // 234 → 235: workers/no-coi-served-ports.ts, the previews of the no-COI owner's ports.
    // 235 → 237: workers/install-window.ts, what passes a running install;
    // glue/install-beside-others.ts, an install that lets the project's other programs go on.
    // 237 → 238 (ADR-0645): workers/owner-epoch.ts, out of owner-vfs-authority.ts (≤ 800 lines).
    // 238 → 239 (ADR-0548): workers/owner-end.ts, the owner's end outlives the Workers it ended.
    // 239 → 241 (ADR-0667): workers/maybe-sync.ts, work that answers now or later;
    // workers/package-acquisition-support.ts, out of the ratcheted package-acquisition-authority.ts.
    // 241 → 242 (ADR-0667): workers/admission-gate.ts, out of workbench-project-vfs.ts (≤ 800).
    // 242 → 243 (ADR-0622 row 7): workers/no-coi-twin-detection.ts, the trigger test a launch without
    // a prepared twin and twin preparation's absence share.
    // 243 → 242: workers/no-coi-served-ports.ts went, every bound port answers the other realms.
    // 242 → 246 (ADR-0685): glue/npm-config/, npm's own reading of its settings (loader, bundle);
    // glue/npm-registries.ts and npm-config-get.ts; workers/opened-project-npm.ts, those of an
    // opened project; glue/connected-registry.ts went into the loader.
    // 246 → 247 (ADR-0695): workers/owner-package-restore.ts, saved and deferred install recovery.
    // 247 → 248: workers/install-claim-time.ts, one place that keeps the time of node_modules around
    // the install stamp for both of its writers.
    // 248 → 249: workers/no-coi-owner-close.ts, the Worker's close signal, out of no-coi-owner-core.ts (≤ 800).
    // 249 → 251: glue/npm-npx.ts, the environment of a local npx, loaded by its first call;
    // glue/npm-commands.ts, what every start loads of it, out of npm-entry.ts (which npm-npx.ts reads).
    // 251 → 252: workers/no-coi-worker.ts, the no-COI dispatch out of the stock entry (ADR-0622).
    // 252 → 254 (ADR-0622): workers/no-coi-twins-absent.ts, twin preparation's absence out
    // of a test fixture; workers/no-coi-owner-part.ts, the owner core's entry with its types.
    // 254 → 255: workers/readonly-mount.ts, the read-only files over the store: bash alone or beside the
    // npm image (out of npm-image.ts).
    // 255 → 256: workers/twin-save.ts, whether the disk kept a twin's cache: the no-COI install context's.
    // 256 → 257 (ADR-0697): workers/no-coi-owner-stop.ts, the owner's turn at the page's stop.
    // 257 → 258: workers/guest-namespace-errors.ts, the owner's errors in the guest's names, out of
    // project-terminal-namespace.ts (≤ 800).
    // 258 → 259: glue/project-git.ts, one git over a project, with HOME, for the panel and the first commit.
    expect(packageProductionFiles).toHaveLength(259);
    expect([...closure.files].sort()).toEqual(packageProductionFiles);
  });

  it('does not retain runtime-bearing source outside published library and probe asset build entries', async () => {
    expect(await runtimeBearingSourcesOutsideBuild()).toEqual([]);
  });

  it('imports only declared lower packages and no App, bundler query, env, Solid, or Monaco code', () => {
    const closure = sourceClosure(resolvedExportEntries());
    const references = closure.allReferences;

    expect([...closure.externalPackages].sort()).toEqual(EXPECTED_EXTERNAL_PACKAGES);
    expect(Object.keys(readManifest().dependencies).sort()).toEqual(EXPECTED_EXTERNAL_PACKAGES);
    expect(
      references
        .filter(
          ({ specifier }) =>
            specifier.includes('apps/playground') || specifier.startsWith('@riftydev/playground'),
        )
        .map(({ importer, specifier }) => `${relative(PACKAGE_ROOT, importer)} -> ${specifier}`),
    ).toEqual([]);
    expect(references.filter(({ specifier }) => specifier.includes('?'))).toEqual([]);
    expect(closure.importMetaEnvFiles).toEqual([]);
    expect(
      references.filter(({ specifier }) => {
        const dependency = packageName(specifier);
        return dependency === 'solid-js' || dependency === 'monaco-editor';
      }),
    ).toEqual([]);
  });
});
