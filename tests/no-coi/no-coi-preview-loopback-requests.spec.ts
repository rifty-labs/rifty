import {
  type LoopbackAnswer,
  freePort,
  machineNames,
  pageQuery,
  previewLoopbackFiles,
  previewLoopbackInNode,
  previewLoopbackInPreview,
} from '../fixtures/preview-loopback.ts';
import { httpsSite } from '../https-site.ts';
import { loopbackWitness } from '../loopback-witness.ts';
import { expect, test } from './fixtures/test.ts';

test.use({ ignoreHTTPSErrors: true });

// C72: a page of the preview names its program's other port by `http://localhost:<port>`, as on localhost; on a
// site with TLS too, where the browser drops the page's referrer to `http:`.
for (const tls of [false, true])
  test(`no-COI: a preview page's requests to http://localhost:<port> reach the program, as in Node${tls ? ', on a site with TLS' : ''}`, async ({
    page,
    browser,
    context,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const own = await loopbackWitness(context);
    const machine = await loopbackWitness(context);
    const others = { n: await freePort(), q: machine.port, c: machine.port + 1 };
    const [a, b] = [own.port, own.port + 1];
    const site = tls ? await httpsSite(String(baseURL)) : undefined;
    try {
      const node = await previewLoopbackInNode(browser, others);
      machine.heard.length = 0;
      await page.goto(`${site?.site ?? ''}/no-coi-harness.html`);
      const answer = (await page.evaluate(
        async ({ root, files, line, ports, query }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            storage: { persistence: 'ephemeral' },
            toolchain: {
              registryUrl: '/npm-registry',
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          try {
            for (const [path, body] of Object.entries(files))
              await sandbox.fs.writeFile(`/app/${path}`, body as string);
            const listens = new Promise<string>((resolve) => {
              sandbox.runtime.on(
                (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
                  const open = event.type === 'ports' ? (event.ports ?? []) : [];
                  const page = open.find(({ port }) => port === ports[0]);
                  if (page && open.some(({ port }) => port === ports[1])) resolve(page.previewUrl);
                },
              );
            });
            sandbox.project({ root: '/app' }).run(line);
            const frame = document.createElement('iframe');
            frame.src = (await listens) + query;
            document.body.append(frame);
            const view = () =>
              (frame.contentWindow as (Window & { result?: unknown }) | null)?.result;
            for (let i = 0; i < 600 && view() === undefined; i++)
              await new Promise((resolve) => setTimeout(resolve, 200));
            return view();
          } finally {
            sandbox.dispose();
          }
        },
        {
          root: process.cwd().replaceAll('\\', '/'),
          files: previewLoopbackFiles,
          line: `node main.cjs ${a} ${b} ${others.c}`,
          ports: [a, b],
          query: pageQuery(a, b, others, true),
        },
      )) as LoopbackAnswer;
      // Nothing to the program's ports left for the machine but `*.localhost` (ADR-0676).
      expect(own.heard.sort()).toEqual(machineNames(node));
      expect(machine.heard.sort()).toEqual([
        'GET /api?k=closed HTTP/1.1',
        'GET /api?k=machine HTTP/1.1',
        'GET /js?k=machine-script HTTP/1.1',
      ]);
      const expected = previewLoopbackInPreview(node, tls);
      // The preview's own address of the other port, as before.
      expect(answer.rows.preview).toBe('200 B /api');
      const { preview: _, ...rows } = answer.rows;
      expect({ rows, seen: { ...answer.seen, preview: undefined } }).toEqual({
        ...expected,
        seen: { ...expected.seen, preview: undefined },
      });
    } finally {
      own.close();
      machine.close();
      site?.server.close();
    }
  });
