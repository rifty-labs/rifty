/** `internal/options` as Node's runner reads it: the given options over Node v24.16.0's defaults. */
type Value = string | boolean | readonly string[];

const LISTS = new Set([
  '--import',
  '--test-coverage-exclude',
  '--test-coverage-include',
  '--test-name-pattern',
  '--test-reporter',
  '--test-reporter-destination',
  '--test-skip-pattern',
]);
const NUMBERS = new Set([
  '--test-concurrency',
  '--test-coverage-branches',
  '--test-coverage-functions',
  '--test-coverage-lines',
  '--test-random-seed',
  '--test-timeout',
]);
/** Node's: the leading decimal digits, unsigned: `5s` is 5, `x` is 0. */
const numberOf = (text: string): number => {
  const value = Number.parseInt(text, 10) || 0;
  return value < 0 ? 2 ** 64 + value : value;
};
const STRINGS: Readonly<Record<string, string>> = {
  '--test-global-setup': '',
  '--test-isolation': 'process',
  '--test-rerun-failures': '',
  '--test-shard': '',
};

export function createOptions(given: ReadonlyMap<string, Value>) {
  return {
    getOptionValue(name: string): unknown {
      if (name === '[has_test_random_seed]') return given.has('--test-random-seed');
      const value = given.get(name);
      // The runner adds its default reporter to the list it is given.
      if (LISTS.has(name)) return [...((value as readonly string[] | undefined) ?? [])];
      if (NUMBERS.has(name)) return numberOf(`${value ?? 0}`);
      return value ?? STRINGS[name] ?? name === '--strip-types';
    },
    /** `GetOptionsAsFlags`: what a child process is given again. */
    getOptionsAsFlagsFromBinding(): string[] {
      const flags: string[] = [];
      for (const [name, value] of given) {
        if (value === true) flags.push(name);
        else if (value === false) flags.push(`--no-${name.slice(2)}`);
        else if (typeof value === 'string') flags.push(`${name}=${value}`);
        else for (const item of value) flags.push(`${name}=${item}`);
      }
      return flags;
    },
  };
}
