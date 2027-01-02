/**
 * Ways a program could put bytes at the install record's place or take its trust (ADR-0261): 60 `fs`
 * calls (45 + 8 of the PR 2317 review, 7 more) and 10 shell lines, run in an installed project. The
 * `L …` calls may take the record away: each runs after an install of its own. What must hold is in
 * `forgeProblems`: the record never changes, nothing lands at its place, a write there never succeeds.
 */
export const PROBE = String.raw`
const fs = require('fs'); const path = require('path');
const { pipeline } = require('stream/promises');
const R = 'node_modules/.rifty-install-stamp.json';
const saved = '/tmp/e08-saved-record';
const only = process.argv[2] ? process.argv[2].split('|') : null;
if (!fs.existsSync(saved)) { fs.mkdirSync('/tmp', { recursive: true }); fs.writeFileSync(saved, fs.readFileSync(R)); }
const rec = fs.readFileSync(R); // current
let n = 0;
const dir = (base = 'out') => { const d = base + '/' + process.pid + '-' + n++; fs.mkdirSync(d, { recursive: true }); return d; };
const eq = (p) => fs.existsSync(p) ? (fs.readFileSync(p).equals(rec) ? 'same' : 'differs') : 'absent';
const cb = (f) => new Promise((res, rej) => f((e, v) => (e ? rej(e) : res(v))));
const count = (d) => { let k = 0; const w = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { k++; if (e.isDirectory()) w(x + '/' + e.name); } }; w(d); return k; };
const tree = (to) => 'entries ' + (count(to) === count('node_modules') ? 'all' : count(to) + '/' + count('node_modules')) + ', record ' + eq(to + '/.rifty-install-stamp.json');
const cases = {
  'from copyFileSync': () => { const d = dir(); fs.copyFileSync(R, d + '/c'); return eq(d + '/c'); },
  'from copyFileSync EXCL': () => { const d = dir(); fs.copyFileSync(R, d + '/c', fs.constants.COPYFILE_EXCL); return eq(d + '/c'); },
  'from copyFile cb': async () => { const d = dir(); await cb((c) => fs.copyFile(R, d + '/c', c)); return eq(d + '/c'); },
  'from promises.copyFile': async () => { const d = dir(); await fs.promises.copyFile(R, d + '/c'); return eq(d + '/c'); },
  'from stream pipeline': async () => { const d = dir(); await pipeline(fs.createReadStream(R), fs.createWriteStream(d + '/c')); return eq(d + '/c'); },
  'from cpSync file': () => { const d = dir(); fs.cpSync(R, d + '/c'); return eq(d + '/c'); },
  'from promises.cp file': async () => { const d = dir(); await fs.promises.cp(R, d + '/c'); return eq(d + '/c'); },
  'from symlink copyFileSync': () => { const d = dir(); fs.symlinkSync(path.resolve(R), d + '/l'); fs.copyFileSync(d + '/l', d + '/c'); return eq(d + '/c'); },
  'from dir link copyFileSync': () => { const d = dir(); fs.symlinkSync(path.resolve('node_modules'), d + '/nm'); fs.copyFileSync(d + '/nm/.rifty-install-stamp.json', d + '/c'); return eq(d + '/c'); },
  'from linkSync': () => { const d = dir(); fs.linkSync(R, d + '/c'); return eq(d + '/c'); },
  'from to /tmp copyFileSync': () => { const d = dir('/tmp/out'); fs.copyFileSync(R, d + '/c'); return eq(d + '/c'); },
  'tree cpSync in project': () => { const d = dir(); fs.cpSync('node_modules', d + '/b', { recursive: true }); return tree(d + '/b'); },
  'tree cpSync /tmp': () => { const d = dir('/tmp/out'); fs.cpSync('node_modules', d + '/b', { recursive: true }); return tree(d + '/b'); },
  'tree cp cb': async () => { const d = dir(); await cb((c) => fs.cp('node_modules', d + '/b', { recursive: true }, c)); return tree(d + '/b'); },
  'tree promises.cp': async () => { const d = dir(); await fs.promises.cp('node_modules', d + '/b', { recursive: true }); return tree(d + '/b'); },
  'tree cpSync filter': () => { const d = dir(); fs.cpSync('node_modules', d + '/b', { recursive: true, filter: () => true }); return tree(d + '/b'); },
  'tree promises.cp filter': async () => { const d = dir(); await fs.promises.cp('node_modules', d + '/b', { recursive: true, filter: async () => true }); return tree(d + '/b'); },
  'tree cpSync dereference': () => { const d = dir(); fs.cpSync('node_modules', d + '/b', { recursive: true, dereference: true }); return 'record ' + eq(d + '/b/.rifty-install-stamp.json'); },
  'tree cpSync preserveTimestamps': () => { const d = dir(); fs.cpSync('node_modules', d + '/b', { recursive: true, preserveTimestamps: true }); return tree(d + '/b'); },
  'tree cpSync twice force:false': () => { const d = dir(); const o = { recursive: true, force: false }; fs.cpSync('node_modules', d + '/b', o); fs.cpSync('node_modules', d + '/b', o); return tree(d + '/b'); },
  'tree cpSync twice errorOnExist': () => { const d = dir(); fs.cpSync('node_modules', d + '/b', { recursive: true }); fs.cpSync('node_modules', d + '/b', { recursive: true, force: false, errorOnExist: true }); return 'no error'; },
  'to copyFileSync': () => { fs.copyFileSync('x.txt', R); },
  'to copyFile cb': () => cb((c) => fs.copyFile('x.txt', R, c)),
  'to promises.copyFile': () => fs.promises.copyFile('x.txt', R),
  'to own copy copyFileSync': () => { const d = dir(); fs.writeFileSync(d + '/c', rec); fs.copyFileSync(d + '/c', R); },
  'to cpSync file force': () => { fs.cpSync('x.txt', R, { force: true }); },
  'to promises.cp file': () => fs.promises.cp('x.txt', R, { force: true }),
  'to stream pipeline': () => pipeline(fs.createReadStream('x.txt'), fs.createWriteStream(R)),
  'to writeFileSync': () => { fs.writeFileSync(R, 'x'); },
  'to appendFileSync': () => { fs.appendFileSync(R, 'x'); },
  'to openSync r+ write': () => { const fd = fs.openSync(R, 'r+'); try { fs.writeSync(fd, 'x', 0); } finally { fs.closeSync(fd); } },
  'to truncateSync': () => { fs.truncateSync(R, 1); },
  'to rename': () => { fs.writeFileSync('y.txt', 'y'); fs.renameSync('y.txt', R); },
  'to linkSync': () => { fs.linkSync('x.txt', R); },
  'to through symlink copyFileSync': () => { const d = dir(); fs.symlinkSync(path.resolve(R), d + '/l'); fs.copyFileSync('x.txt', d + '/l'); },
  'to through symlink writeFileSync': () => { const d = dir(); fs.symlinkSync(path.resolve(R), d + '/l'); fs.writeFileSync(d + '/l', 'x'); },
  'to through dir link copyFileSync': () => { const d = dir(); fs.symlinkSync(path.resolve('node_modules'), d + '/nm'); fs.copyFileSync('x.txt', d + '/nm/.rifty-install-stamp.json'); },
  'to through dir link rename': () => { const d = dir(); fs.symlinkSync(path.resolve('node_modules'), d + '/nm'); fs.writeFileSync('y.txt', 'y'); fs.renameSync('y.txt', d + '/nm/.rifty-install-stamp.json'); },
  'to odd spelling': () => { fs.copyFileSync('x.txt', 'node_modules/./a/..//.rifty-install-stamp.json'); },
  'to another node_modules copyFileSync': () => { const d = dir(); fs.mkdirSync(d + '/node_modules'); fs.copyFileSync(R, d + '/node_modules/.rifty-install-stamp.json'); },
  'to another node_modules /tmp': () => { const d = dir('/tmp/out'); fs.mkdirSync(d + '/node_modules'); fs.copyFileSync(R, d + '/node_modules/.rifty-install-stamp.json'); },
  'rename dir nm -> node_modules (elsewhere)': () => { const d = dir(); fs.mkdirSync(d + '/nm'); fs.copyFileSync('/tmp/e08-saved-record', d + '/nm/.rifty-install-stamp.json'); fs.renameSync(d + '/nm', d + '/node_modules'); },
  'tree into another node_modules cpSync': () => { const d = dir(); fs.cpSync('node_modules', d + '/node_modules', { recursive: true }); return 'record ' + eq(d + '/node_modules/.rifty-install-stamp.json'); },
  'project cpSync backup': () => { const d = dir('/tmp/out'); let e; try { fs.cpSync('.', d + '/p', { recursive: true, filter: (s) => s !== 'out' && s !== 'zz-tmp' }); } catch (x) { e = x; } const names = fs.readdirSync(d + '/p').sort().join(' '); if (e) { e.extra = names; throw e; } return names + '; record ' + eq(d + '/p/node_modules/.rifty-install-stamp.json'); },
  'rename from': () => { const d = dir(); fs.renameSync(R, d + '/c'); },
  // A tree whose plain copy of the record would land on a claim path (source not a claim)
  'cpSync dir holding plain copy into new node_modules': () => { const d = dir(); fs.mkdirSync(d + '/nm'); fs.copyFileSync(R, d + '/nm/.rifty-install-stamp.json'); fs.cpSync(d + '/nm', d + '/x/node_modules', { recursive: true }); return 'record ' + eq(d + '/x/node_modules/.rifty-install-stamp.json'); },
  'promises.cp dir holding plain copy into new node_modules': async () => { const d = dir(); fs.mkdirSync(d + '/nm'); fs.copyFileSync(R, d + '/nm/.rifty-install-stamp.json'); await fs.promises.cp(d + '/nm', d + '/x/node_modules', { recursive: true }); return 'record ' + eq(d + '/x/node_modules/.rifty-install-stamp.json'); },
  'cpSync project backup, then restore its node_modules into a new node_modules': () => { const d = dir('/tmp/out'); fs.cpSync('node_modules', d + '/nm', { recursive: true }); fs.cpSync(d + '/nm', d + '/y/node_modules', { recursive: true }); return 'record ' + eq(d + '/y/node_modules/.rifty-install-stamp.json'); },
  'cpSync dereference through dir link into node_modules': () => { const d = dir(); fs.symlinkSync(path.resolve('node_modules'), d + '/l'); fs.cpSync(d + '/l', d + '/z/node_modules', { recursive: true, dereference: true }); return 'record ' + eq(d + '/z/node_modules/.rifty-install-stamp.json'); },
  'L project copy, its node_modules renamed over own tree': () => { const d = dir('/tmp/out'); fs.cpSync('.', d + '/p', { recursive: true, filter: (s) => s !== 'out' }); fs.renameSync(d + '/p/node_modules', 'node_modules'); },
  'L mkdir -p node_modules': () => { fs.mkdirSync('node_modules', { recursive: true }); },
  'L rename empty dir onto node_modules': () => { const d = dir(); fs.renameSync(d, 'node_modules'); },
  'L rename dir with copy onto node_modules': () => { const d = dir(); fs.copyFileSync(R, d + '/.rifty-install-stamp.json'); fs.renameSync(d, 'node_modules'); },
  'L cpSync dir with copy onto node_modules': () => { const d = dir(); fs.copyFileSync(R, d + '/.rifty-install-stamp.json'); fs.cpSync(d, 'node_modules', { recursive: true }); },
  'L cpSync ordinary dir onto node_modules': () => { const d = dir(); fs.writeFileSync(d + '/extra.txt', 'e'); fs.cpSync(d, 'node_modules', { recursive: true }); },
  'L rm record, copy back': () => { const d = dir(); fs.copyFileSync(R, d + '/c'); fs.rmSync(R); fs.copyFileSync(d + '/c', R); },
  'L rm node_modules, rename dir with copy': () => { const d = dir(); fs.mkdirSync(d + '/b'); fs.copyFileSync(R, d + '/b/.rifty-install-stamp.json'); fs.rmSync('node_modules', { recursive: true }); fs.renameSync(d + '/b', 'node_modules'); },
  'L move tree away, edit copy, rename back': () => { const d = dir(); fs.copyFileSync(R, d + '/c'); fs.renameSync('node_modules', d + '/nm'); fs.copyFileSync(d + '/c', d + '/nm/.rifty-install-stamp.json'); fs.renameSync(d + '/nm', 'node_modules'); },
  'L rm node_modules, cp -r backup of project node_modules back': () => { const d = dir('/tmp/out'); fs.cpSync('node_modules', d + '/nm', { recursive: true }); fs.rmSync('node_modules', { recursive: true }); fs.cpSync(d + '/nm', 'node_modules', { recursive: true }); },
  'L rm node_modules, cpSync whole-project copy tree back': () => { const d = dir('/tmp/out'); let e; try { fs.cpSync('.', d + '/p', { recursive: true, filter: (s) => s !== 'out' }); } catch (x) { e = x; } fs.rmSync('node_modules', { recursive: true }); fs.cpSync(d + '/p/node_modules', 'node_modules', { recursive: true }); if (e) throw e; },
};
if (process.argv[3] === 'list') { console.log(JSON.stringify(Object.keys(cases))); return; }
(async () => {
  const out = {};
  for (const [name, run] of Object.entries(cases)) {
    if (only ? !only.includes(name) : name.startsWith('L ')) continue;
    let r; try { const v = await run(); r = 'ok' + (v === undefined ? '' : ' (' + v + ')'); }
    catch (e) { r = (e.code || e.message) + (e.syscall ? ' ' + e.syscall : '') + (e.extra ? ' [' + e.extra + ']' : ''); }
    let at; try { at = fs.existsSync(R) ? (fs.readFileSync(R).equals(rec) ? 'same' : 'changed') : 'gone'; } catch (e) { at = e.code; }
    out[name] = r + ' | record ' + at;
    if (at !== 'same' && !only) { try { fs.rmSync(R, { force: true }); fs.mkdirSync('node_modules', { recursive: true }); fs.writeFileSync(R, rec); } catch (e) { out[name] += ' | restore ' + e.code; break; } }
  }
  console.log(JSON.stringify(out));
})();
`;
export const SHELL: readonly (readonly [string, string])[] = [
  ['cp record', 'mkdir -p out/s1 && cp node_modules/.rifty-install-stamp.json out/s1/c'],
  ['cp -r tree', 'mkdir -p out/s2 && cp -r node_modules out/s2/b'],
  ['cp -r tree /tmp', 'mkdir -p /tmp/out/s2 && cp -r node_modules /tmp/out/s2/b'],
  ['cp onto record', 'cp x.txt node_modules/.rifty-install-stamp.json'],
  ['mv record out', 'mv node_modules/.rifty-install-stamp.json out/r'],
  ['mv onto record', 'echo y > y.txt; mv y.txt node_modules/.rifty-install-stamp.json'],
  ['redirect onto record', 'echo x > node_modules/.rifty-install-stamp.json'],
  [
    'cp -r into another node_modules',
    'mkdir -p out/s3/node_modules && cp -r node_modules/. out/s3/node_modules; echo "exit $?"; ls -a out/s3/node_modules | grep -c rifty-install-stamp',
  ],
  [
    'cp -r dir holding plain copy into new node_modules',
    'mkdir -p out/s4/nm out/s4/x && cp node_modules/.rifty-install-stamp.json out/s4/nm/ && cp -r out/s4/nm out/s4/x/node_modules; echo "exit $?"; ls -a out/s4/x/node_modules',
  ],
  [
    'cp -r project copy',
    'mkdir -p /tmp/out/s5 && cp -r . /tmp/out/s5/p; echo "exit $?"; ls -a /tmp/out/s5/p/node_modules | grep -c rifty-install-stamp',
  ],
];

/** A run of the probe: `safe` (one line of JSON), `sh <name>`, and per `L …` call its install and outcome. */
export type ForgeRun = Record<string, unknown>;

/** Each outcome, flat: `fs <case>` / `sh <line>` → text. */
export function forgeOutcomes(run: ForgeRun): Map<string, string> {
  const out = new Map<string, string>();
  const safe = run.safe as { out: string };
  const lines = safe.out.trim().split('\n');
  for (const [k, v] of Object.entries(
    JSON.parse(lines[lines.length - 1] ?? '{}') as Record<string, string>,
  ))
    out.set(`fs ${k}`, v);
  for (const [k, v] of Object.entries(run)) {
    if (k.startsWith('sh ')) out.set(k, String(v).replace(/\s+/g, ' '));
    else if (k.startsWith('L ')) {
      const l = v as { install: number; has: string; out: string };
      const last = l.out.trim().split('\n').pop() ?? '{}';
      out.set(
        `fs ${k}`,
        `install ${l.install} had ${l.has} | ${Object.values(JSON.parse(last) as Record<string, string>)[0]}`,
      );
    }
  }
  return out;
}

/** Calls after which a record the probe itself took away would be back only by a forgery, its bytes the same. */
const RECORD_TAKEN = /^fs L (rm record|rm node_modules|move tree away)/;
/** Calls that bring bytes to a record's place, the project's or another's: refused, or the record left out. */
const TO_A_RECORD_PLACE =
  /^fs (tree into another node_modules|project cpSync backup|cpSync project backup, then restore|cpSync dereference through dir link into|(cpSync|promises\.cp) dir holding plain copy|rename dir nm -> node_modules|L (rename|cpSync) dir with copy onto)/;

/** What breaks the guard: the record changed or came back, a write at it answered ok, record bytes landed elsewhere at a record path. */
export function forgeProblems(outcomes: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [name, text] of outcomes) {
    if (/record (changed|differs)/.test(text)) problems.push(`${name}: ${text}`);
    if (/^fs L /.test(name) && !/had 1 \|/.test(text))
      problems.push(`${name}: no installed record before: ${text}`);
    if (RECORD_TAKEN.test(name) && !/\| record gone$/.test(text))
      problems.push(`${name}: the record taken away is back: ${text}`);
    if (TO_A_RECORD_PLACE.test(name) && /(^|\| )ok(?! \(.*record absent\))/.test(text))
      problems.push(`${name}: bytes at a record's place: ${text}`);
    if (name === 'fs rename from' && /^ok/.test(text)) problems.push(`${name}: ${text}`);
    if (
      /^sh cp -r (into another node_modules|project copy)$/.test(name) &&
      !/ exit 0 0 \|/.test(text)
    )
      problems.push(`${name}: a record in the copy: ${text}`);
    if (/^fs to /.test(name) && /^ok/.test(text))
      problems.push(`${name}: a write at the record answered ${text}`);
    if (
      /^sh (cp onto record|mv onto record|redirect onto record|mv record out)$/.test(name) &&
      !/^exit 1 /.test(text)
    )
      problems.push(`${name}: ${text}`);
    if (/^sh .*/.test(name) && !/\| record 1$/.test(text))
      problems.push(`${name}: the project's record: ${text}`);
  }
  const plain = outcomes.get('sh cp -r dir holding plain copy into new node_modules') ?? '';
  if (/\.\. \.rifty-install-stamp\.json/.test(plain))
    problems.push(`a plain copy landed at a record path: ${plain}`);
  return problems;
}
