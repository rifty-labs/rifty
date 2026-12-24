import type { ParityCase } from '../../src/types.ts';

/** `send(message[, sendHandle[, options]][, callback])` on both ends of a fork, before and after the disconnect. */
export default {
  setup: {
    files: {
      'project/sender.cjs': `
const log = [];
const step = (name, run) => {
  try { log.push(name + ' ' + run()); } catch (e) { log.push(name + ' ' + e.name + ' ' + e.code + ' ' + e.message); }
};
const cb = (name) => (...args) => { log.push('cb ' + name + ' ' + JSON.stringify(args.map((x) => (x && x.code) || x))); };
step('callback', () => process.send('a', cb('callback')));
step('no handle', () => process.send('b', undefined, cb('no handle')));
step('options', () => process.send('c', undefined, {}, cb('options')));
step('null handle', () => process.send('d', null, undefined, cb('null handle')));
step('no callback', () => process.send('e', undefined, { swallowErrors: true, keepOpen: false }));
step('callback 5', () => process.send('f', undefined, undefined, 5));
step('options 5', () => process.send('lost', undefined, 5));
step('options null', () => process.send('lost', undefined, null));
step('handle {}', () => process.send('lost', {}, cb('lost')));
step('handle x', () => process.send('lost', 'x'));
step('no message', () => process.send(undefined, cb('lost')));
step('no arguments', () => process.send());
step('symbol', () => process.send(Symbol('x'), cb('lost')));
log.push('sync end');
process.on('error', (e) => log.push('error ' + e.code + ' ' + e.message));
setTimeout(() => {
  process.disconnect();
  step('closed', () => process.send('lost', cb('closed')));
  step('closed, no callback', () => process.send('lost'));
  step('channel', () => String(process.channel) + ' ' + process.connected);
  setTimeout(() => console.log(log.join('\\n')), 20);
}, 20);
`,
      'project/quiet.cjs':
        "process.on('message', (m) => { if (m === 'end') process.disconnect(); });",
    },
  },
  cwd: '/project',
  code: `
const { fork } = require('node:child_process');
const run = (file, drive) => new Promise((resolve) => {
  const child = fork(file, [], { silent: true });
  const got = [];
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('message', (m) => got.push(m));
  child.on('error', (e) => console.log('error', e.code, e.message));
  drive?.(child);
  child.on('close', (code) => { console.log(file, code, JSON.stringify(got)); process.stdout.write(out); resolve(child); });
});
(async () => {
  await run('sender.cjs');
  const child = await run('quiet.cjs', (c) => {
    const cb = (name) => (...args) => console.log('parent', name, args);
    console.log(c.send('1', cb('callback')), c.send('2', undefined, cb('no handle')), c.send('3', undefined, {}, cb('options')));
    for (const args of [['x', undefined, 5], ['x', {}], [undefined, cb('lost')]]) {
      try { c.send(...args); } catch (e) { console.log(e.name, e.code, e.message); }
    }
    console.log(c.send('end', undefined, undefined, 5));
  });
  console.log(child.connected, child.channel, child.send('late', (e) => console.log('late', e.code, e.message)));
  console.log(child.send('late'));
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
} satisfies ParityCase;
