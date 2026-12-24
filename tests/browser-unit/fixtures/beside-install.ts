import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';

/** A server that answers itself, and a file written after each answer; `own`: it installs too.
 * `say`: a dot for each round. */
const program = `
const http = require('http'), fs = require('fs'), cp = require('child_process');
let rounds = 0, ended = false;
const server = http.createServer((_request, response) => response.end('ok')).listen(0, () => {
  const { port } = server.address();
  const round = () => http.get({ port }, (response) => {
    response.resume().on('end', () => {
      fs.writeFileSync('rounds.txt', String(++rounds));
      if (process.argv[3] === 'say') process.stdout.write('.');
      if (ended || fs.existsSync('stop.txt')) server.close();
      else setTimeout(round, 10);
    });
  });
  round();
  if (process.argv[2] === 'own') cp.exec('npm install', (error, stdout, stderr) => {
    console.log(error ? stdout + stderr : 'installed ' + require('ms')('1h'));
    ended = true;
  });
});
`;
export const FILES = {
  'package.json': JSON.stringify({ name: 'app', dependencies: { ms: '2.0.0' } }),
  'server.cjs': program,
};

const TARBALL = 'https://registry.npmjs.org/ms/-/ms-2.0.0.tgz';

/** ms from the test's registry; its archive comes once `held` settles. */
export async function holdMs(
  page: Page,
  held: Promise<void>,
): Promise<{ downloading: Promise<void> }> {
  const fixtures = new URL('../../integration/fixtures/registry/', import.meta.url);
  const { dist, ...manifest } = JSON.parse(
    readFileSync(new URL('ms-2.0.0.json', fixtures), 'utf8'),
  );
  const body = readFileSync(new URL('ms-2.0.0.tgz', fixtures));
  let asked!: () => void;
  const downloading = new Promise<void>((resolve) => {
    asked = resolve;
  });
  await page.context().route('**/npm-registry/**', async (route) => {
    if (!route.request().url().endsWith('.tgz'))
      return route.fulfill({
        json: {
          name: 'ms',
          'dist-tags': { latest: '2.0.0' },
          versions: {
            '2.0.0': {
              ...manifest,
              dist: { tarball: TARBALL, integrity: dist.upstreamIntegrity ?? dist.integrity },
            },
          },
        },
      });
    asked();
    await held;
    return route.fulfill({ body });
  });
  return { downloading };
}
