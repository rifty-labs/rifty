// A program that leaves in its `catch`, and shows its own guess: rifty's reason stands before it (create-react-router, create-astro).
import { execFile } from 'node:child_process';
const guess = "() => { console.error('no network?'); process.exit(1); }";
const programs = {
  fetch: `fetch('https://site.invalid/').catch(${guess})`,
  'Promise.any': `Promise.any([1, 2, 3].map(() => fetch('https://site.invalid/'))).catch(${guess})`,
  'dns.lookup': `require('node:dns').lookup('site.invalid', ${guess})`,
  'dns.promises.lookup': `require('node:dns/promises').lookup('site.invalid').catch(${guess})`,
};
for (const [name, program] of Object.entries(programs))
  await new Promise((done) =>
    execFile(process.execPath, ['-e', program], (error, _, stderr) => {
      console.log(
        name,
        String(error?.code),
        stderr.match(/\[RIFTY_\w+\]|no network\?/g)?.join(' '),
      );
      done();
    }),
  );
