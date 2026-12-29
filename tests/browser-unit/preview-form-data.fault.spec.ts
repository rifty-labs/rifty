/**
 * Fault `torn-state` at the preview's form bridge (ADR-0690): the browser takes a form's data as it is
 * submitted, the navigation comes a task later. A form sent to `http://localhost:<port>` is sent again by
 * the page's script: with the data taken then, not the form as it is when the navigation comes.
 */
import { type Page, test } from '@playwright/test';
import { bootOwner, closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import {
  FORM_CHANGES_AFTER_SUBMIT,
  FORM_SUBMITS_AT_ONCE,
  pageAddressFiles,
  proveFormsAsCollected,
} from './fixtures/page-address.ts';

/** Runs `line` in a terminal until the test ends; its preview URL once `port` listens. */
function serve(page: Page, line: string, port: number): Promise<string> {
  return page.evaluate(
    async ({ fixtureUrl, line, port }) => {
      const fixture = await import(/* @vite-ignore */ fixtureUrl);
      const terminal = fixture.currentProject().terminals.open();
      let log = '';
      terminal.attach((chunk: string) => {
        log += chunk;
      });
      const ready = new Promise<string>((resolve) =>
        fixture
          .currentSessionTools()
          .previews.subscribe((entries: { port: number; url: string }[]) => {
            const live = entries.find((entry) => entry.port === port);
            if (live) resolve(live.url);
          }),
      );
      return Promise.race([
        ready,
        terminal.run(line).exited.then(() => {
          throw Error(log);
        }),
      ]);
    },
    { fixtureUrl: sealedWorkbenchFixtureUrl, line, port },
  );
}

test('a form changed or submitted again before its navigation sends what the browser took', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-form-data',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'preview-form-data',
      templateId: 'browser-unit:preview-form-data',
      files: {
        '/package.json': '{"private":true}',
        '/server.mjs': pageAddressFiles('')['/server.mjs'] as string,
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/server.mjs',
    },
  });
  try {
    const url = await serve(page, 'node server.mjs 5173', 5173);
    await serve(page, 'node server.mjs 3000', 3000);
    await proveFormsAsCollected(page, url, [
      ...FORM_CHANGES_AFTER_SUBMIT,
      ...FORM_SUBMITS_AT_ONCE,
    ]);
  } finally {
    await closeOwner(page);
  }
});
