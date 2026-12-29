/**
 * `process.allowedNodeEnvironmentFlags`. `import … from 'node:process'` takes its value, so the object
 * is here; its list is `node-options.js`, read by the first look into it.
 */
import { primordials } from '@riftydev/io';
import { nodeOptionsFile } from './node-options/index.ts';

// The list is read after a program may have replaced these.
const HostSet = Set;
const add = primordials.SetPrototypeAdd as (set: Set<string>, value: string) => void;

/** Read-only: `add`, `delete` and `clear` change nothing. */
class NodeEnvironmentFlagsSet extends Set<string> {
  /** With its repeats (an alias under an option's own name): `size` and `forEach` count them. */
  #given: readonly string[] | (() => readonly string[]);
  #set: Set<string> | undefined;

  constructor(list: readonly string[] | (() => readonly string[])) {
    super();
    this.#given = list;
  }

  get #list(): readonly string[] {
    if (typeof this.#given === 'function') this.#given = this.#given();
    return this.#given;
  }
  get #flags(): Set<string> {
    if (this.#set === undefined) {
      const list = this.#list;
      this.#set = new HostSet();
      for (let index = 0; index < list.length; index++) add(this.#set, list[index] as string);
    }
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
  new NodeEnvironmentFlagsSet(() => nodeOptionsFile().allowedFlags()),
);
