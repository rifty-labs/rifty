/**
 * The options of a line's own commands (line-builtins.ts), apart from what runs them: the parser
 * reads these, and every Node Worker starts with the parser.
 */
/** `runs`: the option letters (`:` takes a value); `lacks`: those the real shell has besides. */
interface Options {
  readonly bash: { readonly runs: string; readonly lacks: string };
  readonly dash: { readonly runs: string; readonly lacks: string };
  readonly usage: string;
}
export const OPTIONS: Readonly<Record<string, Options>> = {
  export: {
    bash: { runs: 'n', lacks: 'fp' },
    dash: { runs: '', lacks: 'p' },
    usage: 'export [-fn] [name[=value] ...] or export -p [-f]',
  },
  unset: {
    bash: { runs: 'fv', lacks: 'n' },
    dash: { runs: 'fv', lacks: '' },
    usage: 'unset [-f] [-v] [-n] [name ...]',
  },
  read: {
    bash: { runs: 'ra:d:p:', lacks: 'Eesi:n:N:t:u:' },
    dash: { runs: 'rp:', lacks: '' },
    usage:
      'read [-Eers] [-a array] [-d delim] [-i text] [-n nchars] [-N nchars] [-p prompt] [-t timeout] [-u fd] [name ...]',
  },
  declare: {
    bash: { runs: 'a', lacks: 'AEFGIfgilnprtux' },
    dash: { runs: '', lacks: '' },
    usage: 'declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFgilnrtux] [name ...]',
  },
  // dash has no options here: `-r` is a bad name to it.
  local: {
    bash: { runs: 'a', lacks: 'AEFGIfgilnprtux' },
    dash: { runs: '', lacks: '' },
    usage: 'local [option] name[=value] ...',
  },
  '.': {
    bash: { runs: '', lacks: 'p:' },
    dash: { runs: '', lacks: '' },
    usage: '. [-p path] filename [arguments]',
  },
  source: {
    bash: { runs: '', lacks: 'p:' },
    dash: { runs: '', lacks: '' },
    usage: 'source [-p path] filename [arguments]',
  },
  eval: {
    bash: { runs: '', lacks: '' },
    dash: { runs: '', lacks: '' },
    usage: 'eval [arg ...]',
  },
  // dash has no options here: `-a` is a program's name to it.
  exec: {
    bash: { runs: '', lacks: 'cla:' },
    dash: { runs: '', lacks: '' },
    usage: 'exec [-cl] [-a name] [command [argument ...]] [redirection ...]',
  },
  command: {
    bash: { runs: 'pv', lacks: 'V' },
    dash: { runs: 'pv', lacks: 'V' },
    usage: 'command [-pVv] command [arg ...]',
  },
  jobs: {
    bash: { runs: 'lp', lacks: 'nrsx' },
    dash: { runs: 'lp', lacks: '' },
    usage: 'jobs [-lnprs] [jobspec ...] or jobs -x command [args]',
  },
  // bash reads its words itself: a signal's name is no letters.
  kill: { bash: { runs: '', lacks: '' }, dash: { runs: 'ls:', lacks: '' }, usage: '' },
  wait: {
    bash: { runs: '', lacks: 'fnp:' },
    dash: { runs: '', lacks: '' },
    usage: 'wait [-fn] [-p var] [id ...]',
  },
};
export const SET_USAGE = 'set [-abefhkmnptuvxBCEHPT] [-o option-name] [--] [-] [arg ...]';
export type Flag = 'errexit' | 'nounset' | 'allexport' | 'noglob' | 'xtrace' | 'pipefail';
export const SET_LETTERS: Readonly<Record<string, Flag>> = {
  e: 'errexit',
  u: 'nounset',
  a: 'allexport',
  f: 'noglob',
  x: 'xtrace',
};
export const SET_NAMES = new Set<string>([...Object.values(SET_LETTERS), 'pipefail']);
export const SET_LACKS = { bash: 'bhkmnptvBCEHPT', dash: 'bimnpsvCEIV' };
export const SET_LACKS_NAMES = new Set(
  'braceexpand emacs errtrace functrace hashall histexpand history ignoreeof interactive interactive-comments keyword monitor noclobber noexec nolog notify onecmd physical posix privileged stdin verbose vi debug'.split(
    ' ',
  ),
);
/** On when a shell starts: turning them off is a change. */
const SET_ON = new Set(['h', 'B', 'H', 'braceexpand', 'hashall', 'histexpand', 'history']);

/** One letter of a leading option word, in order; `value`: what it takes. */
interface Letter {
  readonly letter: string;
  readonly on: boolean;
  readonly value?: string;
}

/** The leading option words of `args` (`undefined`: not known yet, the reading stops). */
function letters(
  args: readonly (string | undefined)[],
  takes: (letter: string) => boolean,
  signs: RegExp,
): { readonly options: readonly Letter[]; readonly rest: number } {
  const options: Letter[] = [];
  let at = 0;
  for (; at < args.length; at++) {
    const word = args[at];
    if (word === undefined || !signs.test(word)) break;
    if (word === '--') return { options, rest: at + 1 };
    for (let i = 1; i < word.length; i++) {
      const letter = word[i]!;
      const on = word[0] === '-';
      if (!takes(letter)) options.push({ letter, on });
      else {
        const value = i + 1 < word.length && signs !== SET_SIGNS ? word.slice(i + 1) : args[++at];
        options.push({ letter, on, ...(value === undefined ? {} : { value }) });
        if (signs !== SET_SIGNS) break;
      }
    }
  }
  return { options, rest: at };
}
const SIGNS = /^-./su;
/** `set`'s and `local`'s. */
const SET_SIGNS = /^[-+]./su;
export const trapLetters = (args: readonly (string | undefined)[]) =>
  letters(args, () => false, SIGNS);
export const setLetters = (args: readonly (string | undefined)[]) =>
  letters(args, (letter) => letter === 'o', SET_SIGNS);
export const spec = (name: string, bash: boolean) => OPTIONS[name]![bash ? 'bash' : 'dash'];
export const optionsOf = (name: string, args: readonly (string | undefined)[], bash: boolean) => {
  const { runs, lacks } = spec(name, bash);
  return letters(
    args,
    (letter) => `${runs}${lacks}`.includes(`${letter}:`),
    name === 'local' ? SET_SIGNS : SIGNS,
  );
};

/** What of these words the real shell runs and this one lacks; `undefined` words are not known yet. */
export function missingOption(
  name: string,
  args: readonly (string | undefined)[],
  bash: boolean,
): string | undefined {
  if (name === 'set') {
    if (args.length === 0) return 'set';
    for (const { letter, on, value } of setLetters(args).options) {
      const sign = on ? '-' : '+';
      if (letter === 'o') {
        if (value === undefined && args.every((word) => word !== undefined)) return `set ${sign}o`;
        if (value !== undefined && SET_LACKS_NAMES.has(value) && (on || SET_ON.has(value)))
          return `set ${sign}o ${value}`;
      } else if (SET_LACKS[bash ? 'bash' : 'dash'].includes(letter) && (on || SET_ON.has(letter)))
        return `set ${sign}${letter}`;
    }
    return undefined;
  }
  if (name === 'declare') {
    if (!bash) return;
    if (args[0] !== '-a' || args.length === 1) return `declare ${args[0] ?? ''}`;
  }
  if (!Object.hasOwn(OPTIONS, name)) return undefined;
  const { options, rest } = optionsOf(name, args, bash);
  const { runs, lacks } = spec(name, bash);
  const found = options.find(({ letter }) => letter !== ':' && lacks.includes(letter));
  if (found) return `${name} ${found.on ? '-' : '+'}${found.letter}`;
  // read and local still require plain names.
  const element = args.slice(rest).find((word) => word && /^[a-zA-Z_]\w*\[/u.test(word));
  if (bash && element && ['read', 'local'].includes(name)) return `${name} ${element}`;
  // Lists the exported variables, the function's own in bash.
  const lists = (name === 'export' || (name === 'local' && bash)) && rest >= args.length;
  return lists && options.every(({ letter }) => runs.includes(letter)) ? name : undefined;
}
