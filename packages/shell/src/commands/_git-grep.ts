import type { makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { joinPath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import type { PathspecMapper } from './_git-checkout.ts';
import type { GrepParts } from './_git-ls-files.ts';
import type { VerbOptions } from './_git-options.ts';

const GREP: VerbOptions = {
  verb: 'grep',
  usage: 'usage: git grep [<options>] [-e] <pattern> [<rev>...] [[--] <path>...]\n',
  names: {
    e: 'e=',
    'line-number': 'n',
    'files-with-matches': 'l',
    'ignore-case': 'i',
    'extended-regexp': 'E',
    'fixed-strings': 'F',
    count: 'c',
    quiet: 'q',
    h: 'h',
    I: 'I',
  },
};

function refuse(name: string, detail?: string): never {
  throw new NotImplementedError(`git.grep.${name}`, detail);
}

/** Options stop at the first operand. Without -e a leading -- protects the pattern. */
function parse(args: string[], { parseOptions, GitUsageError }: GrepParts) {
  const patterns: string[] = [];
  const flags = new Set<string>();
  let syntax = 'G';
  if (args.length === 1 && args[0] === '-h') throw new GitUsageError(GREP.usage);
  while (args[0]?.startsWith('-') && args[0] !== '-' && args[0] !== '--') {
    const word = args.shift()!;
    const option = [word];
    if (word.startsWith('--')) {
      const key = word.slice(2).split('=')[0]!;
      if (!Object.hasOwn(GREP.names, key) || key.length === 1) refuse(key);
    } else {
      for (const letter of word.slice(1)) {
        if (letter === 'e') {
          if (/^-[^e]*e$/.test(word) && args.length) option.push(args.shift()!);
          break;
        }
        if (!'nliEFcqhI'.includes(letter)) refuse(letter);
      }
    }
    for (const { name, value } of parseOptions(GREP, option).options) {
      const key = GREP.names[name]!;
      if (name === 'e') patterns.push(value!);
      else if (key === 'E' || key === 'F') syntax = key;
      else flags.add(key);
    }
  }
  const explicit = patterns.length > 0;
  if (!explicit) {
    if (args[0] === '--') args.shift();
    const pattern = args.shift();
    if (pattern === undefined) throw new GitUsageError('no pattern given', 128);
    patterns.push(pattern);
  }
  const dash = args.indexOf('--');
  const before = dash < 0 ? args : args.slice(0, dash);
  for (const word of before) {
    if (word.startsWith('-'))
      throw new GitUsageError(`option '${word}' must come before non-option arguments`, 128);
  }
  if (dash > 0) refuse('revision', before[0]);
  return {
    flags,
    syntax,
    explicit,
    patterns,
    dashed: dash === 0,
    paths: dash === 0 ? args.slice(1) : args,
  };
}

function compile(plan: ReturnType<typeof parse>, parts: GrepParts) {
  const { flags, syntax, explicit, patterns } = plan;
  const ignore = flags.has('i');
  const branches = patterns
    .flatMap((p) => p.split('\n'))
    .map((pattern) => {
      if (syntax === 'F') return parts.literalNode(pattern, ignore);
      try {
        return parts.parsePattern(pattern, syntax === 'E', ignore, 'git').node;
      } catch (error) {
        if (!(error instanceof parts.PatternError)) throw error;
        const where = explicit ? '-e option' : 'command line';
        throw new parts.GitUsageError(`${where}, '${pattern}': ${error.message}`, 128);
      }
    });
  return {
    matcher: parts.lineMatcher(branches),
    required: parts.requiredTexts({ kind: 'alt', items: branches }),
  };
}

export async function search(
  g: ReturnType<typeof makeGit>,
  args: string[],
  ctx: CommandContext,
  root: string,
  map: PathspecMapper,
  parts: GrepParts,
) {
  const drivers = new Map<string, boolean>();
  for (const { key, value } of (await g.listConfig('all')) ?? []) {
    const driver = /^diff\.(.+)\.binary$/.exec(key);
    if (driver) {
      const binary = parts.configBoolean(value ?? 'true');
      if (binary === undefined) refuse(key);
      drivers.set(driver[1]!, binary);
    }
    if ((key === 'color.grep' || key === 'color.ui') && value?.toLowerCase() === 'always')
      refuse(key);
    if (key.startsWith('grep.')) refuse(key.slice(5));
    if (
      key === 'core.attributesfile' ||
      (key === 'submodule.recurse' && parts.configBoolean(value ?? 'true') !== false) ||
      key === 'include.path' ||
      key.startsWith('includeif.')
    )
      refuse(key);
  }
  const plan = parse(args, parts);
  const { flags, paths, dashed } = plan;
  const { matcher, required } = compile(plan, parts);
  if (!dashed && paths.length) {
    const { revisions } = await parts.splitRevisions(g, paths, false, ctx);
    if (revisions.length) refuse('revision', revisions[0]);
  }
  const { matches, excludes } = parts.readPaths('grep', paths, map);
  const rows = await g.lsFiles({
    cached: (mode, assumeValid) => {
      if (mode >> 12 !== 0o10) return false;
      if (assumeValid) refuse('assume-unchanged');
      return true;
    },
    others: false,
    modified: false,
    deleted: false,
    standard: false,
    matches: (path) => matches(path) || /(^|\/)\.gitattributes$/.test(path),
    excludes,
  });
  const fs = parts.commandFileSystem(ctx);
  const indexed = new Set(rows.map((row) => row.path));
  const files = [...indexed].filter(
    (path) => matches(path) && parts.lstatOrNull(fs, joinPath(root, path))?.isFile,
  );
  const settings = await parts.attributesOf(g, fs, root, files, indexed, (why) =>
    refuse('attributes', why),
  );
  const from = map('.').replace(/\/$/, '');
  const high = await parts.quotesHigh(g);
  const out: string[] = [];
  let found = false;
  for (const [path, words] of settings) {
    const attr = words.filter((word) => /^(binary|[-!]?diff|diff=.*)$/.test(word)).at(-1);
    const driver = attr?.startsWith('diff=') ? drivers.get(attr.slice(5)) : undefined;
    const bytes = fs.readFileBytesSync(joinPath(root, path));
    const binary =
      attr === 'binary' ||
      attr === '-diff' ||
      (attr !== 'diff' && (driver ?? bytes.subarray(0, 8000).includes(0)));
    if (binary && flags.has('I')) continue;
    const text = parts.decodeText(bytes);
    if (required && !required.some((s) => text.includes(s))) continue;
    const name = parts.quotePath(parts.relative(from, path), high);
    const prefix = flags.has('h') ? '' : `${name}:`;
    let count = 0;
    let number = 0;
    // Git can find an empty match past a final LF when skipping unmatched lines.
    let matched = false;
    for (let at = 0; at < text.length || (at === text.length && number && !matched); ) {
      const end = text.indexOf('\n', at);
      const line = text.slice(at, end < 0 ? text.length : end);
      at += line.length + 1;
      number++;
      matched = matcher.test(line);
      if (!matched) continue;
      found = true;
      if (flags.has('q')) return 0;
      if (flags.has('l')) {
        out.push(`${name}\n`);
        break;
      }
      if (flags.has('c')) count++;
      else if (binary) {
        out.push(`Binary file ${name} matches\n`);
        break;
      } else out.push(`${prefix}${flags.has('n') ? `${number}:` : ''}${line}\n`);
    }
    if (count) out.push(`${prefix}${count}\n`);
  }
  if (out.length) ctx.stdout.write(parts.encodeText(out.join('')));
  return found ? 0 : 1;
}
