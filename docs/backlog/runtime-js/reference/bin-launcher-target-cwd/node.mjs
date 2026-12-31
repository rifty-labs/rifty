import { execFile } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { args, cwds, files, links, preloads, targets } from './matrix.mjs';
const jobs = [];
const base = process.argv[2];
rmSync(base, { recursive: true, force: true });
for (const [p, text] of Object.entries(preloads)) {
  const root = `${base}/${p}`;
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(dirname(`${root}/${f}`), { recursive: true });
    writeFileSync(`${root}/${f}`, t);
  }
  for (const [f, t] of Object.entries(links)) symlinkSync(t, `${root}/${f}`);
  writeFileSync(
    `${root}/pre.cjs`,
    `globalThis.__ran = (...a) => console.log(JSON.stringify(a)); ${text}`,
  );
  writeFileSync(`${root}/noop.cjs`, '');
  mkdirSync(`${root}/proj/node_modules/.bin`);
  targets.forEach((t, i) => symlinkSync(t, `${root}/proj/node_modules/.bin/c${i}`));
  for (const c of cwds)
    targets.forEach((t, i) =>
      jobs.push({
        key: `${p} | ${c} | ${t}`,
        root,
        argv: [
          ...(p === 'none' ? ['-r', `${root}/none.cjs`] : args(p, root)),
          `${root}/proj/node_modules/.bin/c${i}`,
        ],
        cwd: `${root}/${c}`,
      }),
    );
  writeFileSync(`${root}/none.cjs`, 'globalThis.__ran = (...a) => console.log(JSON.stringify(a));');
}
const out = {};
await Promise.all(
  Array.from({ length: 5 }, async () => {
    while (jobs.length > 0) {
      const j = jobs.shift();
      out[j.key] = await new Promise((d) =>
        execFile(process.execPath, j.argv, { cwd: j.cwd }, (e, so, se) =>
          d(
            e
              ? `ERR ${(/code: '(\w+)'/.exec(se) ?? /(\w*Error)/.exec(se) ?? [])[1]}`
              : so.trim().replaceAll(j.root, ''),
          ),
        ),
      );
    }
  }),
);
writeFileSync('node.json', JSON.stringify(out));
