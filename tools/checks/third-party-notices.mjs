#!/usr/bin/env node
/**
 * Third-party notices gate (docs/public/publishing.md §Third-party notices).
 * After `pnpm build:libs`, per publishable package (`pnpm pack --dry-run`):
 * every packed file is in one closed category (CATEGORIES below) or red by
 * name; the packed `dist/THIRD_PARTY_NOTICES.md` equals the one derived from
 * the bundler's inputs; every file with a counted input carries LINK; no
 * packed file and no input of one states a GPL, LGPL or AGPL license
 * (`copyleftTags`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LINK,
  NOTICES,
  ROOT,
  bundleInputs,
  collect,
  loadManifest,
  publishableDirs,
  render,
  shippedUnshipped,
  unusedRecords,
  validateManifest,
  withPackedSources,
} from '../publishing/third-party-notices.mjs';

const JS_RE = /\.[cm]?js$/u;

/** Paths `pnpm pack` would ship — the tool `pnpm publish` packs with. */
export function packedPaths(root, dir) {
  const out = execFileSync('pnpm', ['pack', '--dry-run', '--json'], {
    cwd: join(root, dir),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out).files.map((f) => f.path);
}

const DTS_RE = /\.d\.([cm]?)ts$/u;
const NOT_ACCOUNTED = 'not accounted — no bundler input list and not an own build output';

/**
 * Declarations tsup emitted for this package's own code: tsup must not resolve
 * dependency types (no `resolve` in its config code, no `--dts-resolve`), and a declaration is own if it pairs a
 * packed JS output or an own declaration imports it.
 */
function ownDeclarations(root, dir, packed, read) {
  const config = join(root, dir, 'tsup.config.ts');
  if (!existsSync(config)) return new Set();
  // Comments may say "resolve"; the config code and build scripts may not.
  const code = readFileSync(config, 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gmu, '$1');
  const manifest = join(root, dir, 'package.json');
  const scripts = existsSync(manifest)
    ? Object.values(JSON.parse(readFileSync(manifest, 'utf8')).scripts ?? {}).join('\n')
    : '';
  if (/\bresolve\b/u.test(code) || scripts.includes('--dts-resolve')) return new Set();
  const set = new Set(packed);
  const js = (d) => d.replace(DTS_RE, (_, m) => `.${m}js`);
  const own = new Set(packed.filter((p) => DTS_RE.test(p) && set.has(js(p))));
  const todo = [...own];
  for (const d of todo) {
    const text = read(d);
    for (const [, spec] of text.matchAll(/(?:from|import\()\s*['"](\.\.?\/[^'"]+)['"]/gu)) {
      const target = join(dirname(d), spec).replace(/\.([cm]?)js$/u, '.d.$1ts');
      if (DTS_RE.test(target) && set.has(target) && !own.has(target)) {
        own.add(target);
        todo.push(target);
      }
    }
  }
  return own;
}

/** (b) package metadata, by fixed name at the package root. */
const META_RE =
  /^(?:(?:README|CHANGELOG|LICEN[CS]E)(?:\.(?:md|txt))?|package\.json|THIRD_PARTY_NOTICES\.md)$/iu;

/**
 * CATEGORIES — a packed file is (a) a build output with an input list, every
 * input a repo file; (b) metadata by name; (c) a file of a vendor/generated
 * dir (its own input; validateManifest covers the dir); (d) the map of a packed
 * (a) file; (e) an own tsup declaration; or the notices file. Else red.
 */
function account(root, dir, packed, all, read) {
  const own = ownDeclarations(root, dir, packed, read);
  const isFile = (i) =>
    !isAbsolute(i) &&
    !i.startsWith('..') &&
    existsSync(join(root, i)) &&
    statSync(join(root, i)).isFile();
  const out = [];
  for (const p of packed) {
    if (all[p]) {
      for (const i of all[p])
        if (!isFile(i)) out.push(`${p}: input ${i} is not a file in the repo`);
    } else if (
      !(
        p === NOTICES ||
        META_RE.test(p) ||
        (/\.[cm]?js\.map$/u.test(p) && packed.includes(p.slice(0, -4)) && all[p.slice(0, -4)]) ||
        own.has(p)
      )
    ) {
      out.push(`${p}: ${NOT_ACCOUNTED}`);
    }
  }
  return out;
}

/** `\\t`: a tab as a source map's JSON writes it. */
const SPDX_TAG_RE = /SPDX-License-Identifier:((?:[\w.+:() \t-]|\\t)+)/giu;
const COPYLEFT_RE = /^[AL]?GPL(?:$|[-+.]|v?\d)/iu;
/** Prose for `-or-later`: no choice. */
const OR_LATER_RE = /\bor (?:\(at your option\) )?(?:any )?(?:later|newer)\b/giu;

/** Whether an SPDX expression leaves no choice but (L/A)GPL. Text after the expression is not read. */
function isCopyleft(expression) {
  const text = expression.replaceAll('\\t', ' ').replace(OR_LATER_RE, '');
  const tokens = text.match(/[()]|[\w.+:-]+/gu) ?? [];
  let at = 0;
  const next = (word) => tokens[at]?.toUpperCase() === word && ++at > 0;
  const term = () => {
    if (next('(')) {
      const inner = either();
      next(')');
      return inner;
    }
    const id = tokens[at++] ?? '';
    if (next('WITH')) at++;
    return COPYLEFT_RE.test(id);
  };
  const both = () => {
    let copyleft = term();
    while (next('AND')) copyleft = term() || copyleft;
    return copyleft;
  };
  const either = () => {
    let copyleft = both();
    while (next('OR')) copyleft = both() && copyleft;
    return copyleft;
  };
  return either();
}

/**
 * The narrow exception to «no search by content» (publishing.md §Trust boundary): the explicit SPDX
 * tags of a packed file that allow no license but GPL, LGPL or AGPL, as `<line>: <tag>`.
 */
export function copyleftTags(text) {
  return [...text.matchAll(SPDX_TAG_RE)]
    .filter(([, expression]) => isCopyleft(expression))
    .map(({ 0: tag, index }) => `${text.slice(0, index).split('\n').length}: ${tag.trim()}`);
}

/**
 * Split at `separator` outside brackets; null if unbalanced. No string lexing: esbuild's helpers hold
 * no bracket in a string, so the first statement after them starts its own part.
 */
function split(code, separator) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c) && --depth < 0) return null;
    else if (c === separator && depth === 0) {
      out.push(code.slice(start, i).trim());
      start = i + 1;
    }
  }
  return depth ? null : [...out, code.slice(start).trim()].filter(Boolean);
}

/**
 * What a file with no input may be: re-exports of other files, esbuild's own helpers — top-level
 * `var __x = …;`, or several merged by minifySyntax. Any other statement or name, or unbalanced text, is code.
 * TODO(backlog: toolchain-build/notices-gate-code-inside-helper-form-unseen): code in that form passes.
 */
function hasCode(js) {
  const code = js
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, '')
    .replace(/(?:import|export)\s*(?:[\w$*{},\s]*?from\s*)?["'][^"']+["'];?/gu, '')
    .replace(/export\s*\{[^}]*\};?/gu, '');
  const helpers = (s) =>
    s.startsWith('var ') && split(s.slice(4), ',').every((d) => /^__\w+\s*=/u.test(d));
  return !split(code, ';')?.every(helpers);
}

/**
 * The files that state it, packed or bundled: esbuild drops an ordinary comment, so a bundle does
 * not show its inputs' tags. An input list that says nothing about a file with code is red.
 */
function copyleft(root, packed, all, read) {
  const out = [];
  const bundles = new Map();
  const no = 'GPL, LGPL or AGPL code must not be published';
  for (const p of packed) {
    // Prose may name a tag without stating it: the notices, a license text, at any depth.
    if (META_RE.test(basename(p))) continue;
    for (const found of copyleftTags(read(p))) out.push(`${p}:${found}: ${no}`);
    if (JS_RE.test(p) && all[p]?.length === 0 && hasCode(read(p)))
      out.push(`${p}: has code and an empty input list`);
    for (const i of all[p] ?? []) bundles.set(i, [...(bundles.get(i) ?? []), p]);
  }
  for (const [input, into] of bundles) {
    const path = join(root, input);
    // A list that names no file is `account`'s red.
    if (META_RE.test(basename(input)) || !existsSync(path) || !statSync(path).isFile()) continue;
    for (const found of copyleftTags(readFileSync(path, 'utf8')))
      out.push(`${input}:${found}: ${no} (bundled into ${into.join(', ')})`);
  }
  return out;
}

/**
 * @param {{ root: string, dir: string, name: string, packed: string[], read: (p: string) => string,
 *   inputs?: Record<string, string[]>, manifest?: object }} pkg
 * @returns {{ entries: number, violations: string[] }}
 */
export function checkPackage({ root, dir, name, packed, read, inputs, manifest }) {
  const all = withPackedSources(inputs ?? bundleInputs(root, dir), packed, dir);
  const { entries, counted, used, violations } = collect(
    root,
    dir,
    manifest ?? loadManifest(root),
    all,
  );
  const tag = (m) => `${name} ${m}`;
  const out = violations.map(tag);
  if (!packed.some((p) => p.startsWith('dist/')))
    return {
      entries: 0,
      used,
      violations: [`${name}: no dist/ in the tarball; run pnpm build:libs`],
    };
  out.push(...account(root, dir, packed, all, read).map(tag));
  out.push(...copyleft(root, packed, all, read).map(tag));
  const linked = packed.filter((p) => JS_RE.test(p) && read(p).includes(LINK));
  if (entries.length === 0) {
    if (packed.includes(NOTICES))
      out.push(tag(`${NOTICES} packed but nothing third-party is bundled`));
    for (const p of linked) out.push(tag(`${p}: links ${NOTICES}, which is not packed`));
    return { entries: 0, used, violations: out };
  }
  if (!packed.includes(NOTICES)) out.push(tag(`${NOTICES} missing from the tarball`));
  else if (read(NOTICES) !== render(name, entries))
    out.push(tag(`${NOTICES} differs from the bundler inputs; run pnpm build:libs`));
  for (const p of counted) {
    if (JS_RE.test(p) && packed.includes(p) && !read(p).includes(LINK))
      out.push(tag(`${p}: bundles third-party code without the notices link line`));
  }
  return { entries: entries.length, used, violations: out };
}

/** `--manifest` (lane check:third-party-manifest, static): the manifest rules alone, no packed file. */
function manifestOnly() {
  const violations = validateManifest(ROOT, loadManifest(ROOT), publishableDirs(ROOT));
  if (violations.length) {
    console.error(`third-party-notices: ${violations.length} violation(s):`);
    for (const v of violations) console.error(`  ${v}`);
    process.exit(1);
  }
  console.log('third-party-notices: the manifest validates (--manifest: no packed files read)');
}

function main() {
  if (process.argv[2] === '--manifest') return manifestOnly();
  const violations = [];
  const usedSets = [];
  const manifest = loadManifest(ROOT);
  for (const dir of publishableDirs(ROOT)) {
    const { name } = JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8'));
    const read = (p) => readFileSync(join(ROOT, dir, p), 'utf8');
    const r = checkPackage({
      root: ROOT,
      dir,
      name,
      packed: packedPaths(ROOT, dir),
      read,
      manifest,
    });
    usedSets.push(r.used);
    if (r.entries) console.log(`  ${name}: ${r.entries} entries in ${NOTICES}`);
    violations.push(...r.violations);
  }
  violations.push(...validateManifest(ROOT, manifest, publishableDirs(ROOT)));
  for (const k of unusedRecords(manifest, usedSets))
    violations.push(`third-party-manifest ${k}: used by no package; remove or fix the record`);
  for (const k of shippedUnshipped(manifest, usedSets))
    violations.push(`third-party-manifest ${k}: shipped by a package; drop its 'unshipped' mark`);
  if (violations.length) {
    console.error(`third-party-notices: ${violations.length} violation(s):`);
    for (const v of violations) console.error(`  ${v}`);
    process.exit(1);
  }
  console.log(
    'third-party-notices: every packed notices file matches its bundler inputs, no packed file or input states a GPL license',
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url) && existsSync(ROOT)) main();
