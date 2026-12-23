/**
 * `process.allowedNodeEnvironmentFlags`: Node's `buildAllowedFlags` (`internal/process/per_thread`)
 * over the option table. V8's options and no-ops have no `--no-…` there.
 */
import { NODE_OPTIONS, NODE_OPTION_ALIASES } from './node-option-table.ts';

function allowedFlags(): readonly string[] {
  const allowed: string[] = [];
  for (const [name, { type, inNodeOptions }] of NODE_OPTIONS) {
    if (!inNodeOptions) continue;
    allowed.push(name);
    if (type === 'bool' || type === 'bool+') allowed.push(`--no-${name.slice(2)}`);
  }
  const accepted = (to: string): boolean => {
    if (!to.startsWith('-') || to === '--') return true;
    const expansion = NODE_OPTION_ALIASES.get(to)?.filter((next) => next !== to);
    return expansion?.every(accepted) ?? NODE_OPTIONS.get(to)?.inNodeOptions === true;
  };
  for (const [from, expansion] of NODE_OPTION_ALIASES)
    if (expansion.every(accepted)) allowed.push(from.replace(/=$| <arg>$/u, ''));
  return allowed;
}

/** Read-only: `add`, `delete` and `clear` change nothing. */
class NodeEnvironmentFlagsSet extends Set<string> {
  /** With its repeats (an alias under an option's own name): `size` and `forEach` count them. */
  readonly #list: readonly string[];
  readonly #flags: Set<string>;

  constructor(list: readonly string[]) {
    super();
    this.#list = list;
    this.#flags = new Set(list);
  }

  override add(): this {
    return this;
  }
  override delete(): boolean {
    return false;
  }
  override clear(): void {}
  /** `_` for `-`, no leading dashes and a `=value` are the same flag. */
  override has(key: unknown): boolean {
    if (typeof key !== 'string') return false;
    const flag = key.replaceAll('_', '-');
    if (flag.startsWith('-')) return this.#flags.has(flag.replace(/=.*$/u, ''));
    return this.#flags.has(`--${flag}`) || this.#flags.has(`-${flag}`);
  }
  override entries() {
    return this.#flags.entries();
  }
  override forEach(
    callback: (value: string, key: string, set: Set<string>) => void,
    self: unknown = undefined,
  ) {
    for (const flag of this.#list) Reflect.apply(callback, self, [flag, flag, this]);
  }
  override get size(): number {
    return this.#list.length;
  }
  override values() {
    return this.#flags.values();
  }
}
const { prototype } = NodeEnvironmentFlagsSet;
for (const name of [Symbol.iterator, 'keys'])
  Object.defineProperty(prototype, name, { value: prototype.values });
Object.freeze(NodeEnvironmentFlagsSet);
Object.freeze(prototype);

export const allowedNodeEnvironmentFlags: ReadonlySet<string> = Object.freeze(
  new NodeEnvironmentFlagsSet(allowedFlags()),
);
