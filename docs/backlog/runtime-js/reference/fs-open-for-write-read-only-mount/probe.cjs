const fs = require('node:fs');
const C = fs.constants;
// rifty: the runner's read-only twin mount `/ro`; Node: a read-only bind mount named by RO_MOUNT.
const RO = fs.existsSync('/ro/f') ? '/ro' : process.env.RO_MOUNT;
if (fs.readdirSync('.').length !== 0) throw new Error('not a scratch directory');
const say = (e) =>
  [
    e.name,
    e.code,
    e.syscall,
    String(e.message)
      .replaceAll(RO, '<ro>')
      .replace(/(.)\1{40,}/gu, '$1…'),
  ].join('|');
const sync = (run) => {
  try {
    const r = run();
    return r === undefined ? 'ok' : String(r);
  } catch (e) {
    return say(e);
  }
};
const row = (...cells) => console.log(cells.join(' ## '));
const wrote = (fd) => {
  const r = `opened, write: ${sync(() => fs.writeSync(fd, 'Z'))}`;
  fs.closeSync(fd);
  return r;
};
(async () => {
  // 1. An open for writing on a read-only mount: `f` is there, `new` is not.
  for (const name of ['f', 'new', 'f/x'])
    for (const [label, flags] of [
      ['r', 'r'],
      ['r+', 'r+'],
      ['a', 'a'],
      ['a+', 'a+'],
      ['ax', 'ax'],
      ['w', 'w'],
      ['wx', 'wx'],
      ['O_WRONLY', C.O_WRONLY],
      ['O_RDWR', C.O_RDWR],
      ['O_WRONLY|O_TRUNC', C.O_WRONLY | C.O_TRUNC],
    ])
      row(
        'ro',
        'openSync',
        name,
        label,
        sync(() => wrote(fs.openSync(`${RO}/${name}`, flags))),
      );
  for (const flags of ['r+', 'a']) {
    row(
      'ro',
      'promises.open',
      'f',
      flags,
      await fs.promises.open(`${RO}/f`, flags).then(async (h) => {
        await h.close();
        return 'opened';
      }, say),
    );
    row(
      'ro',
      'createWriteStream',
      'f',
      flags,
      await new Promise((done) => {
        const said = [];
        const s = fs.createWriteStream(`${RO}/f`, { flags });
        s.on('open', () => said.push('open'));
        s.on('error', (e) => said.push(say(e)));
        s.on('close', () => done(said.join(' then ')));
        s.end('Z');
      }),
    );
  }
  row(
    'ro',
    'appendFileSync',
    'f',
    '',
    sync(() => fs.appendFileSync(`${RO}/f`, 'Z')),
  );
  row(
    'ro',
    'appendFileSync',
    'f',
    'no bytes',
    sync(() => fs.appendFileSync(`${RO}/f`, '')),
  );
  row(
    'ro',
    'accessSync',
    'f',
    'W_OK',
    sync(() => fs.accessSync(`${RO}/f`, C.W_OK)),
  );
  // 2. NAME_MAX and PATH_MAX.
  fs.mkdirSync('d');
  for (const [label, name] of [
    ['255 a', 'a'.repeat(255)],
    ['256 a', 'a'.repeat(256)],
    ['85 €, 255 bytes', '€'.repeat(85)],
    ['86 €, 258 bytes', '€'.repeat(86)],
    ['63 𝄞, 252 bytes', '𝄞'.repeat(63)],
    ['64 𝄞, 256 bytes', '𝄞'.repeat(64)],
    ['300 a', 'a'.repeat(300)],
  ]) {
    row(
      'name',
      'statSync, missing',
      label,
      sync(() => fs.statSync(name).size),
    );
    row(
      'name',
      'openSync w',
      label,
      sync(() => fs.closeSync(fs.openSync(name, 'w'))),
    );
    row(
      'name',
      'mkdirSync',
      label,
      sync(() => fs.mkdirSync(`d/${name}`)),
    );
  }
  const deep = (n) => `${'./'.repeat((n - 1) / 2)}p`;
  for (const n of [4095, 4097])
    row(
      'path',
      'statSync, missing',
      `${n} bytes`,
      sync(() => fs.statSync(deep(n)).size),
    );
  // 3. Flags and paths that are none.
  fs.writeFileSync('here', 'H');
  for (const [label, flags] of [
    ["'zz'", 'zz'],
    ["''", ''],
    ['1.5', 1.5],
    ['NaN', Number.NaN],
    ['-1', -1],
    ['2**31', 2 ** 31],
    ['null', null],
    ['undefined', undefined],
    ['{}', {}],
    ['true', true],
  ])
    for (const name of ['here', 'gone']) {
      row(
        'flags',
        'openSync',
        name,
        label,
        sync(() => fs.closeSync(fs.openSync(name, flags))),
      );
      row(
        'flags',
        'promises.open',
        name,
        label,
        await (async () => {
          const h = await fs.promises.open(name, flags);
          await h.close();
          return 'ok';
        })().catch(say),
      );
      row(
        'flags',
        'open',
        name,
        label,
        await new Promise((done) => {
          try {
            fs.open(name, flags, (e, fd) => {
              if (!e) fs.closeSync(fd);
              done(e ? `cb ${say(e)}` : 'cb ok');
            });
          } catch (e) {
            done(`throws ${say(e)}`);
          }
        }),
      );
    }
  for (const [label, path] of [
    ['{}', {}],
    ['123', 123],
    ['null', null],
    ['undefined', undefined],
    ["'a\\0b'", 'a\0b'],
  ]) {
    row(
      'notpath',
      'openSync',
      label,
      sync(() => fs.openSync(path, 'r')),
    );
    row(
      'notpath',
      'readFileSync',
      label,
      sync(() => fs.readFileSync(path)),
    );
    row(
      'notpath',
      'promises.open',
      label,
      await (async () => {
        await fs.promises.open(path, 'r');
        return 'ok';
      })().catch(say),
    );
  }
})();
