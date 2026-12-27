/** `node:cluster` of a primary without workers, after Node's `internal/cluster/primary.js`: a browser gives no process to fork over a shared port. */
import { NotImplementedError, loadBuiltin, primordials } from '@riftydev/io';
import { nodeError } from '../../internal/node-validators.ts';
import workerModule from './generated/internal-cluster-worker.js';

interface Emitter {
  on(name: string, listener: (...args: unknown[]) => void): unknown;
  once(name: string, listener: () => void): unknown;
  emit(name: string, ...args: unknown[]): boolean;
}
interface Process {
  readonly argv: string[];
  readonly execArgv: string[];
  readonly env: Record<string, string | undefined>;
  nextTick(run: (...args: unknown[]) => void, ...args: unknown[]): void;
}

export function cluster(): object {
  const EventEmitter = loadBuiltin('events') as unknown as new () => Emitter;
  const process = loadBuiltin('process') as unknown as Process;
  const intercom = new EventEmitter();
  const module = new EventEmitter();
  const Worker = workerModule(primordials, (id) =>
    id === 'events' ? EventEmitter : { kEmptyObject: Object.freeze(Object.create(null)) },
  );
  Object.assign(Worker.prototype, {
    disconnect() {
      throw new NotImplementedError('cluster.Worker.disconnect');
    },
    destroy(this: { process: { kill(signal: unknown): void } }, signal: unknown) {
      this.process.kill(signal || 'SIGTERM');
    },
  });
  // A bundler renames it beside other `Worker`s.
  Object.defineProperty(Worker, 'name', { value: 'Worker', configurable: true });
  let initialized = false;
  const own = {
    isWorker: false,
    isMaster: true,
    isPrimary: true,
    Worker,
    workers: {},
    settings: {} as object,
    SCHED_NONE: 1,
    SCHED_RR: 2,
    schedulingPolicy: process.env.NODE_CLUSTER_SCHED_POLICY === 'none' ? 1 : 2,
  };
  // Assigned, as Node's: anonymous.
  const [setup, fork, disconnect] = [
    (options?: object): void => {
      const { argv, execArgv } = process;
      const settings = { args: argv.slice(2), exec: argv[1], execArgv, silent: false };
      const cluster = module as Emitter & typeof own;
      cluster.settings = { ...settings, ...cluster.settings, ...options };
      const { schedulingPolicy } = cluster;
      if (!initialized && schedulingPolicy !== 1 && schedulingPolicy !== 2) {
        initialized = true;
        const text = `Bad cluster.schedulingPolicy: ${schedulingPolicy}\nThis is caused by either a bug in Node.js or incorrect usage of Node.js internals.\nPlease open an issue with this stack trace at https://github.com/nodejs/node/issues\n`;
        throw new (nodeError(Error, 'ERR_INTERNAL_ASSERTION', () => text))();
      }
      initialized = true;
      process.nextTick((set) => module.emit('setup', set), cluster.settings);
    },
    (_env?: unknown): never => {
      throw new NotImplementedError('cluster.fork', 'no process shares its port with another');
    },
    (callback?: unknown): void => {
      process.nextTick(() => intercom.emit('disconnect'));
      if (typeof callback === 'function') intercom.once('disconnect', callback as () => void);
    },
  ];
  return Object.assign(module, own, {
    setupPrimary: setup,
    setupMaster: setup,
    fork,
    disconnect,
  });
}
