// What `@parcel/watcher` reports of each step. How the events fall into batches is timing: those of one
// path are put together here as it does within a batch. No step waits for a time: a mark written after
// it is the last thing the watcher tells of.
const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const watcher = require('@parcel/watcher');

const steps = {
  'new file': (r) => fs.writeFileSync(`${r}/n.js`, '1'),
  write: (r) => fs.writeFileSync(`${r}/a.js`, 'a changed'),
  'a write that leaves the size and the times': (r) => {
    fs.writeFileSync(`${r}/a.js`, 'A.js');
    fs.utimesSync(`${r}/a.js`, 1, 1);
  },
  utimes: (r) => fs.utimesSync(`${r}/a.js`, 1e9, 1e9),
  chmod: (r) => fs.chmodSync(`${r}/a.js`, 0o600),
  'chmod to the mode it has': (r) => fs.chmodSync(`${r}/a.js`, fs.statSync(`${r}/a.js`).mode),
  'chown to the owner it has': (r) => fs.chownSync(`${r}/a.js`, process.getuid(), process.getgid()),
  'chmod a directory': (r) => fs.chmodSync(`${r}/d`, 0o700),
  'chmod the root': (r) => fs.chmodSync(r, 0o711),
  unlink: (r) => fs.unlinkSync(`${r}/a.js`),
  rename: (r) => fs.renameSync(`${r}/a.js`, `${r}/z.js`),
  'atomic save': (r) => {
    fs.writeFileSync(`${r}/a.js.tmp`, 'new');
    fs.renameSync(`${r}/a.js.tmp`, `${r}/a.js`);
  },
  'rename onto a file': (r) => fs.renameSync(`${r}/d/f.js`, `${r}/a.js`),
  'delete and create': (r) => {
    fs.unlinkSync(`${r}/a.js`);
    fs.writeFileSync(`${r}/a.js`, 'again');
  },
  'three files': (r) => {
    for (const name of ['c', 'b', 'B']) fs.writeFileSync(`${r}/${name}.txt`, name);
  },
  mkdir: (r) => fs.mkdirSync(`${r}/d2`),
  'mkdir, later a file in it': async (r, seen) => {
    fs.mkdirSync(`${r}/d2`);
    await seen('d2');
    fs.writeFileSync(`${r}/d2/x`, '1');
    await seen('d2/x');
  },
  'mkdir and a file at once': (r) => {
    fs.mkdirSync(`${r}/d2`);
    fs.writeFileSync(`${r}/d2/x`, '1');
  },
  'nested write': (r) => fs.writeFileSync(`${r}/d/e/deep.js`, '2'),
  'rm -r': (r) => fs.rmSync(`${r}/d`, { recursive: true }),
  'rm -r and mkdir': (r) => {
    fs.rmSync(`${r}/d`, { recursive: true });
    fs.mkdirSync(`${r}/d`);
  },
  'rename a directory': (r) => fs.renameSync(`${r}/d`, `${r}/k`),
  symlink: (r) => fs.symlinkSync('a.js', `${r}/l.js`),
  'ignored paths and globs': (r) => {
    for (const name of ['skip/s.js', 'x.log', 'd/x.log', 'own/o.js', 'b.js', 'e.ts', 'é.ts'])
      fs.writeFileSync(`${r}/${name}`, '2');
  },
};

const newProject = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'watched-')));
  for (const dir of ['d/e', 'skip', 'own']) fs.mkdirSync(`${root}/${dir}`, { recursive: true });
  for (const file of ['a.js', 'd/f.js', 'd/e/deep.js', 'skip/s.js', 'own/o.js'])
    fs.writeFileSync(`${root}/${file}`, file);
  fs.utimesSync(`${root}/a.js`, 1, 1);
  return root;
};
const listed = (root, events) =>
  events.map(({ type, path: at }) => `${type} ${path.relative(root, at) || '.'}`);

/** `src/Event.hh`: made and gone is nothing, gone and made an update. */
function merged(heard) {
  const paths = new Map();
  for (const event of heard) {
    const at = event.indexOf(' ');
    const [type, name] = [event.slice(0, at), event.slice(at + 1)];
    const state = paths.get(name) ?? { created: false, deleted: false };
    paths.set(name, state);
    if (type === 'delete') state.deleted = true;
    else if (type === 'create' && !state.deleted) state.created = true;
    else if (type === 'create') state.deleted = false;
  }
  return [...paths]
    .filter(([, { created, deleted }]) => !(created && deleted))
    .map(([name, { created, deleted }]) => {
      const type = created ? 'create' : deleted ? 'delete' : 'update';
      return `${type} ${name}`;
    })
    .sort();
}

/** rifty's looks are its batches: an event told twice is not put together here. */
const told = (heard) => (process.platform === 'linux' ? merged(heard) : heard.sort());

/** Subscribes; `seen(name)`: an event of the path has come. */
async function watch(root, options) {
  const heard = [];
  const waits = new Set();
  const mine = (error, events) => {
    heard.push(...(error ? [String(error)] : listed(root, events)));
    for (const check of waits) check();
  };
  const { unsubscribe } = await watcher.subscribe(root, mine, options);
  const seen = (name) =>
    new Promise((resolve) => {
      const check = () => {
        if (!heard.some((event) => event.slice(event.indexOf(' ') + 1) === name)) return;
        waits.delete(check);
        resolve();
      };
      waits.add(check);
      check();
    });
  return { heard, mine, seen, unsubscribe };
}

async function stepRow(name, step) {
  const root = newProject();
  const { heard, seen, unsubscribe } = await watch(root, {
    ignore: ['skip', 'skip', '**/*.log', '**/?.ts', /^own/],
  });
  await step(root, seen);
  fs.writeFileSync(`${root}/mark`, '');
  await seen('mark');
  await unsubscribe();
  fs.rmSync(root, { recursive: true });
  return [name, told(heard).filter((event) => event !== 'create mark')];
}

const failure = async (act) => {
  try {
    return JSON.stringify(await act());
  } catch (error) {
    return `${error.name}: ${error.message}${error.code ? ` ${error.code}` : ''}`;
  }
};

const others = {
  'the root removed': async (root) => {
    const { heard, seen, unsubscribe } = await watch(root);
    fs.rmSync(root, { recursive: true });
    await seen('.');
    await unsubscribe();
    return told(heard);
  },
  'the root made again': async (root) => {
    const first = await watch(root);
    fs.rmSync(root, { recursive: true });
    fs.mkdirSync(root);
    await first.seen('.');
    // Natively one watch serves all of the same options: another list, another watch.
    const second = await watch(root, { ignore: ['none'] });
    fs.writeFileSync(`${root}/new`, '');
    await second.seen('new');
    await second.unsubscribe();
    await first.unsubscribe();
    return told(first.heard);
  },
  'two functions, each ends the other': async (root) => {
    const calls = [];
    const subscribed = [];
    const both = new Promise((resolve) => {
      for (const at of [0, 1])
        subscribed[at] = watcher.subscribe(root, async () => {
          calls.push(at);
          await (await subscribed[1 - at]).unsubscribe();
          if (calls.length === 2) resolve();
        });
    });
    await Promise.all(subscribed);
    fs.writeFileSync(`${root}/new`, '');
    await both;
    return calls.sort();
  },
  'a path named twice in ignore': async (root) => {
    const calls = [];
    const mine = () => calls.push('mine');
    await watcher.subscribe(root, mine, { ignore: ['x', 'x'] });
    await watcher.unsubscribe(root, mine, { ignore: ['x'] });
    const { seen, unsubscribe } = await watch(root);
    fs.writeFileSync(`${root}/new`, '');
    await seen('new');
    await unsubscribe();
    return calls;
  },
  'one function twice, then its first subscription ended': async (root) => {
    const calls = [];
    let mine;
    const called = new Promise((resolve) => {
      mine = () => resolve(calls.push('mine'));
    });
    const first = await watcher.subscribe(root, mine);
    await watcher.subscribe(root, mine);
    const { seen, unsubscribe } = await watch(root);
    fs.writeFileSync(`${root}/one`, '');
    await called;
    const ended = await first.unsubscribe();
    fs.writeFileSync(`${root}/two`, '');
    await seen('two');
    await new Promise(setImmediate);
    await unsubscribe();
    return [...calls, ended, await first.unsubscribe()];
  },
  // Which one ends first the native thread pool decides (`binding.test.ts`).
  'three calls at once': async (root) => {
    const mine = () => {};
    const calls = ['subscribe', 'unsubscribe', 'subscribe'].map((name) =>
      watcher[name](root, mine),
    );
    const answers = await Promise.all(calls.map((call) => failure(() => call)));
    await watcher.unsubscribe(root, mine);
    return answers;
  },
  'one function again, its root gone': async (root) => {
    const { mine, seen, unsubscribe } = await watch(root);
    fs.rmSync(root, { recursive: true });
    await seen('.');
    const again = await failure(() => watcher.subscribe(root, mine));
    await unsubscribe();
    return again;
  },
  'the call': async (root) => {
    const store = new AsyncLocalStorage();
    let told;
    const call = new Promise((resolve) => {
      told = resolve;
    });
    const { unsubscribe } = await store.run('mine', () =>
      watcher.subscribe(root, (...args) => told([args.length, args[0], args[1], store.getStore()])),
    );
    fs.writeFileSync(`${root}/a.js`, '2');
    const [length, error, events, stored] = await call;
    await unsubscribe();
    return [length, error, Object.keys(events[0]).join(), String(stored)];
  },
  'a callback that throws': async (root) => {
    const messages = new Set();
    const onUncaught = ({ message }) => messages.add(message);
    process.on('uncaughtException', onUncaught);
    const throwing = await watcher.subscribe(root, () => {
      throw new Error('mine');
    });
    const { seen, unsubscribe } = await watch(root);
    fs.writeFileSync(`${root}/new`, '');
    await seen('new');
    while (messages.size === 0) await new Promise(setImmediate);
    await throwing.unsubscribe();
    await unsubscribe();
    return [...messages];
  },
  snapshots: async (root) => {
    const file = `${root}-snapshot`;
    // A number below 0 is the time of the call.
    const early = new Date(-1000);
    fs.utimesSync(`${root}/d/e/deep.js`, early, early);
    const order = [];
    const writing = watcher.writeSnapshot(root, file, { ignore: ['skip'] });
    writing.then(() => order.push('snapshot'));
    Promise.resolve().then(() => order.push('microtask'));
    const written = await writing;
    const [count, ...entries] = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    const before1970 = /deep\.js(\d+)/.exec(entries.join())[1];
    const same = await watcher.getEventsSince(root, file, { ignore: ['skip'] });
    fs.utimesSync(`${root}/a.js`, 2, 2);
    fs.utimesSync(`${root}/d`, 1, 1);
    fs.unlinkSync(`${root}/d/f.js`);
    fs.writeFileSync(`${root}/ä.js`, '');
    const since = listed(root, await watcher.getEventsSince(root, file));
    fs.rmSync(file);
    const plain = (entry) =>
      entry.replaceAll(root, '').replace(/^\d+/, '').replace(/\d+ /, '<ns> ');
    return [written, count, entries.map(plain).sort(), before1970, same, since, order];
  },
  refusals: async (root) => {
    const none = () => {};
    const file = `${root}-refused`;
    fs.symlinkSync(root, `${root}-link`);
    const answers = {
      'no directory': await failure(() => watcher.subscribe('/nope/x', none)),
      'a file': await failure(() => watcher.subscribe(`${root}/a.js`, none)),
      'a link': await failure(() => watcher.subscribe(`${root}-link`, none)),
      'no callback': await failure(() => watcher.subscribe(root)),
      'options 1': await failure(() => watcher.subscribe(root, none, 1)),
      'options null': await failure(() => watcher.subscribe(root, none, null)),
      'not subscribed': await failure(() => watcher.unsubscribe(root, none)),
      'a snapshot of no directory': await failure(() => watcher.writeSnapshot('/nope', file)),
      'a snapshot nowhere': await failure(() => watcher.writeSnapshot(root, '/nope/s')),
      'a snapshot onto a directory': await failure(() => watcher.writeSnapshot(root, `${root}/d`)),
      'since no snapshot': await failure(() => watcher.getEventsSince(root, '/nope/s')),
      'since, no name': await failure(() => watcher.getEventsSince(root)),
    };
    fs.unlinkSync(`${root}-link`);
    return Object.entries(answers).map((row) => row.join(' -> ').replaceAll(root, '<root>'));
  },
};

(async () => {
  const rows = Object.entries(steps).map(([name, step]) => stepRow(name, step));
  for (const [name, row] of Object.entries(others)) {
    const root = newProject();
    // The rest is over with the steps: a throwing callback is the process's business.
    rows.push(row(root).then((answer) => [name, answer]));
  }
  console.log(JSON.stringify(Object.fromEntries(await Promise.all(rows)), null, 1));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
