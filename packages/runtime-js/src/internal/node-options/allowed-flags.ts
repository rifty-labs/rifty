/** Node's `buildAllowedFlags` (`internal/process/per_thread`). V8's options and no-ops have no `--no-…` there. */
import { primordials } from '@riftydev/io';
import { NODE_OPTIONS, NODE_OPTION_ALIASES } from './option-table.ts';

const push = primordials.ArrayPrototypePush as (list: string[], ...items: string[]) => number;
const replace = primordials.RegExpPrototypeSymbolReplace as (
  pattern: RegExp,
  text: string,
  by: string,
) => string;

function accepted(to: string): boolean {
  if (to[0] !== '-' || to === '--') return true;
  const expansion = NODE_OPTION_ALIASES.get(to);
  return expansion === undefined
    ? NODE_OPTIONS.get(to)?.inNodeOptions === true
    : allAccepted(expansion, to);
}

function allAccepted(expansion: readonly string[], but?: string): boolean {
  for (let index = 0; index < expansion.length; index++) {
    const next = expansion[index] as string;
    if (next !== but && !accepted(next)) return false;
  }
  return true;
}

export function allowedFlags(): readonly string[] {
  const allowed: string[] = [];
  NODE_OPTIONS.forEach(({ type, inNodeOptions }, name) => {
    if (!inNodeOptions) return;
    push(allowed, name);
    if (type === 'bool' || type === 'bool+') push(allowed, replace(/^--/u, name, '--no-'));
  });
  NODE_OPTION_ALIASES.forEach((expansion, from) => {
    if (allAccepted(expansion)) push(allowed, replace(/=$| <arg>$/u, from, ''));
  });
  return allowed;
}
