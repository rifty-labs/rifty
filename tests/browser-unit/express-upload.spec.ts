import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import type * as SealedFixture from './fixtures/sealed-playground-workbench.ts';

// multer 2.5.0 → busboy decodes part headers with `latin1Slice` and fields with `utf8Slice`.
const SERVER = `const express = require('express');
const fs = require('node:fs');
const multer = require('multer');
const app = express();
const disk = multer({ dest: 'uploads/' });
const memory = multer({ storage: multer.memoryStorage() });
app.post('/disk', disk.single('file'), (req, res) => res.json({
  name: req.file.originalname, type: req.file.mimetype, size: req.file.size,
  text: fs.readFileSync(req.file.path, 'utf8'), fields: req.body,
}));
app.post('/memory', memory.array('files'), (req, res) =>
  res.json(req.files.map((f) => [f.originalname, f.buffer.toString('hex')])));
app.listen(4382, () => console.log('listening'));
`;

test('Express with multer takes a browser form upload to disk and to memory', async ({ page }) => {
  await gotoHarness(page);
  const result = await page.evaluate(
    async ({ fixtureUrl, server, lockFile }) => {
      const fixture = (await import(/* @vite-ignore */ fixtureUrl)) as typeof SealedFixture;
      await fixture.openSealedWorkbenchFixture({
        workspaceId: 'express-upload',
        persistence: 'ephemeral',
        plan: {
          kind: 'node-cli',
          id: 'scratch',
          starterId: 'express-upload',
          templateId: 'express-upload-v1',
          files: {
            '/package.json': `${JSON.stringify({
              name: 'express-upload',
              private: true,
              dependencies: { express: '5.3.0', multer: '2.5.0' },
            })}\n`,
            ...lockFile,
            '/server.cjs': server,
          },
          firstMaterialization: { kind: 'install' },
          entryPath: '/server.cjs',
        },
      });
      try {
        const install = await fixture.executeProjectLine('npm install');
        if (install.exit !== 0) throw new Error(install.out);
        const terminal = fixture.currentProject().terminals.open();
        let out = '';
        let heard = (): void => {};
        const listening = new Promise<void>((resolve) => {
          heard = resolve;
        });
        terminal.attach((chunk) => {
          out += chunk;
          if (out.includes('listening')) heard();
        });
        const run = terminal.run('node server.cjs');
        await Promise.race([
          listening,
          run.exited.then(() => {
            throw new Error(out);
          }),
        ]);
        const post = async (path: string, form: FormData): Promise<unknown> => {
          const response = await fetch(`/preview/4382${path}`, { method: 'POST', body: form });
          return [response.status, await response.json()];
        };
        const one = new FormData();
        one.append('title', 'Tïtle €');
        one.append('file', new Blob(['héllo'], { type: 'text/plain' }), 'résumé.txt');
        const many = new FormData();
        many.append('files', new Blob([new Uint8Array([0, 128, 255])]), 'a.bin');
        many.append('files', new Blob(['']), 'empty');
        const answers = [await post('/disk', one), await post('/memory', many)];
        await run.stop();
        await terminal.close();
        return answers;
      } finally {
        await fixture.closeSealedWorkbenchFixture();
      }
    },
    {
      fixtureUrl: sealedWorkbenchFixtureUrl,
      server: SERVER,
      lockFile: registryLockFile('/package-lock.json', 'bu-express-upload'),
    },
  );

  // Node v24.16.0's answers to the same forms (busboy reads a file name as latin1 by default).
  const latin1Name = Buffer.from('résumé.txt').toString('latin1');
  expect(result).toEqual([
    [
      200,
      {
        name: latin1Name,
        type: 'text/plain',
        size: 6,
        text: 'héllo',
        fields: { title: 'Tïtle €' },
      },
    ],
    [
      200,
      [
        ['a.bin', '0080ff'],
        ['empty', ''],
      ],
    ],
  ]);
});
