#!/usr/bin/env node
/**
 * esbuild carrier deletion ratchet and emitted-output inventory.
 *
 * Browser parity proves the registry adapter. This finite inventory proves the
 * retired vendored-WASI and Pattern-2 asset carriers cannot remain or return,
 * and that the published Workbench worker graphs stay whitespace-minified.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { supportAssets } from '../publishing/build-support-assets.mjs';

export const RETIRED_ESBUILD_PATHS = Object.freeze([
  'packages/npm-client/src/internal/shadow/manager.ts',
  'packages/npm-client/src/internal/shadow/port.ts',
  'packages/npm-client/src/internal/shadow/source.ts',
  'packages/workbench/src/workers/owner-shadow-assets.ts',
  'tests/integration/esbuild-wasi-transform.test.ts',
  'tools/shadow-registry/scripts/fetch-esbuild-wasi.mjs',
  'tools/shadow-registry/src/esbuild-binding.ts',
  'tools/shadow-registry/src/esbuild-transform.test.ts',
  'tools/shadow-registry/src/esbuild-transform.ts',
  'tools/shadow-registry/vendor/esbuild-wasi-preview1/esbuild.wasm',
]);

export const RETIRED_ESBUILD_REFERENCES = Object.freeze([
  'KernelEntryCapabilityPorts',
  'OriginExclusiveShadowAssetManager',
  'PackageTreeShadowAssetBoundary',
  'SHADOW_ASSET_PORT_CAPABILITY',
  'ShadowAssetPlan',
  'ShadowAssetPortServer',
  'ShadowAssetReadySet',
  'ShadowAssetStorageClass',
  'ShadowAssetVfsDurability',
  'ShadowRuntimeAsset',
  '@riftydev/shadow-registry/esbuild-binding',
  '@riftydev/shadow-registry/esbuild-transform',
  'capabilityPorts',
  'consumeKernelEntryCapabilityPorts',
  'createMemoryShadowAssetStorage',
  'createOriginExclusiveShadowAssetManager',
  'createRegistryShadowAssetSource',
  'createShadowAssetPortClient',
  'createVfsShadowAssetStorage',
  'ESBUILD_WASM_VENDOR_PATH',
  'loadVendoredEsbuildWasm',
  'probeBrowserShadowAssetStorageClass',
  'shadowAssetPlanForInstallResult',
  'shadowAssets',
  'fetch-esbuild-wasi.mjs',
]);

export const ALLOWED_SHADOW_PRODUCTION_SOURCES = Object.freeze([
  'packages/npm-client/src/internal/shadow/admission.ts',
  'packages/npm-client/src/internal/shadow/index.ts',
  'packages/npm-client/src/internal/shadow/install-result.ts',
  'packages/npm-client/src/internal/shadow/planner.ts',
  'packages/npm-client/src/internal/shadow/registry-projection.ts',
  'packages/npm-client/src/internal/shadow/runtime-tier.ts',
  'packages/npm-client/src/internal/shadow/schema-one-identity.ts',
  'packages/npm-client/src/internal/shadow/substitution.ts',
]);

export const ALLOWED_COORDINATION_SOURCES = Object.freeze([
  // ADR-0437: disposable browser probes, never runtime asset distribution.
  'packages/workbench/src/support/check-sandbox-support.ts',
  'packages/workbench/src/support/support-child.ts',
  'packages/workbench/src/support/support-worker.ts',
  'packages/workbench/src/support/types.ts',
  'packages/workbench/src/glue/vfs-snapshot-port.ts',
  'packages/workbench/src/workbench/service-worker-control.ts',
  'tools/shadow-registry/src/runtime/generated/esbuild-runtime.js',
  'packages/workbench/src/workers/no-coi-owner-core.ts',
  // A MessageChannel per turn, posted and read in the same realm: a yield between Brotli steps
  // (ADR-0546), carries no asset or message across realms.
  'packages/workbench/src/glue/brotli-in-turns.ts',
  // Inspected owner updates on the existing kernel IPC port. No runtime asset distribution.
  'packages/workbench/src/workers/owner-page-ipc.ts',
]);

const SELF = new Set([
  'tools/checks/esbuild-legacy-retirement.mjs',
  'tools/checks/esbuild-legacy-retirement.test.ts',
  'packages/kernel/tests/entry-bootstrap-public-surface.test.ts',
]);

const DIST_ROOTS = Object.freeze([
  'packages/workbench/dist',
  'packages/npm-client/dist',
  'tools/shadow-registry/dist',
]);
const PUBLISHED_PACKAGE_ROOTS = Object.freeze([
  'packages/workbench',
  'packages/npm-client',
  'tools/shadow-registry',
]);
const EXPECTED_PACKAGE_FILES = Object.freeze(['dist', 'CHANGELOG.md']);
const GENERATED_CLIENT_SHA256 = '861f57235acf3609ee15d0a8d7ac9529166d72ce866e8f15a6658722ec70573d';
const MAX_PUBLISHED_OUTPUT_BYTES = 2_000_000;
// ADR-0391: exact existing compiler/runtime assets; never a directory-wide waiver.
const WORKBENCH_ASSET_ROOT = 'packages/workbench/dist/assets/';
const WORKBENCH_COMPILER_OUTPUTS = Object.freeze({
  'chunk-WY3NFZHN.js': {
    bytes: 3_606_865,
    sha256: '51903e4cddfb11cda7c71774429066a1fd7d2a2d693184a1be3e26d5396f621a',
  },
  // Pinned without its leading sibling-chunk imports (`compilerOutputPin`).
  'typescript-worker.js': {
    bytes: 6_785_960,
    sha256: '69c5e89bdf70183fe20433232493799df9a8d2cae65bc0035344cc68a1c4c2c6',
    siblingImports: true,
  },
});
const WORKBENCH_BINARY_OUTPUTS = Object.freeze({
  // ADR-0612: the published gzip bytes. The Worker separately verifies the decoded image.
  'npm-11.21.3.bin': {
    bytes: 3_002_493,
    sha256: '44b52d72c5d0d68bd84bb63739ac39f562613178a75433337e0d76ee12effde7',
  },
  // ADR-0630: the generated file, as `check:node-crypto-drift` pins it.
  'node-crypto.wasm': JSON.parse(
    readFileSync(
      new URL('../../packages/runtime-js/src/node-crypto/generated/sources.json', import.meta.url),
      'utf8',
    ),
  ).wasm,
  'quickjs.wasm': {
    bytes: 503_134,
    sha256: '105c3bed22d457e43e3d1c3c1c6959fda62a8fe06f0fc8a985303c3a2be72232',
  },
  'sql-wasm.wasm': {
    bytes: 660_071,
    sha256: '257fcb1466b017a8d86dbd75ba980da4f2f02e5b11f21f5887b580f5149b033b',
  },
});
const CJS_MODULE_LEXER_WASM_SHA256 =
  'b40099ca01477f581bd752acc8ed6d25c14b0e8beb9a00e0dc1744a2b041a104';
// ADR-0573, runtime-js/src/zlib-engine/generated/sources.json (wasm).
const ZLIB_WASM_SHA256 = 'f40cd936d18de6b3358cb4d6aef55988551eab4f27598281870b5a18d8f509a6';
// Start once per run, including on a long unadmitted literal.
const LARGE_BASE64_RUN = /(?:^|[^A-Za-z0-9+/])[A-Za-z0-9+/]{1000000,}={0,2}/u;
const COORDINATION_SOURCE =
  /\b(?:BroadcastChannel|MessageChannel|MessagePort|SharedWorker|WebSocket|WebTransport|postMessage)\b/u;
const RETIRED_BUNDLE_TOKENS = Object.freeze([
  'ShadowAssetPlan',
  'capabilityPorts',
  'createOriginExclusiveShadowAssetManager',
  'createShadowAssetPortClient',
  'requiredSetDigest',
  'rifty.shadow-assets.ready/v1',
]);

function trackedFiles(root) {
  return execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter(Boolean);
}

export function evaluateEsbuildLegacyRetirement(
  root,
  files = trackedFiles(root),
  {
    pathExists = (path) => existsSync(`${root}/${path}`),
    readTracked = (path) => readFileSync(`${root}/${path}`, 'utf8'),
  } = {},
) {
  const violations = [];
  for (const path of RETIRED_ESBUILD_PATHS) {
    if (pathExists(path)) violations.push(`${path}: retired path still exists`);
  }
  for (const path of files) {
    if (
      SELF.has(path) ||
      path.startsWith('docs/') ||
      path === 'CHANGELOG.md' ||
      path.endsWith('/CHANGELOG.md') ||
      !/\.(?:[cm]?[jt]s|[jt]sx|json)$/u.test(path)
    ) {
      continue;
    }
    let source;
    try {
      source = readTracked(path);
    } catch {
      continue;
    }
    for (const reference of RETIRED_ESBUILD_REFERENCES) {
      if (source.includes(reference)) {
        violations.push(`${path}: retired reference ${JSON.stringify(reference)}`);
      }
    }
    if (
      path.startsWith('packages/npm-client/src/internal/shadow/') &&
      path.endsWith('.ts') &&
      !path.includes('.test.') &&
      !path.includes('/fixtures/') &&
      !ALLOWED_SHADOW_PRODUCTION_SOURCES.includes(path)
    ) {
      violations.push(`${path}: unapproved shadow production source`);
    }
    if (
      (path.startsWith('packages/workbench/src/') ||
        path.startsWith('packages/npm-client/src/') ||
        path.startsWith('tools/shadow-registry/src/')) &&
      !path.includes('.test.') &&
      !path.includes('/_test-fixtures/') &&
      COORDINATION_SOURCE.test(source) &&
      !ALLOWED_COORDINATION_SOURCES.includes(path)
    ) {
      violations.push(`${path}: coordination source is outside the exact allowed inventory`);
    }
  }
  return violations;
}

export function evaluateEsbuildPackagePacklists(
  root,
  readManifest = (path) => JSON.parse(readFileSync(`${root}/${path}`, 'utf8')),
) {
  const violations = [];
  for (const packageRoot of PUBLISHED_PACKAGE_ROOTS) {
    const manifestPath = `${packageRoot}/package.json`;
    let manifest;
    try {
      manifest = readManifest(manifestPath);
    } catch {
      violations.push(`${manifestPath}: package manifest is unreadable`);
      continue;
    }
    if (JSON.stringify(manifest.files) !== JSON.stringify(EXPECTED_PACKAGE_FILES)) {
      violations.push(
        `${manifestPath}: packed files must be exactly ${JSON.stringify(EXPECTED_PACKAGE_FILES)}`,
      );
    }
  }
  return violations;
}

function outputFiles(root) {
  const files = [];
  const walk = (relative) => {
    for (const name of readdirSync(`${root}/${relative}`)) {
      const path = `${relative}/${name}`;
      if (statSync(`${root}/${path}`).isDirectory()) walk(path);
      else files.push(path);
    }
  };
  for (const relative of DIST_ROOTS) {
    if (!existsSync(`${root}/${relative}`)) return null;
    walk(relative);
  }
  return files;
}

// ADR-0391 §Corrections 2026-11-24: runtime edits rename, add or drop the worker's
// leading sibling-chunk imports and rename hashed sibling specifiers; nothing else.
// esbuild's whitespace-minified import forms (dist/assets since 2026-12-23), alias included.
const BINDING = '[A-Za-z_$][\\w$]*(?: as [A-Za-z_$][\\w$]*)?';
const SIBLING_CHUNK_IMPORT = new RegExp(
  `import(?:\\{${BINDING}(?:,${BINDING})*\\}from)?"\\./(chunk-[A-Z0-9]{8}\\.js)";`,
  'y',
);
const HASHED_SIBLING = /"\.\/([a-z][a-z-]*-)([A-Z0-9]{8})\.js"/gu;
// 3× the largest header of 249 built workers and 15 main builds (630–682 bytes).
const HEADER_MAX_BYTES = 2_048;

/**
 * Pin of an exempt compiler output (ADR-0391): whole bytes, or — given the built
 * sibling names — the output without its leading esbuild-form imports of built
 * sibling chunks, built sibling hashes zeroed (length kept). The caller bounds
 * the unpinned header: raw size − pinned size ≤ HEADER_MAX_BYTES.
 */
export function compilerOutputPin(bytes, siblings = null) {
  let pinned = bytes;
  if (siblings !== null) {
    const text = bytes.toString('latin1');
    let start = 0;
    SIBLING_CHUNK_IMPORT.lastIndex = 0;
    for (let match = SIBLING_CHUNK_IMPORT.exec(text); match !== null && siblings.has(match[1]); ) {
      start = SIBLING_CHUNK_IMPORT.lastIndex;
      match = SIBLING_CHUNK_IMPORT.exec(text);
    }
    const body = text
      .slice(start)
      .replace(HASHED_SIBLING, (literal, name, hash) =>
        siblings.has(`${name}${hash}.js`) ? `"./${name}00000000.js"` : literal,
      );
    pinned = Buffer.from(body, 'latin1');
  }
  return { bytes: pinned.byteLength, sha256: createHash('sha256').update(pinned).digest('hex') };
}

export function evaluateEsbuildBundleInventory(
  root,
  files = outputFiles(root),
  readOutput = (path) => readFileSync(`${root}/${path}`),
  compilerOutputs = WORKBENCH_COMPILER_OUTPUTS,
) {
  if (files === null) return ['build outputs missing; run pnpm build:libs'];
  const violations = [];
  const generatedClients = [];
  const siblings = new Set(
    files
      .filter((path) => path.startsWith(WORKBENCH_ASSET_ROOT))
      .map((path) => path.slice(WORKBENCH_ASSET_ROOT.length)),
  );
  for (const path of files) {
    const bytes = readOutput(path);
    const assetName = path.startsWith(WORKBENCH_ASSET_ROOT)
      ? path.slice(WORKBENCH_ASSET_ROOT.length)
      : null;
    const digest = createHash('sha256').update(bytes).digest('hex');
    const binary = assetName === null ? undefined : WORKBENCH_BINARY_OUTPUTS[assetName];
    if (binary) {
      if (binary.bytes === bytes.byteLength && binary.sha256 === digest) continue;
      violations.push(`${path}: binary asset fingerprint mismatch`);
    }
    if (path.endsWith('.wasm')) violations.push(`${path}: runtime wasm shipped in package output`);
    // Only the pinned compiler outputs may exceed 2 MB among the remaining files.
    const compiler = assetName === null ? undefined : compilerOutputs[assetName];
    const pin =
      compiler === undefined
        ? undefined
        : compilerOutputPin(bytes, compiler.siblingImports === true ? siblings : null);
    const header = pin === undefined ? 0 : bytes.byteLength - pin.bytes;
    if (
      bytes.byteLength > MAX_PUBLISHED_OUTPUT_BYTES &&
      (pin === undefined || compiler.bytes !== pin.bytes || compiler.sha256 !== pin.sha256)
    ) {
      // A pin over an unadmitted header line would re-pin on every chunk change.
      if (
        compiler?.siblingImports === true &&
        bytes.toString('latin1', header, header + 6) === 'import'
      ) {
        violations.push(
          `${path}: leading import not in the admitted form (esbuild's, of a built chunk) — do not re-pin; extend the form or fix the build (ADR-0391)`,
        );
      } else {
        const actual = pin === undefined ? '' : ` (compiler pin now ${JSON.stringify(pin)})`;
        violations.push(
          `${path}: published output exceeds the exact 2 MB carrier ceiling${actual}`,
        );
      }
    }
    if (header > HEADER_MAX_BYTES) {
      violations.push(
        `${path}: leading sibling imports are ${header} bytes, over the ${HEADER_MAX_BYTES}-byte header ceiling (ADR-0391)`,
      );
    }
    const rawText = bytes.toString('utf8');
    const text =
      assetName !== null && path.endsWith('.js')
        ? rawText.replace(/AGFzbQ[A-Za-z0-9+/]*={0,2}/gu, (literal) => {
            const wasm = Buffer.from(literal, 'base64');
            const hash = createHash('sha256').update(wasm).digest('hex');
            if (literal.length === 29_556 && hash === CJS_MODULE_LEXER_WASM_SHA256) return '';
            if (
              wasm.length === 63_202 &&
              hash === ZLIB_WASM_SHA256 &&
              wasm.toString('base64') === literal
            )
              return '';
            return literal;
          })
        : rawText;
    if (path.endsWith('.js') && text.includes('AGFzbQ')) {
      violations.push(`${path}: output contains an inline WebAssembly base64 prefix`);
    }
    if (text.includes('H4sI') || LARGE_BASE64_RUN.test(text)) {
      violations.push(`${path}: output contains a packed runtime-byte candidate`);
    }
    if (bytes.includes(Buffer.from([0x1f, 0x8b, 0x08]))) {
      violations.push(`${path}: output contains a gzip payload`);
    }
    if (!path.endsWith('.js.map')) continue;
    let map;
    try {
      map = JSON.parse(text);
    } catch {
      violations.push(`${path}: source map is not valid JSON`);
      continue;
    }
    const sources = Array.isArray(map.sources) ? map.sources : [];
    const contents = Array.isArray(map.sourcesContent) ? map.sourcesContent : [];
    for (let index = 0; index < sources.length; index += 1) {
      const source = typeof sources[index] === 'string' ? sources[index] : '';
      const content = typeof contents[index] === 'string' ? contents[index] : '';
      if (createHash('sha256').update(content).digest('hex') === GENERATED_CLIENT_SHA256) {
        generatedClients.push({ path, source, content });
      }
      for (const token of RETIRED_BUNDLE_TOKENS) {
        if (content.includes(token)) {
          violations.push(
            `${path}:${source}: retired emitted source token ${JSON.stringify(token)}`,
          );
        }
      }
    }
  }
  if (generatedClients.length !== 1) {
    violations.push(
      `emitted generated esbuild client count is ${generatedClients.length}, expected 1`,
    );
  } else {
    if (!generatedClients[0].source.endsWith('/src/runtime/generated/esbuild-runtime.js')) {
      violations.push(
        `emitted generated esbuild client source is ${generatedClients[0].source}, expected the recorded generated source`,
      );
    }
    const digest = createHash('sha256').update(generatedClients[0].content).digest('hex');
    if (digest !== GENERATED_CLIENT_SHA256) {
      violations.push(
        `emitted generated esbuild client sha256 is ${digest}, expected ${GENERATED_CLIENT_SHA256}`,
      );
    }
  }
  return violations;
}

// Outside the worker graphs: page-side probes and the classic SW, built unminified.
const UNMINIFIED_WORKBENCH_ASSETS = new Set([
  'sw.js',
  ...supportAssets.map((name) => `${name}.js`),
]);
// esbuild's whitespace minifier takes 0% off a published asset; on an unminified build 33 of the
// COI graph's 53 files exceed both bounds (2026-12-23). Names are the browser-unit row's
// (`published-assets-names`): `minify` passes this check.
const REMINIFY_MAX_FRACTION = 0.1;
const REMINIFY_FLOOR_BYTES = 1_024;

/**
 * Every published Workbench worker asset is whitespace-minified: an SDK host serves them as
 * published, and from the unminified graph `node -e ""` took 202 ms against 182 (median of 6,
 * Chromium, 2026-12-23). Whitespace only: `minify` renames what guests see (`fs.Stats` → `In`).
 */
export function evaluateWorkbenchAssetsMinified(
  root,
  files = outputFiles(root),
  readOutput = (path) => readFileSync(`${root}/${path}`),
) {
  if (files === null) return ['build outputs missing; run pnpm build:libs'];
  const violations = [];
  for (const path of files) {
    if (!path.startsWith(WORKBENCH_ASSET_ROOT) || !path.endsWith('.js')) continue;
    if (UNMINIFIED_WORKBENCH_ASSETS.has(path.slice(WORKBENCH_ASSET_ROOT.length))) continue;
    const bytes = readOutput(path);
    const { code } = transformSync(bytes.toString('utf8'), {
      minifyWhitespace: true,
      format: 'esm',
      target: 'es2022',
    });
    const saved = bytes.byteLength - Buffer.byteLength(code);
    if (saved > Math.max(bytes.byteLength * REMINIFY_MAX_FRACTION, REMINIFY_FLOOR_BYTES)) {
      violations.push(
        `${path}: published worker asset is not whitespace-minified (esbuild takes ${saved} of ${bytes.byteLength} bytes off)`,
      );
    }
  }
  return violations;
}

function main() {
  const root = process.cwd();
  const files = outputFiles(root);
  const violations = [
    ...evaluateEsbuildLegacyRetirement(root),
    ...evaluateEsbuildPackagePacklists(root),
    ...evaluateEsbuildBundleInventory(root, files),
    ...(files === null ? [] : evaluateWorkbenchAssetsMinified(root, files)),
  ];
  if (violations.length > 0) {
    console.error(`esbuild-legacy-retirement: ${violations.length} violation(s):`);
    for (const violation of violations) console.error(`  ✗ ${violation}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `esbuild-legacy-retirement: ${RETIRED_ESBUILD_PATHS.length} paths, ${RETIRED_ESBUILD_REFERENCES.length} references, and exact emitted inventory verified`,
  );
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
