import { type Page, expect, test } from '@playwright/test';
import {
  type LoopbackAnswer,
  type OtherPorts,
  freePort,
  machineNames,
  pageQuery,
  previewLoopbackFiles,
  previewLoopbackInNode,
  previewLoopbackInPreview,
} from '../fixtures/preview-loopback.ts';
import { loopbackWitness } from '../loopback-witness.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

/** The page of port `a` in a preview frame, its answer; then what it fetches from `outside`, if named. */
async function inPreview(
  page: Page,
  [a, b]: readonly [number, number],
  others: OtherPorts,
  outside?: string,
): Promise<LoopbackAnswer & { outside?: string }> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-loopback',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  for (const [path, body] of Object.entries(previewLoopbackFiles))
    await writeOwnerFile(page, `/scratch/${path}`, body);
  return page.evaluate(
    async ({ url, line, src, outside }) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      const up = new Promise<void>((resolve) =>
        terminal.attach((chunk: string) => /^up/m.test(chunk) && resolve()),
      );
      terminal.run(line);
      await up;
      const frame = document.createElement('iframe');
      frame.src = src;
      document.body.append(frame);
      const view = () => frame.contentWindow as (Window & { result?: LoopbackAnswer }) | null;
      for (let i = 0; i < 600 && view()?.result === undefined; i++)
        await new Promise((resolve) => setTimeout(resolve, 200));
      const answer = view()?.result as LoopbackAnswer;
      if (!outside) return answer;
      const told = await view()
        ?.fetch(outside)
        .then(
          (r) => r.text(),
          (e: Error) => e.name,
        );
      return { ...answer, outside: told };
    },
    {
      url: sealedWorkbenchFixtureUrl,
      line: `node main.cjs ${a} ${b} ${others.c}`,
      src: `/preview/${a}/${pageQuery(a, b, others, true)}`,
      outside,
    },
  );
}

// C72: a page of the preview names its program's other port by `http://localhost:<port>`, as on localhost.
test("a preview page's fetch, XHR, subresources and Workers to http://localhost:<port> reach the program, as in Node", async ({
  page,
  browser,
  context,
}) => {
  test.setTimeout(180_000);
  // The program's ports are the witness's on the machine: what leaves for the machine, it hears.
  const own = await loopbackWitness(context);
  const machine = await loopbackWitness(context);
  const others = { n: await freePort(), q: machine.port, c: machine.port + 1 };
  try {
    const node = await previewLoopbackInNode(browser, others);
    machine.heard.length = 0;
    const answer = await inPreview(page, [own.port, own.port + 1], others);
    // Nothing to the program's ports left for the machine but `*.localhost` (ADR-0676); to others as before.
    expect(own.heard.sort()).toEqual(machineNames(node));
    expect(machine.heard.sort()).toEqual([
      'GET /api?k=closed HTTP/1.1',
      'GET /api?k=machine HTTP/1.1',
      'GET /js?k=machine-script HTTP/1.1',
    ]);
    // The preview's own address of the other port, as before.
    const { preview, ...rows } = answer.rows;
    expect(preview).toBe('200 B /api');
    const expected = previewLoopbackInPreview(node);
    expect({ rows, seen: { ...answer.seen, preview: [] } }).toEqual({
      ...expected,
      seen: { ...expected.seen, preview: [] },
    });
  } finally {
    own.close();
    machine.close();
    await closeOwner(page);
  }
});

test("a preview page's fetch of another site goes to that site, as before", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const own = await loopbackWitness(context);
  const outside = 'https://example.com/c72';
  const asked: string[] = [];
  // The network boundary: the browser's request to the other site, answered here.
  await context.route(outside, (route) => {
    asked.push(route.request().url());
    return route.fulfill({
      status: 200,
      headers: { 'access-control-allow-origin': '*' },
      body: 'example',
    });
  });
  try {
    const others = { n: await freePort(), q: await freePort(), c: await freePort() };
    const answer = await inPreview(page, [own.port, own.port + 1], others, outside);
    expect(answer.outside).toBe('example');
    expect(asked).toEqual([outside]);
  } finally {
    own.close();
    await closeOwner(page);
  }
});
