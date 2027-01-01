// A14: a line of .git/config with UTF-8 (é, ë) and a byte outside UTF-8 (0xFF in a comment after `#`).
// Controls: a comment in UTF-8; the byte on a line of its own. Commits take the name from the file.
import { appendFileSync } from 'node:fs';
import { J, pair } from './h.mts';

const cat = (...parts: (string | number[])[]) =>
  Buffer.concat(parts.map((p) => Buffer.from(p as string)));
const hex = (b: Buffer) => b.toString('hex');
const cases: [string, Buffer][] = [
  ['the byte on the same line', cat(' # x', [0xff], '\n')],
  ['control: comment in UTF-8', cat(' # x\n')],
  ['control: the byte on its own line', cat('\n# ', [0xff], '\n')],
];
for (const [label, tail] of cases) {
  const r = await pair('a14');
  r.write('a', '1\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  const extra = cat(
    '[remote "café"]',
    tail,
    '\turl = http://localhost:1/original\n[user]\n\tname = Zoë',
    tail,
    '\temail = z@example.com\n',
  );
  appendFileSync(`${r.cwd}/.git/config`, extra);
  r.disk.writeFileSync(
    '/r/.git/config',
    Buffer.concat([Buffer.from(r.disk.readFileBytesSync('/r/.git/config')), extra]),
  );
  console.log(`\n== ${label}`);
  console.log(
    ` remote           git ${hex(r.oracle(['remote']).raw)} | rifty ${hex((await r.rifty(['remote'])).raw)}`,
  );
  const add = ['remote', 'add', 'café', 'http://localhost:1/second'];
  const g = r.oracle(add);
  const x = await r.rifty(add);
  console.log(
    ` remote add café  git ${g.status} ${J(g.stderr.trim())} | rifty ${x.status} ${J(x.stderr.trim())}`,
  );
  const url = ['config', '--get-all', 'remote.café.url'];
  console.log(
    ` --get-all url    git ${J(r.oracle(url).stdout)} | rifty ${J((await r.rifty(url)).stdout)}`,
  );
  console.log(
    ` config user.name git ${hex(r.oracle(['config', 'user.name']).raw)} | rifty ${hex((await r.rifty(['config', 'user.name'])).raw)}`,
  );
  r.write('a', '2\n');
  const gc = r.oracle(['commit', '-qam', 'two'], {});
  const xc = await r.rifty(['commit', '-qam', 'two'], {});
  const an = ['log', '-1', '--format=%an'];
  console.log(
    ` commit, name from the file: git ${gc.status} %an ${hex(r.oracle(an).raw)} | rifty ${xc.status} ${J(xc.stderr.trim())} %an ${hex((await r.rifty(an)).raw)} (Zoë = 5a6fc3ab)`,
  );
}
