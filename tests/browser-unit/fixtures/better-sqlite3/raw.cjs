// Argument: the installed name. What `better-sqlite3` says and does, on a file, in one process and between two.
const { execFile, fork } = require('node:child_process');
const fs = require('node:fs');
const name = process.argv[2];
const Database = require(name);
const file = `${name}.db`;

const say = (what, run) => {
  try {
    const json = JSON.stringify(run(), (_, v) => (typeof v === 'bigint' ? `${v}n` : v));
    console.log(what, json);
  } catch (error) {
    console.log(what, 'threw', error.name, error.code, error.message);
  }
};

if (process.argv[3] === 'hold') {
  const db = new Database(file);
  db.exec('begin immediate; delete from t');
  process.send('held');
  setInterval(() => db.open, 1000);
} else if (process.argv[3] === 'count') {
  const db = new Database(file, { fileMustExist: true });
  say('another process', () => [
    db.prepare('select count(*) from t').pluck().get(),
    db.pragma('integrity_check', { simple: true }),
  ]);
} else {
  const db = new Database(file, { timeout: 200 });
  db.exec('create table t(a integer primary key, b text unique, c blob)');
  const insert = db.prepare('insert into t(b, c) values(?, ?)');
  say('run', () => insert.run('x', Buffer.from([1, 2])));
  say('unique', () => insert.run('x', null));
  say('transaction', () => {
    db.transaction(() => {
      for (let k = 0; k < 2000; k++) insert.run(`r${k}`, null);
    })();
    db.transaction(() => {
      insert.run('back', null);
      throw new Error('back');
    })();
  });
  say('columns', () => db.prepare('select * from t').columns());
  say('blob', () => {
    const { c } = db.prepare('select c from t').get();
    return [Buffer.isBuffer(c), ...c];
  });
  say('bigint', () => db.prepare('select 9007199254740993 a').safeIntegers().get());
  db.function('twice', (x) => x * 2);
  db.aggregate('longest', { start: '', step: (a, b) => (b.length > a.length ? b : a) });
  say('functions', () => db.prepare('select twice(21) f, longest(b) l from t').get());
  say('iterate', () => {
    for (const row of db.prepare('select a from t').iterate()) if (row.a === 3) return row;
  });
  say('readonly', () => new Database(file, { readonly: true }).exec('delete from t'));
  say('missing', () => new Database('none.db', { fileMustExist: true }));
  const second = new Database(file, { timeout: 0 });
  db.exec('begin immediate');
  say('busy', () => second.exec('delete from t'));
  say('beside', () => second.prepare('select count(*) c from t').get());
  db.exec('commit');
  second.close();

  const copy = db.serialize();
  for (let k = 0; k < 64; k++)
    new Database(':memory:').exec('create table big as select zeroblob(1e6) b');
  say('serialize', () => new Database(copy).prepare('select count(*) c from t').get());
  db.backup(`${name}.copy.db`)
    .then(() => new Database(`${name}.copy.db`).prepare('select count(*) c from t').get())
    .then((row) => say('backup', () => row))
    .then(() => {
      const holder = fork(__filename, [name, 'hold']);
      holder.on('message', () => {
        const from = Date.now();
        say('held by another', () => db.exec('delete from t'));
        const waited = Date.now() - from;
        console.log('waited', waited > 150 && waited < 5000);
        say('read beside it', () => db.prepare('select count(*) c from t').get());
        holder.kill('SIGKILL');
      });
      holder.on('exit', (code, signal) => {
        console.log('holder', code, signal);
        say('after it', () => insert.run('after', null).changes);
        execFile(process.execPath, [__filename, name, 'count'], (_, out) => {
          console.log(out.trim());
          db.close();
          say('closed', () => db.prepare('select 1'));
          say('files', () => fs.readdirSync('.').filter((entry) => entry.startsWith(`${name}.`)));
        });
      });
    });
}
