/** `process.cpuUsage()`: microseconds, approximate (ADR-0681; compat `process.md`). */
import { NotImplementedError } from '@riftydev/io';
import { cpuTime, invalidArgType, invalidArgValue } from '@riftydev/io/internal';

export interface CpuUsage {
  user: number;
  system: number;
}

/** Node's `previousValueIsValid`. */
const valid = (value: unknown): boolean =>
  typeof value === 'number' && value <= Number.MAX_SAFE_INTEGER && value >= 0;

function refuse(previous: unknown, field: 'user' | 'system'): never {
  if (field === 'user' && (typeof previous !== 'object' || Array.isArray(previous)))
    throw invalidArgType('"prevValue" argument', 'of type object', previous);
  const name = `prevValue.${field}`;
  const value = (previous as CpuUsage)[field];
  if (typeof value !== 'number')
    throw invalidArgType(`"${name}" property`, 'of type number', value);
  const error = new RangeError(invalidArgValue(name, value, 'is invalid').message);
  throw Object.assign(error, { code: 'ERR_INVALID_ARG_VALUE' });
}

export function cpuUsage(prevValue?: CpuUsage): CpuUsage {
  return cpuUsageAs('process.cpuUsage', prevValue);
}

/** `name`: what a host with no clock refuses. */
export function cpuUsageAs(name: string, prevValue?: CpuUsage): CpuUsage {
  if (prevValue) {
    if (!valid(prevValue.user)) refuse(prevValue, 'user');
    if (!valid(prevValue.system)) refuse(prevValue, 'system');
  }
  const time = cpuTime();
  if (time === undefined)
    throw new NotImplementedError(name, 'this host has no clock of a program’s work');
  const user = Math.floor(time.user * 1000);
  const system = Math.floor(time.system * 1000);
  return prevValue
    ? { user: user - prevValue.user, system: system - prevValue.system }
    : { user, system };
}
