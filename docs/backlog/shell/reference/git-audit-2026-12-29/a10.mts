// A10: a tracked file moved to app/[slug]/page.tsx and edited, then `git add -- 'app/[slug]/page.tsx'`.
// From app/s or app/u (the old name fits [slug] as a pattern) and, as a control, from app/blog.
import { mkdirSync } from 'node:fs';
import { J, pair } from './h.mts';

const to = 'app/[slug]/page.tsx';
for (const from of ['app/s/page.tsx', 'app/u/page.tsx', 'app/blog/page.tsx']) {
  for (const mover of ['git mv', 'mv + git rm --cached']) {
    const r = await pair('a10');
    r.write(from, 'export default 1;\n');
    await r.both(['add', '.']);
    await r.both(['commit', '-qm', 'base']);
    if (mover === 'git mv') {
      mkdirSync(`${r.cwd}/app/[slug]`, { recursive: true });
      r.disk.mkdirSync('/r/app/[slug]', { recursive: true });
      await r.both(['mv', from, to]);
    } else {
      r.remove(from);
      r.write(to, 'export default 1;\n');
      await r.both(['rm', '--cached', from]);
    }
    r.write(to, 'export default 2; // edited\n');
    const g = r.oracle(['add', '--', to]);
    const x = await r.rifty(['add', '--', to]);
    console.log(`\n== ${from} | ${mover}`);
    console.log(
      ` git   add ${g.status} ${J(g.stderr)} | status ${J(r.oracle(['status', '--porcelain']).stdout)}`,
    );
    console.log(
      ` rifty add ${x.status} ${J(x.stderr)} | status ${J((await r.rifty(['status', '--porcelain'])).stdout)}`,
    );
    if (x.status !== 0) {
      const y = await r.rifty(['add', '.']);
      console.log(
        `  then rifty add . ${y.status} | status ${J((await r.rifty(['status', '--porcelain'])).stdout)}`,
      );
    }
  }
}
