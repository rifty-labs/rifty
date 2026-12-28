/**
 * Port of Node.js v24.16.0 `lib/internal/process/{per_thread,report}.js` (`ref`, `unref`, `report`),
 * Copyright Node.js contributors, MIT (`generated/node.LICENSE`), and what of `process` refuses by name.
 */
import { NotImplementedError, isSignalName, loadBuiltin } from '@riftydev/io';
import { ERR_INVALID_ARG_TYPE, validators } from '../../internal/node-validators.ts';
import { cpuUsageAs } from '../cpu-usage.ts';
import { unknownSignal } from '../process-kill.ts';

type Refable = Record<PropertyKey, unknown> | null | undefined;
function call(target: Refable, name: 'ref' | 'unref'): void {
  if (target === null || target === undefined) return;
  const fn = target[Symbol.for(`nodejs.${name}`)] || target[name];
  if (typeof fn === 'function') Reflect.apply(fn, target, []);
}

export const processMembers = {
  ref(maybeRefable: Refable): void {
    call(maybeRefable, 'ref');
  },
  unref(maybeRefable: Refable): void {
    call(maybeRefable, 'unref');
  },
  /** libuv's answer where nothing limits the process. */
  availableMemory(): number {
    return (loadBuiltin('os') as { freemem(): number }).freemem();
  },
  /** Every thread of a program is a realm, with its own clock. */
  threadCpuUsage(prevValue: Parameters<typeof cpuUsageAs>[1]): object {
    return cpuUsageAs('process.threadCpuUsage', prevValue);
  },
  resourceUsage(): never {
    throw new NotImplementedError(
      'process.resourceUsage',
      'no page reads peak memory, page faults or context switches',
    );
  },
};

const refuse = (name: string): never => {
  throw new NotImplementedError(`process.report.${name}`, 'a page has no diagnostic report');
};
const settings = {
  directory: '',
  filename: '',
  compact: false,
  excludeNetwork: false,
  signal: 'SIGUSR2',
  excludeEnv: false,
};
/** What asks for a report later is refused as it is asked. */
const trigger = (name: string, value: unknown): void => {
  validators.validateBoolean(value, 'trigger');
  if (value) refuse(name);
};

export const report = {
  writeReport(file: unknown, err: unknown): never {
    const error = typeof file === 'object' && file !== null ? file : err;
    if (error !== file && file !== undefined) validators.validateString(file, 'file');
    if (error !== undefined) validators.validateObject(error, 'err');
    return refuse('writeReport');
  },
  getReport(err: unknown): never {
    if (err !== undefined) validators.validateObject(err, 'err');
    return refuse('getReport');
  },
  get directory() {
    return settings.directory;
  },
  set directory(value) {
    validators.validateString(value, 'directory');
    settings.directory = value;
  },
  get filename() {
    return settings.filename;
  },
  set filename(value) {
    validators.validateString(value, 'filename');
    settings.filename = value;
  },
  get compact() {
    return settings.compact;
  },
  set compact(value) {
    validators.validateBoolean(value, 'compact');
    settings.compact = value;
  },
  get excludeNetwork() {
    return settings.excludeNetwork;
  },
  set excludeNetwork(value) {
    validators.validateBoolean(value, 'excludeNetwork');
    settings.excludeNetwork = value;
  },
  get signal() {
    return settings.signal;
  },
  set signal(value) {
    if (typeof value !== 'string') throw new ERR_INVALID_ARG_TYPE('signal', 'string', value);
    if (!isSignalName(value)) throw unknownSignal(value);
    settings.signal = value;
  },
  get reportOnFatalError() {
    return false;
  },
  set reportOnFatalError(value) {
    trigger('reportOnFatalError', value);
  },
  get reportOnSignal() {
    return false;
  },
  set reportOnSignal(value) {
    trigger('reportOnSignal', value);
  },
  get reportOnUncaughtException() {
    return false;
  },
  set reportOnUncaughtException(value) {
    trigger('reportOnUncaughtException', value);
  },
  get excludeEnv() {
    return settings.excludeEnv;
  },
  set excludeEnv(value) {
    validators.validateBoolean(value, 'excludeEnv');
    settings.excludeEnv = value;
  },
};
