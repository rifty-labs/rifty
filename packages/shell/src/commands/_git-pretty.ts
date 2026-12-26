/** `--pretty`: how git prints a commit. */
import type { GitIdentity, GitRef, LogEntry } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { dateFormatter } from './_git-date.ts';
import { GitUsageError } from './_git-options.ts';
import { expandTabs, subjectFileName } from './_git-text.ts';

export interface PrettyOptions {
  readonly date?: string | undefined;
  /** `log.date`: of no meaning to `reference`. */
  readonly configuredDate?: string | undefined;
  readonly short: (oid: string) => string;
  readonly abbrevCommit: boolean;
  /** The names after each commit, `full` ones or short. */
  readonly decorate?: 'short' | 'full';
  readonly names: Names;
  readonly z: boolean;
}
/** The refs at each commit, HEAD first. */
export type Names = (oid: string, full: boolean) => readonly string[];
/** What the entry of a reflog has beside its commit. */
export type Shown = LogEntry & {
  readonly reflog?: {
    readonly selector: string;
    readonly message: string;
    readonly by: GitIdentity;
  };
};

export interface Pretty {
  readonly text: (entry: Shown) => string;
  /** Between two commits, or after each. */
  readonly separator: string;
  readonly terminates: boolean;
  /** No blank line before what follows an entry. */
  readonly tight?: true;
}

/** The refs git names beside a commit: the last by name first, HEAD with its branch before them. */
export function namesOf(refs: readonly GitRef[], head?: string, branch?: string): Names {
  const at = new Map<string, string[]>();
  for (const { ref, commit } of refs) {
    if (commit === undefined || !/^refs\/(heads\/|remotes\/|tags\/|stash$)/.test(ref)) continue;
    at.set(commit, [ref, ...(at.get(commit) ?? [])]);
  }
  return (oid, full) => {
    const name = (ref: string): string => {
      const short = full ? ref : ref.replace(/^refs\/(heads|remotes|tags)\//, '');
      return ref.startsWith('refs/tags/') ? `tag: ${short}` : short;
    };
    const own = at.get(oid) ?? [];
    if (oid !== head) return own.map(name);
    const current = branch === undefined ? undefined : `refs/heads/${branch}`;
    const first = current === undefined ? 'HEAD' : `HEAD -> ${name(current)}`;
    return [first, ...own.filter((ref) => ref !== current).map(name)];
  };
}

const named = ({ oid, unfetched }: Shown, { names, decorate }: PrettyOptions): string[] => [
  ...(unfetched ? ['grafted'] : []),
  ...names(oid, decorate === 'full'),
];

/** Not the wider white space of JavaScript: a no-break space ends no line for git. */
const trimEnd = (line: string): string => line.replace(/[ \t\r]+$/, '');

/** git's one line of a message, and what follows it. */
export function splitMessage(message: string): { first: string; subject: string; body: string } {
  const lines = message.split('\n');
  const blank = (line?: string): boolean => line !== undefined && trimEnd(line) === '';
  let start = 0;
  while (start < lines.length && blank(lines[start])) start++;
  let end = start;
  while (end < lines.length && !blank(lines[end])) end++;
  const first = lines.slice(start, end).map(trimEnd);
  while (end < lines.length && blank(lines[end])) end++;
  return { first: first.join('\n'), subject: first.join(' '), body: lines.slice(end).join('\n') };
}

const PERSON = 'nNeElLdDrthiIsh';
const PLACEHOLDER = new RegExp(
  `%([-+ ]?)(n|%|x[0-9a-fA-F]{2}|C(?:\\([^)]*\\)|red|green|blue|reset)|[ac][${PERSON}]|g[dDsneNE]|G[?GSKFPT]|\\([^)]*\\)|[<>]|w\\(|[HhTtPpsfbBdDmeNS])`,
  'g',
);

function compile(format: string, options: PrettyOptions): (entry: Shown) => string {
  const { short } = options;
  const at = options.date ?? options.configuredDate ?? 'default';
  const typedDate = /%[-+ ]?[acg]d/.test(format) ? dateFormatter(at) : () => '';
  const dates = {
    d: (who: GitIdentity) => typedDate(who),
    D: dateFormatter('rfc'),
    r: dateFormatter('relative'),
    t: dateFormatter('unix'),
    i: dateFormatter('iso'),
    I: dateFormatter('iso-strict'),
    s: dateFormatter('short'),
  };
  const person = (who: GitIdentity, key: string): string => {
    if (key in dates) return dates[key as keyof typeof dates](who);
    if (key === 'n' || key === 'N') return who.name;
    return key === 'l' || key === 'L' ? (who.email.split('@')[0] as string) : who.email;
  };
  const value = (entry: Shown, key: string): string => {
    const [kind = '', part = ''] = key;
    if (key === 'n') return '\n';
    if (key === '%') return '%';
    if (kind === 'x') return String.fromCharCode(Number.parseInt(key.slice(1), 16));
    // No colour is drawn here with it or without.
    if (kind === 'C') return '';
    if (kind === 'a') return person(entry.author, part);
    if (kind === 'c') return person(entry.committer, part);
    if (key === 'm') return entry.left ? '<' : '>';
    if (key === 'gD') return entry.reflog?.selector ?? '';
    if (key === 'gd') return entry.reflog?.selector.replace(/^refs\//, '') ?? '';
    if (key === 'gn' || key === 'gN') return entry.reflog?.by.name ?? '';
    if (key === 'ge' || key === 'gE') return entry.reflog?.by.email ?? '';
    if (key === 'gs') return entry.reflog?.message ?? '';
    const { subject, body } = splitMessage(entry.message);
    switch (key) {
      case 'H':
        return entry.oid;
      case 'h':
        return short(entry.oid);
      case 'T':
        return entry.tree;
      case 't':
        return short(entry.tree);
      case 'P':
        return entry.parents.join(' ');
      case 'p':
        return entry.parents.map(short).join(' ');
      case 's':
        return subject;
      case 'f':
        return subjectFileName(entry.message.replace(/^\s+/, '').split('\n', 1)[0] as string);
      case 'b':
        return body;
      case 'B':
        return entry.message;
      default: {
        const at = named(entry, options).join(', ');
        return key === 'd' && at !== '' ? ` (${at})` : at;
      }
    }
  };
  for (const [, , key = ''] of format.matchAll(PLACEHOLDER)) {
    // A byte above ASCII is no character here.
    if (/^([eNSG(<>]|w\(|[ac]h|C\(always|x[89a-fA-F])/.test(key))
      throw new NotImplementedError(`git.log.format.%${key}`);
  }
  return (entry) => {
    let text = '';
    let last = 0;
    for (const { 0: whole, 1: sign, 2: key = '', index } of format.matchAll(PLACEHOLDER)) {
      text += format.slice(last, index);
      last = index + whole.length;
      const shown = value(entry, key);
      if (sign === '-' && shown === '') text = text.replace(/\n+$/, '');
      if (shown !== '' && sign === '+') text += '\n';
      if (shown !== '' && sign === ' ') text += ' ';
      text += shown;
    }
    return text + format.slice(last);
  };
}

export const NAMED: readonly string[] = [
  'oneline',
  'short',
  'medium',
  'full',
  'fuller',
  'raw',
  'reference',
];
const LACKING = ['email', 'mboxrd'];

/** The message git indents under the header, its tabs as spaces, after an empty line; without one no line. */
function indented(message: string, tabs: boolean): string {
  const lines = message.split('\n').map(trimEnd);
  while (lines[0] === '') lines.shift();
  while (lines.at(-1) === '') lines.pop();
  return lines.length === 0
    ? ''
    : `\n${lines.map((line) => `    ${tabs ? expandTabs(line) : line}\n`).join('')}`;
}

/** The style a name or its beginning means. */
export const styleNamed = (style: string): string | undefined =>
  style === '' ? undefined : [...NAMED, ...LACKING].find((known) => known.startsWith(style));

export function prettyOf(style: string, options: PrettyOptions): Pretty {
  const { z, short } = options;
  const newline = z ? '\0' : '\n';
  const [, own] = /^t?format:(.*)$/s.exec(style) ?? [];
  if (own !== undefined || style.includes('%') || style === '') {
    const text = compile(own ?? style, options);
    const terminates = !style.startsWith('format:');
    if (terminates && (own ?? style) === '')
      return { text: () => '', separator: '', terminates, tight: true };
    if (own === '') return { text, separator: newline, terminates, tight: true };
    return { text, separator: newline, terminates };
  }
  const name = styleNamed(style);
  if (name === undefined) throw new GitUsageError(`invalid --pretty format: ${style}`, 128);
  if (LACKING.includes(name)) throw new NotImplementedError(`git.log.pretty=${name}`);
  if (name === 'reference') {
    const text = compile('%h (%s, %ad)', { ...options, date: options.date ?? 'short' });
    return { text, separator: newline, terminates: true };
  }
  const date =
    name === 'medium' || name === 'fuller'
      ? dateFormatter(options.date ?? options.configuredDate ?? 'default')
      : () => '';
  const who = ({ name, email }: GitIdentity): string => `${name} <${email}>`;
  const header = (entry: Shown): string => {
    const at = options.decorate ? named(entry, options) : [];
    const oid = options.abbrevCommit ? short(entry.oid) : entry.oid;
    return `${oid}${at.length > 0 ? ` (${at.join(', ')})` : ''}`;
  };
  if (name === 'oneline') {
    const text = (entry: Shown): string => {
      const log = entry.reflog ? `${entry.reflog.selector}: ` : '';
      const line = entry.reflog ? entry.reflog.message : splitMessage(entry.message).subject;
      return `${header(entry)} ${log}${line}`;
    };
    return { text, separator: newline, terminates: true, tight: true };
  }
  const text = (entry: Shown): string => {
    const { author, committer, message, parents, reflog } = entry;
    const raw = (person: GitIdentity): string => `${who(person)} ${dateFormatter('raw')(person)}`;
    const log = reflog
      ? [`Reflog: ${reflog.selector} (${who(reflog.by)})`, `Reflog message: ${reflog.message}`]
      : [];
    const lines =
      name === 'raw'
        ? [
            `tree ${entry.tree}`,
            ...(entry.unfetched ?? parents).map((oid) => `parent ${oid}`),
            `author ${raw(author)}`,
            `committer ${raw(committer)}`,
            ...(entry.more ?? []),
          ]
        : [
            ...(parents.length > 1 ? [`Merge: ${parents.map(short).join(' ')}`] : []),
            ...(name === 'fuller'
              ? [
                  `Author:     ${who(author)}`,
                  `AuthorDate: ${date(author)}`,
                  `Commit:     ${who(committer)}`,
                  `CommitDate: ${date(committer)}`,
                ]
              : [
                  `Author: ${who(author)}`,
                  ...(name === 'medium' ? [`Date:   ${date(author)}`] : []),
                  ...(name === 'full' ? [`Commit: ${who(committer)}`] : []),
                ]),
          ];
    const told = name === 'short' ? splitMessage(message).first : message;
    return `commit ${header(entry)}\n${[...log, ...lines].join('\n')}\n${indented(told, name !== 'raw' && name !== 'short')}`;
  };
  return { text, separator: newline, terminates: false };
}
