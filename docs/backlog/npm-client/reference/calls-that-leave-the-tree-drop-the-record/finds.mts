// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set: what the review rounds found in the attempts, by name.
// Commands as typed in the terminal (rifty's shell over the guard, no browser), the worlds of `world.mts`; a program's own
// calls: `calls.spec.ts`, `npm-cut.spec.ts`. A line: what was typed | what it answered | is the record trusted after | did the
// tree change.
import { world } from './world.mts';

type World = Awaited<ReturnType<typeof world>>;
const lines =
  (...texts: string[]) =>
  async (w: World) => {
    const answers: string[] = [];
    for (const text of texts) {
      const { exitCode, stderr } = await w.line(text);
      answers.push(`exit ${exitCode}${stderr ? ` ${stderr.trim().split(': ').at(-1)}` : ''}`);
    }
    return answers.join(', ');
  };
const FINDS: readonly (readonly [
  axis: string,
  name: string,
  root: 0 | 1 | 2,
  run: (w: World) => Promise<string>,
])[] = [
  [
    '1: the kind of call',
    'mv /tmp/v2/sub/node_modules solo',
    2,
    lines('mv /tmp/v2/sub/node_modules solo'),
  ],
  [
    '1: the kind of call',
    'cp -r /tmp/v2/sub . ; rm -r /tmp/v1/sub/node_modules/pkg ; cp -r /tmp/v1/sub .',
    1,
    lines('cp -r /tmp/v2/sub .', 'rm -r /tmp/v1/sub/node_modules/pkg', 'cp -r /tmp/v1/sub .'),
  ],
  ['3: several in one', 'cp -r /tmp/nm/. node_modules', 0, lines('cp -r /tmp/nm/. node_modules')],
  ['3: several in one', 'cp -rp /tmp/nm/. node_modules', 0, lines('cp -rp /tmp/nm/. node_modules')],
];
const say = (
  axis: string,
  name: string,
  answer: string,
  isTrusted: boolean | undefined,
  isChanged: boolean,
) =>
  console.log(
    `${axis} | ${name} | ${answer} | ${isTrusted ? 'trusted' : 'not trusted'} | ${isChanged ? 'changed' : 'the same'}`,
  );
for (const [axis, name, root, run] of FINDS) {
  const w = await world();
  const before = w.trees();
  const answer = await run(w);
  say(axis, name, answer, (await w.trusted())[root], before[root] !== w.trees()[root]);
}
// Typed in a second terminal while the project's first install runs; the tree against what that install leaves alone.
for (const text of [undefined, 'cp -r /tmp/v2/sub/node_modules .']) {
  const w = await world({ isBare: true });
  const install = await w.startInstall();
  const typed = text ? lines(text)(w) : Promise.resolve('');
  await new Promise<void>((resolve) => setImmediate(resolve));
  await install.finish();
  const answer = await typed;
  await w.settled();
  const isForeign = w.trees()[0]?.includes('code 2') === true;
  say(
    '2: when',
    text ? `${text}, while the first install runs` : 'the first install alone',
    answer,
    (await w.trusted())[0],
    isForeign,
  );
}
