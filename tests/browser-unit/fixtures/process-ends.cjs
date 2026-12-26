// Each way a process ends, with everything already due to it: what still comes?
// Not here: a rejection, which rifty hears after what was due (compat process.md, `unhandledRejection`
// vs an already-queued Node callback).
const { fork } = require('node:child_process');
const { writeSync } = require('node:fs');
const say = (text) => writeSync(1, `${text}\n`);
const [, , role, end] = process.argv;
const ENDS = {
  exit: () => process.exit(3),
  reallyExit: () => process.reallyExit(4),
  signal: () => process.kill(process.pid, 'SIGTERM'),
  throw: () => {
    throw new Error('boom');
  },
  'exit, _exiting cleared': () => {
    process.on('exit', () => {
      process._exiting = false;
      process.nextTick(() => say('  tick of a cleared exit'));
    });
    process.exit(5);
  },
  'listener throws': () => {
    process.on('uncaughtException', () => {
      throw new Error('again');
    });
    throw new Error('boom');
  },
  // These two go on: all of it comes.
  caught: () => {
    process.once('uncaughtException', () => say('  caught'));
    throw new Error('boom');
  },
  'called off': () => {
    process.once('exit', () => {
      throw new Error('off');
    });
    try {
      process.exit(6);
    } catch (error) {
      say(`  ${error.message}`);
      // Node: `_exiting` stays set, so no tick and no IPC message comes any more.
      setTimeout(() => process.reallyExit(8), 700);
    }
  },
};
if (role === 'child') {
  process.on('disconnect', () => process.exit(0));
  process.on('message', () => process.send('late', () => process.exit(0)));
  process.send('up');
} else if (role === 'ends') {
  const child = fork(__filename, ['child'], { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  child.once('message', () => {
    child.on('message', () => say('  child message'));
    child.on('exit', () => {
      say('  child exit');
      if (process.connected) process.disconnect();
    });
    child.on('disconnect', () => say('  child disconnect'));
    if (process.send) {
      process.on('message', () => say('  parent message'));
      process.on('disconnect', () => say('  parent disconnect'));
      process.send('ready');
    }
    child.send('speak');
    process.on('exit', (code) => {
      say(`  exit ${code}`);
      process.nextTick(() => say('  tick of exit'));
    });
    setTimeout(() => say('  timer'), 0);
    setImmediate(() => say('  immediate'));
    process.nextTick(() => say('  tick'));
    for (const from = Date.now(); Date.now() - from < 700; );
    ENDS[end]();
  });
} else {
  const runs = Object.keys(ENDS).map((name) => {
    const ends = fork(__filename, ['ends', name], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
    let out = '';
    ends.stdout.setEncoding('utf8').on('data', (chunk) => {
      out += chunk;
    });
    ends.on('message', () => ends.send('hello'));
    return new Promise((done) =>
      ends.on('close', (code, signal) =>
        done([name, ...out.split('\n').filter(Boolean).sort(), `  = ${code} ${signal}`].join('\n')),
      ),
    );
  });
  Promise.all(runs).then((blocks) => say(blocks.join('\n')));
}
