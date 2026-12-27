import type { ParityCase } from '../../src/types.ts';

/** `node:cluster` of a program that starts no worker: log4js listens on it, others ask who they are. */
export default {
  kind: 'cjs',
  code: `
const cluster = require('node:cluster');
for (const key of Object.keys(cluster)) if (!key.startsWith('_')) console.log(key, typeof cluster[key], typeof cluster[key] === 'function' ? cluster[key].length : cluster[key]);
console.log(cluster instanceof require('node:events'), cluster.setupMaster === cluster.setupPrimary, cluster.worker);
const heard = () => console.log('message');
cluster.on('message', heard);
console.log(cluster.listenerCount('message'), cluster.removeListener('message', heard) === cluster, cluster.listenerCount('message'));
cluster.schedulingPolicy = 44;
try { cluster.setupPrimary(); } catch (error) { console.log(error.name, error.code, error.message); }
cluster.on('setup', (settings) => console.log('setup', Object.keys(settings), settings.silent, settings === cluster.settings, settings.args));
cluster.setupPrimary({ args: ['x'] });
console.log(cluster.settings.args);
cluster.setupPrimary({ silent: true });
cluster.disconnect(() => console.log('disconnect', cluster.settings.silent, cluster.settings.args));
const worker = cluster.Worker({ id: 3, state: 'x', process: Object.assign(new (require('node:events'))(), { connected: true, exitCode: null, signalCode: null, send: (...sent) => sent, kill: (signal) => console.log('kill', signal) }) });
console.log(cluster.Worker.name, worker instanceof cluster.Worker, worker.id, worker.state, worker.isDead(), worker.isConnected(), worker.send(1, 2));
worker.on('message', (...got) => console.log('worker', got));
worker.process.emit('message', 1);
worker.kill();
`,
} satisfies ParityCase;
