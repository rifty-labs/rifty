/**
 * Records `answers.json` from live bash 5.3 and dash: `npx tsx packages/shell/fixtures/jobs/capture.ts`.
 * The shells race their own jobs (dash's `kill $!; wait $!` is silent in 1 of 300 runs), so the
 * answer is what 8 of 10 runs agree on, and no test asks them live.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { BASH, DASH, LINES, SESSIONS, live, typed } from './oracle.ts';

const version = execFileSync('/usr/bin/bash', ['--version'], { encoding: 'utf8' }).split('\n')[0]!;
if (!version.includes('version 5.3')) throw new Error(`rifty is as bash 5.3, not ${version}`);
const dash = execFileSync('dpkg-query', ['-W', '-f', '${Version}', 'dash'], { encoding: 'utf8' });

const RUNS = 10;
async function agreed<T>(name: string, ask: () => Promise<T>): Promise<T> {
  const runs = new Map<string, number>();
  await Promise.all(
    Array.from({ length: RUNS }, async () => {
      const answer = JSON.stringify(await ask());
      runs.set(answer, (runs.get(answer) ?? 0) + 1);
    }),
  );
  const [[answer, count]] = [...runs].sort(([, a], [, b]) => b - a) as [[string, number]];
  if (count < RUNS) console.log(`${count} of ${RUNS} agree: ${name}`);
  if (count < RUNS * 0.8) throw new Error('no answer to record: an idle machine, or another line');
  return JSON.parse(answer) as T;
}
async function record<T>(names: readonly string[], ask: (name: string, at: number) => Promise<T>) {
  const answers: Record<string, T> = {};
  for (const [at, name] of names.entries()) answers[name] = await agreed(name, () => ask(name, at));
  return answers;
}

const answers = {
  bash: {
    version,
    lines: await record([...LINES, ...BASH], (line) => live('/usr/bin/bash', 'bash', line)),
    sessions: await record(
      SESSIONS.map((lines) => lines.join('\n')),
      (_, at) => typed(SESSIONS[at]!),
    ),
  },
  dash: {
    version: dash,
    lines: await record(DASH, (line) => live('/usr/bin/dash', 'sh', line)),
  },
};
writeFileSync(new URL('./answers.json', import.meta.url), `${JSON.stringify(answers, null, 2)}\n`);
