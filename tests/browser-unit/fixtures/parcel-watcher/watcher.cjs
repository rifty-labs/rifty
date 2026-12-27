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
  utimes: (r) => fs.utimesSync(`${r}/a.js`, 1e9, 1e9),
  chmod: (r) => fs.chmodSync(`${r}/a.js`, 0o600),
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
  'rename a directory': (r) => fs.renameSync(`${r}/d`, `${r}/k`),
  symlink: (r) => fs.symlinkSync('a.js', `${r}/l.js`),
  'ignored paths and globs': (r) => {
    for (const name of ['skip/s.js', 'x.log', 'd/x.log', 'own/o.js', 'b.js'])
      fs.writeFileSync(`${r}/${name}`, '2');
  },
};

const newProject = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'watched-')));
  for (const dir of ['d/e', 'skip', 'own']) fs.mkdirSync(`${root}/${dir}`, { recursive: true });
  for (const file of ['a.js', 'd/f.js', 'd/e/deep.js', 'skip/s.js', 'own/o.js'])
    fs.writeFileSync(`${root}/${file}`, file);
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

/** Subscribes; `seen(name)`: an event of the path has come. */
async function watch(root, options) {
  const heard = [];
  const waits = new Set();
  const { unsubscribe } = await watcher.subscribe(
    root,
    (error, events) => {
      heard.push(...(error ? [String(error)] : listed(root, events)));
      for (const check of waits) check();
    },
    options,
  );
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
  return { heard, seen, unsubscribe };
}

async function stepRow(name, step) {
  const root = newProject();
  const { heard, seen, unsubscribe } = await watch(root, {
    ignore: ['skip', '**/*.log', /^own/],
  });
  await step(root, seen);
  fs.writeFileSync(`${root}/mark`, '');
  await seen('mark');
  await unsubscribe();
  fs.rmSync(root, { recursive: true });
  return [name, merged(heard).filter((event) => event !== 'create mark')];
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
    return merged(heard);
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
    const written = await watcher.writeSnapshot(root, file, { ignore: ['skip'] });
    const [count, ...entries] = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    const same = await watcher.getEventsSince(root, file, { ignore: ['skip'] });
    fs.utimesSync(`${root}/a.js`, 1, 1);
    fs.utimesSync(`${root}/d`, 1, 1);
    fs.unlinkSync(`${root}/d/f.js`);
    fs.writeFileSync(`${root}/ä.js`, '');
    const since = listed(root, await watcher.getEventsSince(root, file));
    fs.rmSync(file);
    const plain = (entry) =>
      entry.replaceAll(root, '').replace(/^\d+/, '').replace(/\d+ /, '<ns> ');
    return [written, count, entries.map(plain).sort(), same, since];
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
