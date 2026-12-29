/**
 * `process.allowedNodeEnvironmentFlags`. `import … from 'node:process'` takes its value, so the object
 * is here; its list is `node-options.js`, read by the first look into it.
 */
import { nodeOptionsFile } from './node-options/index.ts';

/** Read-only: `add`, `delete` and `clear` change nothing. */
class NodeEnvironmentFlagsSet extends Set<string> {
  /** With its repeats (an alias under an option's own name): `size` and `forEach` count them. */
  #given: readonly string[] | undefined;
  #set: Set<string> | undefined;

  get #list(): readonly string[] {
    this.#given ??= nodeOptionsFile().allowedFlags();
    return this.#given;
  }
  get #flags(): Set<string> {
    this.#set ??= new Set(this.#list);
    return this.#set;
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
  new NodeEnvironmentFlagsSet(),
);
