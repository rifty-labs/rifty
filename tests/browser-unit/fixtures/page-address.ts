/**
 * What a program's page sees of its address in the preview, and which page a navigation belongs to
 * (ADR-0690). Shared by the COI and no-COI lanes: the host page serves `page-address/server.mjs` at
 * 5173 and 3000 through the real Service Worker.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { type Frame, type Page, expect, test } from '@playwright/test';

const root = new URL('./page-address/', import.meta.url);

export function pageAddressFiles(dir: string): Record<string, string> {
  const read = (path: string): [string, string][] =>
    readdirSync(new URL(path, root), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? read(`${path}${entry.name}/`)
        : [
            [
              `/${path}${entry.name}`.slice(dir.length),
              readFileSync(new URL(`${path}${entry.name}`, root), 'utf8'),
            ] as [string, string],
          ],
    );
  return Object.fromEntries(read(dir));
}

/** `{seen, at}`: what the server answered to, and the address the page shows. */
export const seen = (target: Frame | Page) =>
  target.evaluate(() => ({
    seen: document.querySelector('h1')?.textContent,
    at: location.pathname + location.search + location.hash,
  }));

/** Opens `url` in a frame of the host page. */
export async function openFrame(page: Page, url: string, name: string): Promise<Frame> {
  await page.evaluate(
    ([url, name]) =>
      new Promise<void>((resolve) => {
        document.querySelector(`iframe[name="${name}"]`)?.remove();
        const frame = document.createElement('iframe');
        frame.name = name as string;
        frame.addEventListener('load', () => resolve(), { once: true });
        frame.src = url as string;
        document.body.append(frame);
      }),
    [url, name],
  );
  return frameOf(page, name);
}

const frameOf = (page: Page, name: string): Frame => {
  const frame = page.frame({ name });
  if (frame === null) throw new Error(`no frame ${name}`);
  return frame;
};

/** The container a page of the preview does not have (`preview-page-sw.spec.ts`), by the host's getter. */
const containerOf = (frame: Frame) =>
  frame.evaluateHandle(() => {
    const { prototype } = (top as typeof globalThis & Window).Navigator;
    const { get } = Object.getOwnPropertyDescriptor(prototype, 'serviceWorker') ?? {};
    return get?.call(navigator) as ServiceWorkerContainer;
  });

/** {@link seen} of a frame that may not be there yet, or be on its way elsewhere. */
const shown = async (page: Page, name: string) => {
  const frame = page.frame({ name });
  return frame && seen(frame).catch(() => null);
};

/** Runs `source` in the page after this call returns: it may leave the document. */
const act = (target: Frame | Page, source: string): Promise<void> =>
  target.evaluate((text) => {
    setTimeout(() => new Function(text)());
  }, source);

/** As the browser does after 30 s without an event: the SW forgets every page. */
export async function stopServiceWorker(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  const stopped = new Promise<void>((resolve) =>
    session.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      if (versions.length > 0 && versions.every((version) => version.runningStatus === 'stopped'))
        resolve();
    }),
  );
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
  await stopped;
  await session.detach();
}

/**
 * Before any page of a program was open: the SW starts again and a frame asks for a port that the
 * host, naming its ports one by one, has not named yet (#1831).
 */
export async function proveRestartedWorkerWaits(
  page: Page,
  url: string,
  otherUrl: string,
): Promise<void> {
  // Held from before the stop: whichever frame starts the SW again, it is not the other port's.
  const holding = await page.evaluateHandle(
    ([port, otherPort]) => {
      const send = ServiceWorker.prototype.postMessage;
      const held: (() => void)[] = [];
      let onName = (): void => {};
      ServiceWorker.prototype.postMessage = function (this: ServiceWorker, ...frame: unknown[]) {
        const { type, ports } = frame[0] as { type?: string; ports?: number[] };
        const names = type === 'rifty:preview:ready' ? ports?.[0] : undefined;
        const go = (): void => Reflect.apply(send, this, frame);
        if (names === otherPort) {
          held.push(go);
          return;
        }
        go();
        if (names === port) onName();
      } as typeof send;
      return {
        named: () =>
          new Promise<void>((resolve) => {
            onName = resolve;
          }),
        letGo() {
          ServiceWorker.prototype.postMessage = send;
          for (const go of held) go();
        },
      };
    },
    [url, otherUrl].map((at) => Number(/(\d+)\/$/.exec(at)?.[1])),
  );
  await stopServiceWorker(page);
  await holding.evaluate((holding) => holding.named());
  const opened = openFrame(page, otherUrl, 'other');
  // After the frame is in: time for it to ask. The answer that nobody serves the port takes 1 ms.
  await holding.evaluate((holding) => void setTimeout(() => holding.letGo(), 250));
  expect(await seen(await opened)).toEqual({
    seen: '3000 GET /',
    at: '/',
  });
}

export async function proveNavigations(page: Page, url: string): Promise<void> {
  const steps: readonly [act: string, seen: string, at: string][] = [
    ['location.reload()', '5173 GET /a/b?q=1', '/a/b?q=1#h'],
    ["document.querySelector('#absolute').click()", '5173 GET /about/?x=1', '/about/?x=1#top'],
    ["document.querySelector('#relative').click()", '5173 GET /a/next/page', '/a/next/page'],
    ["location.href = '/x'", '5173 GET /x', '/x'],
    ["document.querySelector('#get').submit()", '5173 GET /search?q=1', '/search?q=1'],
    ["document.querySelector('#post').requestSubmit()", '5173 POST /submit q=2', '/submit'],
    ["document.querySelector('#see-other').submit()", '5173 GET /done', '/done'],
    // Its field stands where the script looks: that costs the program nothing.
    [
      `const form = document.createElement('form'); form.action = '/taken';
       form.innerHTML = '<input name="getAttribute">'; document.body.append(form); form.submit()`,
      '5173 GET /taken?getAttribute=',
      '/taken?getAttribute=',
    ],
    ["history.pushState(1, '', '/p?z'); location.reload()", '5173 GET /p?z', '/p?z'],
  ];
  for (const restarted of [false, true])
    for (const [source, server, at] of steps) {
      await openFrame(page, `${url}a/b?q=1#h`, 'program');
      if (restarted) await stopServiceWorker(page);
      await act(frameOf(page, 'program'), source);
      await expect
        .poll(() => shown(page, 'program'), {
          message: `${source}${restarted ? ' after a SW restart' : ''}`,
          timeout: 15_000,
        })
        .toEqual({ seen: server, at });
    }
}

export async function provePageStart(page: Page, url: string): Promise<void> {
  const frame = await openFrame(page, `${url}a/b?q=1#h`, 'program');
  const origin = new URL(page.url()).origin;
  const start = () =>
    frameOf(page, 'program')
      .evaluate(() => Reflect.get(window, 'atStart'))
      .catch(() => null);
  expect(await start()).toEqual({
    path: '/a/b',
    state: null,
    length: await page.evaluate(() => history.length),
    base: `${origin}/a/b?q=1#h`,
  });
  // Both states of the entry outlive the reload, as without the prefix.
  await frame.evaluate(() => {
    history.pushState({ mine: 1 }, '', '/p');
    Reflect.get(window, 'navigation').updateCurrentEntry({ state: { entry: 2 } });
  });
  const length = await page.evaluate(() => history.length);
  await act(frame, 'location.reload()');
  await expect.poll(start).toEqual({ path: '/p', state: { mine: 1 }, length, base: `${origin}/p` });
  expect(
    await frameOf(page, 'program').evaluate(() =>
      Reflect.get(window, 'navigation').currentEntry.getState(),
    ),
  ).toEqual({ entry: 2 });
}

export async function proveFramesAndWorkers(
  page: Page,
  url: string,
  otherUrl?: string,
): Promise<void> {
  const text = (target: Frame, path: string) =>
    target.evaluate(async (path) => (await fetch(path)).text(), path);
  const other = otherUrl === undefined ? null : await openFrame(page, otherUrl, 'other');
  const frame = await openFrame(page, `${url}frames`, 'program');
  const inner = () => shown(page, 'inner');
  await expect.poll(inner).toEqual({ seen: '5173 GET /inner', at: '/inner' });
  await expect(
    page.frameLocator('[name=program]').frameLocator('[name=srcdoc]').locator('body'),
  ).toContainText('5173 GET /api/srcdoc');
  await frame.evaluate(() => {
    const old = new Worker('/worker.js?old');
    Reflect.set(window, 'old', old);
    return new Promise((resolve) => {
      old.onmessage = resolve;
    });
  });
  for (const restarted of [false, true]) {
    if (restarted) await stopServiceWorker(page);
    expect(await text(frameOf(page, 'inner'), '/api/z')).toBe('5173 GET /api/z');
    expect(
      await frame.evaluate(
        () =>
          new Promise((resolve) => {
            const old: Worker = Reflect.get(window, 'old');
            old.onmessage = ({ data }) => resolve(data);
            old.postMessage(null);
          }),
      ),
    ).toBe('5173 GET /api/worker');
    expect(await text(frame, '/api/x')).toBe('5173 GET /api/x');
    if (other) expect(await text(other, '/api/x')).toBe('3000 GET /api/x');
    expect(await text(frameOf(page, 'srcdoc'), '/api/y')).toBe('5173 GET /api/y');
    expect(
      await frame.evaluate(
        () =>
          new Promise((resolve) => {
            new Worker('/worker.js').onmessage = ({ data }) => resolve(data);
          }),
      ),
    ).toBe('5173 GET /api/worker');
    // A frame made blank, then sent somewhere: it has no document of the program to be known by.
    await frame.evaluate(() => {
      document.querySelector('[name=late]')?.remove();
      const late = document.createElement('iframe');
      late.name = 'late';
      document.body.append(late);
      (late.contentWindow as Window).location.href = '/late';
    });
    await expect.poll(() => shown(page, 'late')).toEqual({ seen: '5173 GET /late', at: '/late' });
  }
}

/** A blank window that leaves tells no address: it is evidence for one navigation, and none for a frame its `src` names. */
export async function proveFramesAtOnce(page: Page, url: string): Promise<void> {
  const add = `const add = (name, src) => {
    const made = Object.assign(document.createElement('iframe'), { name });
    if (src !== undefined) made.src = src;
    return document.body.appendChild(made);
  };`;
  const cases: readonly [act: string, at: Record<string, string>][] = [
    // One leaves a blank window and has a `src`, one has a `src` alone, one such a window alone.
    [
      "const given = add('given'), sent = add('sent'); given.src = '/given'; add('added', '/added'); sent.contentWindow.location.replace('/sent')",
      { given: '/given', added: '/added', sent: '/sent' },
    ],
    // An empty `src`, or one of spaces, reads as the page's own address.
    ...['', ' \\n'].map((src): [string, Record<string, string>] => [
      `const sent = add('sent', '${src}'); add('added', location.pathname); sent.contentWindow.location.replace('/sent')`,
      { added: '/a', sent: '/sent' },
    ]),
    [
      "const turned = add('turned'); turned.src = '/first'; turned.contentWindow.location.replace('/second')",
      { turned: '/second' },
    ],
    [
      "document.body.append(Object.assign(document.createElement('form'), { name: 'querySelectorAll' })); add('sent').contentWindow.location.replace('/sent')",
      { sent: '/sent' },
    ],
  ];
  for (const [source, frames] of cases) {
    await act(await openFrame(page, `${url}a`, 'program'), `${add} ${source}`);
    const names = Object.keys(frames);
    await expect
      .configure({ soft: true })
      .poll(() => Promise.all(names.map((name) => shown(page, name))), { message: source })
      .toEqual(Object.values(frames).map((at) => ({ seen: `5173 GET ${at}`, at })));
  }
}

/** A blank frame for each click on "save", which stays blank: no evidence for the next frame of the host. */
export async function proveSavedFileClaimsNothing(page: Page, url: string): Promise<void> {
  const frame = await openFrame(page, url, 'program');
  for (let click = 0; click < 2; click++) {
    const saved = page.waitForEvent('download');
    await frame.evaluate(() => {
      document.body.appendChild(document.createElement('iframe')).src = '/file';
    });
    await (await saved).cancel();
  }
  const own = await openFrame(page, `${new URL(page.url()).pathname}?own`, 'own');
  expect(await own.evaluate(() => document.querySelector('main') !== null)).toBe(true);
}

export async function provePopups(page: Page, url: string): Promise<void> {
  const frame = await openFrame(page, `${url}frames`, 'program');
  const post = "const form = document.querySelector('#post'); form.target = '_blank'; ";
  const cases: readonly [target: Frame, act: string, seen: string, at: string][] = [
    [frame, "document.querySelector('#blank').click()", '5173 GET /blank', '/blank'],
    [frame, "document.querySelector('#moved').click()", '5173 GET /login', '/login'],
    [frame, "window.open('/opened')", '5173 GET /opened', '/opened'],
    [frame, "window.open('/apart', '', 'noopener')", '5173 GET /apart', '/apart'],
    [frame, "window.open('').location.href = '/later'", '5173 GET /later', '/later'],
    [
      frame,
      "Object.assign(document.createElement('a'), { href: '/detached', target: '_blank' }).click()",
      '5173 GET /detached',
      '/detached',
    ],
    [frame, "window.open('/unnamed', '', 'noreferrer')", '5173 GET /unnamed', '/unnamed'],
    [
      frame,
      "const link = document.querySelector('#blank'); link.rel = 'noreferrer'; link.click()",
      '5173 GET /blank',
      '/blank',
    ],
    [frame, `${post}form.requestSubmit()`, '5173 POST /submit q=2', '/submit'],
    [frame, `${post}form.submit()`, '5173 POST /submit q=2', '/submit'],
    [
      frameOf(page, 'srcdoc'),
      "document.querySelector('#out').click()",
      '5173 GET /from-srcdoc',
      '/from-srcdoc',
    ],
  ];
  for (const [target, source, server, at] of cases) {
    const opened = page.context().waitForEvent('page');
    await act(target, source);
    const popup = await opened;
    await expect
      .poll(() => seen(popup).catch(() => null), { message: source })
      .toEqual({ seen: server, at });
    await popup.close();
  }
}

const FORM = `const form = (html) => {
  document.body.insertAdjacentHTML('beforeend', '<form method="post" action="/wrong" target="_blank">' + html + '</form>');
  return document.body.lastElementChild;
};`;
const WRITTEN = `const wrote = (win, html) => { win.document.write(html); return win; };
  const frame = () => document.body.appendChild(document.createElement('iframe')).contentWindow;
  const paid = '<form method=post action=/pay><button>b</button></form>';`;

/** An address the page gives while its handlers run, or in a blank window it writes into. */
export async function proveLateAddresses(page: Page, url: string): Promise<void> {
  const link = "const link = document.querySelector('#blank'); ";
  const popups: readonly [act: string, seen: string][] = [
    [`${link} link.onclick = () => { link.href = '/late'; }; link.click()`, 'GET /late'],
    [
      `${link} link.onclick = (e) => { e.stopPropagation(); link.href = '/late'; }; link.click()`,
      'GET /late',
    ],
    // The next page's address, as a pager draws it.
    [
      `${link} link.onclick = () => queueMicrotask(() => { link.href = '/next'; }); link.click()`,
      'GET /blank',
    ],
    // For the click alone.
    [
      `${link} link.onclick = () => { link.href = '/late'; setTimeout(() => { link.href = '/c'; }); }; link.click()`,
      'GET /late',
    ],
    // Fake clocks (sinon, Cypress): one that never fires, one the program moves an hour on.
    [
      `const native = setTimeout; window.setTimeout = () => 0; ${link} link.onclick = () => { link.href = '/late'; native(() => { link.href = '/blank'; }); }; link.click()`,
      'GET /late',
    ],
    [
      `const now = Date.now() + 36e5; ${link} link.click(); window.Date = class extends Date { static now() { return now; } }`,
      'GET /blank',
    ],
    [
      "const link = Object.assign(document.createElement('a'), { href: '/wrong', target: '_blank' }); link.onclick = () => { link.href = '/late'; }; link.click()",
      'GET /late',
    ],
    // The page's own address, as React writes it on the button of a server action.
    ["form('<button formaction>b</button>').querySelector('button').click()", 'POST /a'],
    [
      "const sent = form('<button formmethod=post>b</button>'); sent.method = 'dialog'; sent.querySelector('button').click()",
      'POST /wrong',
    ],
    [
      "const sent = form('<button>b</button>'); sent.onsubmit = () => { sent.action = '/late'; }; sent.requestSubmit()",
      'POST /late',
    ],
    ["wrote(open(''), '<a href=/pay>p</a>').document.links[0].click()", 'GET /pay'],
    ["wrote(open(''), paid).document.forms[0].submit()", 'POST /pay'],
    ["wrote(open(''), paid).document.forms[0].requestSubmit()", 'POST /pay'],
    [
      "const win = wrote(open(''), paid); win.document.close(); setTimeout(() => win.document.querySelector('button').click(), 300)",
      'POST /pay',
    ],
    ["wrote(open(''), paid + '<script>document.forms[0].submit()</script>')", 'POST /pay'],
    ["wrote(open(''), paid + '<script>document.forms[0].requestSubmit()</script>')", 'POST /pay'],
    // The window's own `open`, not its opener's.
    [
      'wrote(open(\'\'), \'<script>setTimeout(() => open("/pay", "_self"), 100)</script>\')',
      'GET /pay',
    ],
    [
      "const { document } = open(''); document.body.append(Object.assign(document.createElement('script'), { text: 'open(\"/pay\", \"_self\")' }))",
      'GET /pay',
    ],
    [
      "const win = wrote(open(''), '<p>one'); win.document.close(); wrote(win, paid); win.document.forms[0].requestSubmit()",
      'POST /pay',
    ],
  ];
  const at = (server: string) => ({ seen: `5173 ${server}`, at: server.replace(/.* /, '') });
  const soft = expect.configure({ soft: true });
  for (const [source, server] of popups) {
    const program = await openFrame(page, `${url}a`, 'program');
    const opened = page.context().waitForEvent('page');
    await act(program, `${FORM} ${WRITTEN} ${source}`);
    const popup = await opened;
    await soft.poll(() => seen(popup).catch(() => null), { message: source }).toEqual(at(server));
    await popup.close();
  }

  const frames: readonly [act: string, seen: string][] = [
    ["wrote(frame(), '<a href=/pay>p</a>').document.links[0].click()", 'GET /pay'],
    ['wrote(frame(), paid).document.forms[0].submit()', 'POST /pay'],
    ['wrote(frame(), paid).document.forms[0].requestSubmit()', 'POST /pay'],
    [
      'wrote(frame(), \'<script>setTimeout(() => open("/pay", "_self"), 100)</script>\')',
      'GET /pay',
    ],
  ];
  for (const [source, server] of frames) {
    const program = await openFrame(page, `${url}a`, 'program');
    await act(program, `${WRITTEN} ${source}`);
    // The page stays where it is.
    await soft
      .poll(
        () =>
          Promise.all(
            [program, ...program.childFrames()].map((one) => seen(one).catch(() => null)),
          ),
        { message: source },
      )
      .toEqual([at('GET /a'), at(server)]);
  }
}

/**
 * A blank window or frame the program puts a "please wait" in and sends on later, as a payment or a
 * report does: it goes to the program's server, and nothing of that is evidence for the host's page.
 */
export async function proveSentOnWindows(page: Page, url: string): Promise<void> {
  const host = new URL(page.url()).pathname;
  const context = page.context();
  const soft = expect.configure({ soft: true });
  const at = (path: string, seenAt = path) => ({ seen: `5173 GET ${path}`, at: seenAt });
  const popupOf = async (source: string) => {
    const opened = context.waitForEvent('page');
    await act(await openFrame(page, `${url}a`, 'program'), `${WRITTEN} ${source}`);
    return opened;
  };
  const isHost = (target: Frame | Page) =>
    target.evaluate(() => document.querySelector('main') !== null).catch(() => null);
  const hostOpens = async (address: string, message: string) => {
    const opened = context.waitForEvent('page');
    await page.evaluate((address) => void window.open(address), address);
    const own = await opened;
    await soft.poll(() => isHost(own), { message }).toBe(true);
    await own.close();
  };

  const waits = "const win = wrote(open('', 'taken'), '<p>wait'); win.document.close();";
  for (const [way, source] of [
    [
      'sent on when the server has answered',
      `${waits} fetch('/api/order').then(() => { win.location.href = '/pay'; })`,
    ],
    ['by replace()', `${waits} setTimeout(() => win.location.replace('/pay'))`],
    ['by open(url, name)', `${waits} setTimeout(() => open('/pay', 'taken'))`],
    [
      'by a script written into it',
      "wrote(open(''), '<p>wait<script>setTimeout(() => { location.href = \"/pay\"; })</script>')",
    ],
  ] as const) {
    const popup = await popupOf(source);
    await soft.poll(() => seen(popup).catch(() => null), { message: way }).toEqual(at('/pay'));
    await popup.close();
  }
  const twice = await popupOf(waits);
  const saved = twice.waitForEvent('download');
  await act(frameOf(page, 'program'), "open('', 'taken').location.href = '/file'");
  await saved;
  await act(frameOf(page, 'program'), "open('', 'taken').location.href = '/pay'");
  await soft
    .poll(() => seen(twice).catch(() => null), { message: 'after a download' })
    .toEqual(at('/pay'));
  await twice.close();

  const loads = "const win = wrote(frame(), '<p>loading'); win.document.close();";
  for (const [way, source] of [
    ['a frame, by src', `${loads} setTimeout(() => { win.frameElement.src = '/pay'; })`],
    ['a frame, by location', `${loads} setTimeout(() => { win.location.href = '/pay'; })`],
    [
      'a srcdoc frame',
      "const { frameElement } = frame(); frameElement.srcdoc = '<p>loading'; frameElement.onload = () => { frameElement.onload = null; frameElement.contentWindow.location.href = '/pay'; }",
    ],
  ] as const) {
    const program = await openFrame(page, `${url}a`, 'program');
    await act(program, `${WRITTEN} ${source}`);
    await soft
      .poll(
        () =>
          Promise.all(
            [program, ...program.childFrames()].map((one) => seen(one).catch(() => null)),
          ),
        { message: way },
      )
      .toEqual([at('/a'), at('/pay')]);
    const next = await openFrame(page, `${host}?frame`, 'own');
    soft(await isHost(next), `the host's next frame after ${way}`).toBe(true);
  }

  // Three made blank again and sent on at once: each `navigate` tells its own address.
  const three = await openFrame(page, `${url}a`, 'program');
  await act(
    three,
    `${WRITTEN} Promise.all([0, 1, 2].map(() => new Promise((ready) => { const { frameElement } = frame(); frameElement.onload = () => { frameElement.onload = null; ready(frameElement.contentWindow); }; frameElement.src = 'about:blank'; }))).then((all) => all.forEach((win, n) => { win.location.href = '/pay?' + n; }))`,
  );
  await soft
    .poll(() => Promise.all(three.childFrames().map((one) => seen(one).catch(() => null))), {
      message: 'three frames at once',
    })
    .toEqual([at('/pay?0'), at('/pay?1'), at('/pay?2')]);

  // Once it is there the host's page at the same address is the host's; so it is while the window
  // shows another site, and after a leaving whose request ended without a page.
  const own = await popupOf(`${waits} win.location.href = '${host}?own'`);
  await soft.poll(() => seen(own).catch(() => null)).toEqual(at(`${host}?own`));
  await hostOpens(`${host}?own`, 'at the address the window went to');
  await own.close();

  const elsewhere = `${ELSEWHERE}**`;
  await context.route(elsewhere, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>elsewhere</h1>' }),
  );
  const out = await popupOf(`${waits} win.location.href = '${ELSEWHERE}'`);
  await soft.poll(() => out.url()).toBe(ELSEWHERE);
  await hostOpens(`${host}?out`, 'while the window shows another site');
  await out.close();
  await context.unroute(elsewhere);

  for (const path of ['/file', '/none']) {
    const answered = context.waitForEvent('response', (one) => one.url().endsWith(path));
    const stays = await popupOf(`${waits} win.location.href = '${path}'`);
    soft((await answered).status(), path).toBe(path === '/none' ? 204 : 200);
    await hostOpens(`${host}?after`, `after ${path}`);
    await stays.close();
  }

  // A hidden frame a page downloads through, and one emptied again.
  for (const [way, source] of [
    [
      'a file by a link into a hidden frame',
      "frame().name = 'taken'; document.body.appendChild(Object.assign(document.createElement('a'), { href: '/file', target: 'taken' })).click(); fetch('/api/then').then(() => { document.title = 'done'; })",
    ],
    [
      'about:blank again',
      "const { frameElement } = frame(); frameElement.onload = () => { document.title = 'done'; }; frameElement.src = 'about:blank'",
    ],
    // Its `navigate` tells the address: the leaving is no second answer.
    [
      'a file in a srcdoc frame',
      "const { frameElement } = frame(); frameElement.srcdoc = '<p>loading'; frameElement.onload = () => { frameElement.onload = null; frameElement.contentWindow.location.href = '/file'; fetch('/api/then').then(() => { document.title = 'done'; }); }",
    ],
  ] as const) {
    const answered = way.startsWith('a file') && page.waitForEvent('download');
    const program = await openFrame(page, `${url}a`, 'program');
    await act(program, `${WRITTEN} ${source}`);
    await answered;
    await expect.poll(() => program.title()).toBe('done');
    const next = await openFrame(page, `${host}?hidden`, 'own');
    soft(await isHost(next), `the host's next frame after ${way}`).toBe(true);
  }

  // While its answer is awaited, too: one leaving is one answer.
  const ask = (path: string) =>
    frameOf(page, 'program').evaluate(async (path) => (await fetch(path)).text(), path);
  const link = "Object.assign(document.createElement('a'), { href: '/held', target: 'taken' })";
  for (const [way, source] of [
    ['location', `${waits} win.location.href = '/held'`],
    ['open(url, name)', `${waits} open('/held', 'taken')`],
    ['open(url, name) of a blank one', "open('', 'taken'); open('/held', 'taken')"],
    ['open(url, name), a number', "open('', 5); open('/held', 5)"],
    ['a link', `${waits} document.body.appendChild(${link}).click()`],
    [
      'a form',
      `${waits} document.body.insertAdjacentHTML('beforeend', '<form action="/held" method="post"><button formtarget="taken">b</button></form>'); document.body.lastElementChild.firstChild.click()`,
    ],
    [
      'a form whose handler gives the target',
      `${waits} document.body.insertAdjacentHTML('beforeend', '<form action="/held" method="post"></form>'); const sent = document.body.lastElementChild; sent.onsubmit = () => { sent.target = 'taken'; }; sent.requestSubmit()`,
    ],
    [
      'a link, by <base target>',
      `${waits} document.head.insertAdjacentHTML('beforeend', '<base target="taken">'); const link = ${link}; link.removeAttribute('target'); document.body.appendChild(link).click()`,
    ],
    [
      'a link with an empty target, by <base target>',
      `${waits} document.head.insertAdjacentHTML('beforeend', '<base target="taken">'); const link = ${link}; link.target = ''; document.body.appendChild(link).click()`,
    ],
  ] as const) {
    const waiting = await popupOf(source);
    await ask('/arrived');
    await hostOpens(`${host}?other`, `while ${way} is awaited`);
    await ask('/release');
    await waiting.close();
  }

  // Nor is a document held after it has left: a live preview, print windows.
  const session = await context.newCDPSession(page);
  for (const [way, source] of [
    [
      'a srcdoc that changes',
      "const { frameElement } = frame(); const next = (n) => { frameElement.onload = () => { refs.push(new WeakRef(frameElement.contentDocument)); if (n) next(n - 1); else document.title = 'done'; }; frameElement.srcdoc = '<p>' + n; }; next(3)",
    ],
    [
      'windows closed',
      "const next = (n) => { const win = wrote(open(''), '<p>print'); refs.push(new WeakRef(win.document)); win.close(); const wait = setInterval(() => { if (!win.closed) return; clearInterval(wait); if (n) next(n - 1); else document.title = 'done'; }, 20); }; next(3)",
    ],
  ] as const) {
    const program = await openFrame(page, `${url}a`, 'program');
    await act(program, `window.refs = []; ${WRITTEN} ${source}`);
    await expect.poll(() => program.title()).toBe('done');
    await soft
      .poll(
        async () => {
          await session.send('HeapProfiler.collectGarbage');
          return program.evaluate(() => {
            const { refs } = window as unknown as { refs: WeakRef<Document>[] };
            return refs.slice(0, -1).filter((ref) => ref.deref()).length;
          });
        },
        { message: `documents held by ${way}` },
      )
      .toBe(0);
  }
  await session.detach();

  // One that asks nobody, `mailto:`, leaves the evidence behind: for ten seconds, by the browser's clock.
  for (const [way, source] of [
    ['a blank window', "open('')"],
    ['a written one', "wrote(open(''), '<p>wait')"],
  ] as const) {
    const mail = await popupOf(`${source}.location.href = 'mailto:a@b.test'`);
    const left = Date.now();
    await expect
      .poll(() => Date.now() - left, { message: 'ten seconds', timeout: 15_000 })
      .toBeGreaterThan(10_500);
    await hostOpens(`${host}?mail`, `ten seconds after mailto: in ${way}`);
    await mail.close();
  }
}

/** What the program did once is no evidence for the host's next page. */
export async function proveEvidenceIsSpent(page: Page, url: string): Promise<void> {
  const host = new URL(page.url()).pathname;
  const isHost = (target: Frame | Page) =>
    target.evaluate(() => document.querySelector('main') !== null).catch(() => null);
  const soft = expect.configure({ soft: true });
  const popupOf = async (source: string) => {
    const opened = page.context().waitForEvent('page');
    await act(await openFrame(page, `${url}a`, 'program'), `${WRITTEN} ${source}`);
    return opened;
  };

  // The page of a window it opened: what is done there is that page's.
  for (const [way, source] of [
    ['open(url)', "open('/opened')"],
    ['open(), then sent', "open('').location.href = '/opened'"],
  ] as const) {
    const popup = await popupOf(source);
    // Its answer, not its address: the document has that before its body.
    await expect
      .poll(() => seen(popup).catch(() => null))
      .toEqual({ seen: '5173 GET /opened', at: '/opened' });
    await act(
      popup,
      `document.body.append(Object.assign(document.createElement('a'), { id: 'away', href: '${host}?away' })); document.querySelector('#away').click()`,
    );
    await expect.poll(() => seen(popup).catch(() => null)).toMatchObject({ at: `${host}?away` });
    soft(await isHost(await openFrame(page, `${host}?away`, 'own')), way).toBe(true);
    await popup.close();
  }

  // A page whose CSP refuses our script has none of its functions, though the program's page put them on
  // the blank window before it. Chromium keeps that `Window` for a page asked for before the window was
  // taken: in a frame always, in a popup only without COI.
  const notNative = (target: Frame | Page) =>
    target
      .evaluate(() =>
        location.pathname === '/csp'
          ? [
              window.open,
              HTMLElement.prototype.click,
              HTMLFormElement.prototype.submit,
              Document.prototype.open,
              Document.prototype.write,
              Document.prototype.writeln,
            ]
              .filter((one) => !/native code/.test(String(one)))
              .map(({ name }) => name)
          : null,
      )
      .catch(() => null);
  const refused = await popupOf("open('/csp')");
  await soft.poll(() => notNative(refused), { message: 'a window of open(url)' }).toEqual([]);
  await refused.close();
  for (const [way, then, kept] of [
    ["a frame taken by open('', name) before its page", '', []],
    // What the program itself put there stays, as in the browser.
    [
      'the same with functions of the program',
      'win.open = function ofProgram() {}; win.HTMLFormElement.prototype.submit = function ofProgramToo() {}',
      ['ofProgram', 'ofProgramToo'],
    ],
  ] as const) {
    await act(
      await openFrame(page, `${url}a`, 'program'),
      `const frame = document.createElement('iframe'); frame.name = 'taken'; frame.src = '/csp'; document.body.append(frame); const win = open('', 'taken'); ${then}`,
    );
    await soft
      .poll(() => notNative(frameOf(page, 'program').childFrames()[0] as Frame), { message: way })
      .toEqual(kept);
  }

  // While the window is blank they are there, as plain as the browser's, also when it is written again.
  for (const source of [
    "open('')",
    "const win = wrote(open(''), '<p>one'); win.document.close(); win.document.open(); wrote(win, '<p>two')",
  ]) {
    const blank = await popupOf(source);
    await soft
      .poll(
        () =>
          blank
            .evaluate(() =>
              [
                [HTMLElement.prototype, 'click'] as const,
                [HTMLFormElement.prototype, 'submit'] as const,
                ...['open', 'write', 'writeln'].map((name) => [Document.prototype, name] as const),
              ].map(([owner, name]) => {
                const { value, ...rest } = Object.getOwnPropertyDescriptor(owner, name) ?? {};
                return [typeof value, /native code/.test(String(value)), rest];
              }),
            )
            .catch(() => null),
        { message: `the functions of a blank window: ${source}` },
      )
      .toEqual(
        Array(5).fill([
          'function',
          false,
          { writable: true, enumerable: true, configurable: true },
        ]),
      );
    await blank.close();
  }

  // A dialog's form goes nowhere. The program and the host live at one path here, as at `/`.
  for (const [way, source] of [
    ['a dialog closed by its form', '<form method="dialog"><button>b</button></form>'],
    ['by a button', '<form method="post"><button formmethod="dialog">b</button></form>'],
  ] as const) {
    const program = await openFrame(page, `${url}${host.slice(1)}?${way}`, 'program');
    await act(
      program,
      `document.body.insertAdjacentHTML('beforeend', '<dialog>${source}</dialog>'); const dialog = document.querySelector('dialog'); dialog.showModal(); dialog.querySelector('button').click()`,
    );
    await expect
      .poll(() => program.evaluate(() => document.querySelector('dialog')?.open))
      .toBe(false);
    soft(await isHost(await openFrame(page, `${host}?${way}`, 'own')), way).toBe(true);
  }

  // One form of a blank window, while its answer is awaited.
  for (const [way, source] of [
    ['a written form', "wrote(open(''), paid.replace('/pay', '/held')).document.forms[0].submit()"],
    [
      'a built form',
      "const { document } = open(''), form = Object.assign(document.createElement('form'), { method: 'post', action: '/held' }); document.body.append(form); form.submit()",
    ],
  ] as const) {
    const waiting = await popupOf(source);
    const ask = (path: string) =>
      frameOf(page, 'program').evaluate(async (path) => (await fetch(path)).text(), path);
    await ask('/arrived');
    const opened = page.context().waitForEvent('page');
    await page.evaluate((url) => void window.open(url), `${host}?other`);
    const own = await opened;
    await soft.poll(() => isHost(own), { message: way }).toBe(true);
    await own.close();
    await ask('/release');
    await waiting.close();
  }
}

/**
 * `Location` with the server's own address, or that of another port of the project: the same answers
 * as on localhost. `otherUrl`: 3000 is served too.
 */
export async function proveRedirects(page: Page, url: string, otherUrl?: string): Promise<void> {
  const to = (status: number, target: string) =>
    `redirect?status=${status}&to=${encodeURIComponent(target)}`;
  const own = 'http://localhost:5173';
  const targets: [target: string, seen: string, at: string][] = [
    [`${own}/done?a=1#h`, '5173 GET /done?a=1', '/done?a=1#h'],
    ['http://127.0.0.1:5173/done', '5173 GET /done', '/done'],
    ['http://[::1]:5173/done', '5173 GET /done', '/done'],
    ['http://[::]:5173/done', '5173 GET /done', '/done'],
    ['http://localhost.:5173/done', '5173 GET /done', '/done'],
    ['//localhost:5173/done', '5173 GET /done', '/done'],
    ['/done', '5173 GET /done', '/done'],
  ];
  if (otherUrl !== undefined)
    targets.push(['http://localhost:3000/done?b#h', '3000 GET /done?b', '/done?b#h']);
  for (const [target, server, at] of targets) {
    const lands = (message: string) =>
      expect
        .poll(() => shown(page, 'program'), { message: `${target} ${message}`, timeout: 15_000 })
        .toEqual({ seen: server, at });
    await openFrame(page, `${url}${to(302, target)}`, 'program');
    await lands('opened by the host');
    await openFrame(page, `${url}a`, 'program');
    await act(frameOf(page, 'program'), `location.href = ${JSON.stringify(`/${to(302, target)}`)}`);
    await lands('by the page');
  }

  // No script takes the prefix off these: a CSP blocks it, a tab of its own has none.
  for (const target of ['/csp', `${own}/csp`]) {
    const blocked = await openFrame(page, `${url}${to(302, target)}`, 'program');
    expect(await seen(blocked), target).toEqual({ seen: '5173 GET /csp', at: '/csp' });
    const tab = await page.context().newPage();
    await tab.goto(new URL(`${url}${to(302, target)}`, page.url()).href);
    expect(await seen(tab), target).toEqual({ seen: '5173 GET /csp', at: '/csp' });
    await tab.close();
  }

  const frame = await openFrame(page, `${url}a`, 'program');
  const send = (from: Frame | Page, path: string, init: RequestInit = {}) =>
    from.evaluate(
      async ([path, init]) => {
        const response = await fetch(path, init);
        return { type: response.type, status: response.status, text: await response.text() };
      },
      [path, init] as const,
    );
  const answered = (text: string) =>
    expect.objectContaining({ status: 200, text: expect.stringContaining(text) });
  for (const restarted of [false, true])
    for (const [target, server] of targets) {
      if (restarted) await stopServiceWorker(page);
      expect(await send(frame, `/${to(301, target)}`), target).toEqual(
        answered(`<h1>${server}</h1>`),
      );
    }
  for (const [target, server] of targets.filter(([target]) =>
    target.startsWith('http://localhost'),
  )) {
    const body = { method: 'POST', body: 'sent' };
    const posted = `<h1>${server.replace('GET', 'POST')} sent</h1>`;
    for (const status of [307, 308])
      expect(await send(frame, `/${to(status, target)}`, body), target).toEqual(answered(posted));
    expect(await send(frame, `/${to(303, target)}`, body)).toEqual(answered(`<h1>${server}</h1>`));
    expect(await send(frame, `/${to(302, target)}`, { redirect: 'manual' })).toEqual({
      type: 'opaqueredirect',
      status: 0,
      text: '',
    });
    // The host's own `fetch` of a preview address.
    expect(await send(page, `${url}${to(302, target)}`)).toEqual(answered(`<h1>${server}</h1>`));
    // No browser between them: the header is the server's.
    expect((await send(frame, `/inside?to=${encodeURIComponent(target)}`)).text).toBe(
      `${target} ${target}`,
    );
  }
  expect(
    await frame.evaluate(
      async (path) => (await fetch(path)).headers.get('location'),
      `/${to(201, `${own}/made`)}`,
    ),
  ).toBe(`${own}/made`);

  // Nobody in the project listens there, or it is no address of the project.
  for (const target of [
    'http://localhost:3999/done',
    'https://localhost:5173/done',
    'http://rifty.test/done',
  ]) {
    const asked = page.waitForRequest(target);
    expect(await send(frame, `/${to(302, target)}`).catch(() => 'failed')).toBe('failed');
    await asked;
  }
  // Nor has that server TLS for a socket.
  const closed = frame.evaluate(
    () =>
      new Promise((resolve) => {
        const socket = new WebSocket('wss://localhost:5173/');
        socket.onopen = () => resolve('open');
        socket.onclose = ({ code }) => resolve(code);
      }),
  );
  expect(await closed).toBe(1006);
}

/** A program names itself and its neighbours by `http://localhost:<port>`, in its pages too. */
export async function proveLocalhostAddresses(page: Page, url: string): Promise<void> {
  const own = 'http://localhost:5173';
  const other = 'http://localhost:3000';
  const link = (to: string, more = '') =>
    `const link = document.createElement('a'); link.href = '${to}'; ${more}; document.body.append(link); link.click()`;
  const form = (to: string, how: string, submit = 'form.requestSubmit(form.lastChild)') =>
    `const form = document.createElement('form'); form.action = '${to}'; ${how};
     form.innerHTML = '<textarea name="t">a\\nb</textarea><input name="ü" value="&=+"><button name="by" value="me">s</button>';
     document.body.append(form); ${submit}`;
  const sent = 't=a%0D%0Ab&%C3%BC=%26%3D%2B';
  const post = "form.method = 'post'";
  const hiding = 'append remove method action submit enctype name getAttribute setAttribute'.split(
    ' ',
  );
  const steps: [act: string, seen: string, at: string][] = [
    [link(`${own}/x?q=1#h`), '5173 GET /x?q=1', '/x?q=1#h'],
    [link(`${own}/a?q=1#there`), '5173 GET /a?q=1', '/a?q=1#there'],
    [link('http://127.0.0.1:5173/x'), '5173 GET /x', '/x'],
    [link('http://[::]:3000/x'), '3000 GET /x', '/x'],
    [`location.href = 'http://localhost.:5173/x'`, '5173 GET /x', '/x'],
    [link(`${other}/x?q=1#h`), '3000 GET /x?q=1', '/x?q=1#h'],
    [link(`${other}/preview/5173/x`), '3000 GET /preview/5173/x', '/preview/5173/x'],
    [`location.href = '${own}/x'`, '5173 GET /x', '/x'],
    [`location.replace('${other}/x')`, '3000 GET /x', '/x'],
    [`location.href = '/refresh?to=${encodeURIComponent(`${own}/x`)}'`, '5173 GET /x', '/x'],
    [`location.href = '/refresh?to=${encodeURIComponent(`${other}/x`)}'`, '3000 GET /x', '/x'],
    [form(`${own}/x`, ''), `5173 GET /x?${sent}&by=me`, `/x?${sent}&by=me`],
    [form(`${other}/x?gone`, ''), `3000 GET /x?${sent}&by=me`, `/x?${sent}&by=me`],
    [form(`${own}/x?q`, post), `5173 POST /x?q ${sent}&by=me`, '/x?q'],
    [form(`${own}/x`, post, 'form.submit()'), `5173 POST /x ${sent}`, '/x'],
    [form(`${other}/x`, post), `3000 POST /x ${sent}&by=me`, '/x'],
    [
      form(`${other}/x`, `${post}; form.enctype = 'text/plain'`),
      '3000 POST /x t=a b ü=&=+ by=me',
      '/x',
    ],
    // The program adds a field, sets the encoding as it submits, sends its links to new windows.
    [
      form(
        `${other}/x`,
        `${post}; document.addEventListener('formdata', (e) => e.formData.append('csrf', 'T'))`,
      ),
      `3000 POST /x ${sent}&by=me&csrf=T`,
      '/x',
    ],
    [
      form(
        `${other}/x`,
        `${post}; form.onsubmit = () => { new FormData(form); form.enctype = 'text/plain'; }`,
      ),
      '3000 POST /x t=a b ü=&=+ by=me',
      '/x',
    ],
    [
      form(
        `${other}/x`,
        `${post}; form.target = '_self'; document.head.insertAdjacentHTML('beforeend', '<base target="_blank">')`,
      ),
      `3000 POST /x ${sent}&by=me`,
      '/x',
    ],
    // Fields that hide the form's own properties and methods.
    [
      form(
        `${other}/x`,
        `${post}; form.enctype = 'text/plain'`,
        `form.innerHTML = '${hiding.map((name) => `<input name="${name}" value="1">`).join('')}'; form.requestSubmit()`,
      ),
      `3000 POST /x ${hiding.map((name) => `${name}=1`).join(' ')}`,
      '/x',
    ],
    // In a shadow tree only `navigate` tells of the form.
    [
      `const root = document.body.attachShadow({ mode: 'closed' });
       root.innerHTML = '<form method="post" enctype="text/plain" action="${other}/x"><input name="form" value="1 2"></form>';
       root.firstChild.requestSubmit()`,
      '3000 POST /x form=1 2',
      '/x',
    ],
    [
      form(
        `${other}/x`,
        `${post}; form.acceptCharset = 'windows-1252'`,
        `form.insertAdjacentHTML('beforeend', '<input type="hidden" name="_charset_">'); form.submit()`,
      ),
      '3000 POST /x t=a%0D%0Ab&%FC=%26%3D%2B&_charset_=windows-1252',
      '/x',
    ],
    [form(`${own}/303`, post), '5173 GET /done', '/done'],
  ];
  const at = { seen: '5173 GET /a?q=1', at: '/a?q=1' };
  const lands = (message: string, there: { seen: string; at: string }) =>
    expect
      .poll(
        async () => {
          const now = await shown(page, 'program');
          return now && { ...now, seen: now.seen?.replace(/\s+/g, ' ').trim() };
        },
        { message, timeout: 15_000 },
      )
      .toEqual(there);
  // Back and forward between the ports, at one address on both; as many entries as on localhost.
  // First: Chromium keeps 50.
  const start = await openFrame(page, `${url}a?q=1`, 'program');
  const before = await start.evaluate(() => history.length);
  // To the address the page is at: it loads again, and adds no entry.
  for (const source of [link(`${own}/a?q=1`), `location.href = '${own}/a?q=1'`]) {
    await act(start, `window.stale = true; ${source}`);
    await expect
      .poll(() => start.evaluate(() => 'stale' in window).catch(() => true), { message: source })
      .toBe(false);
    await lands(source, at);
    expect(await start.evaluate(() => history.length), source).toBe(before);
  }
  await act(start, `history.pushState(null, '', '/b'); ${link(`${other}/a?q=1`)}`);
  const there = { seen: '3000 GET /a?q=1', at: '/a?q=1' };
  await lands('the other port', there);
  expect(await frameOf(page, 'program').evaluate(() => history.length)).toBe(before + 2);
  for (const [source, back] of [
    [`location.replace('${other}/r')`, { seen: '3000 GET /r', at: '/r' }],
    [`location.replace('${other}/a?q=1')`, there],
    ['history.back()', { seen: '5173 GET /b', at: '/b' }],
    ['history.forward()', there],
    ['history.go(-2)', at],
    ['history.go(2)', there],
  ] as const) {
    await act(frameOf(page, 'program'), source);
    await lands(source, back);
    expect(await frameOf(page, 'program').evaluate(() => history.length), source).toBe(before + 2);
  }
  // From a page without the script, and back to it.
  const json = async () => (await frameOf(page, 'program').locator('body').innerText()).trim();
  await openFrame(page, `${url}a?q=1`, 'program');
  await act(frameOf(page, 'program'), link(`${other}/data.json`));
  await expect.poll(json).toBe('{"json":true}');
  await page.evaluate(() => history.back());
  await lands('back from JSON', at);
  await page.evaluate(() => history.forward());
  await expect.poll(json).toBe('{"json":true}');

  for (const [source, server, address] of steps) {
    await openFrame(page, `${url}a?q=1`, 'program');
    await act(frameOf(page, 'program'), source);
    await lands(source, { seen: server, at: address });
  }

  // A file keeps its name, type and bytes.
  await openFrame(page, `${url}a?q=1`, 'program');
  await act(
    frameOf(page, 'program'),
    `const form = document.createElement('form'); form.action = '${other}/x'; form.method = 'post';
     form.enctype = 'multipart/form-data'; form.innerHTML = '<input type="file" name="f"><input type="file" name="none">';
     const files = new DataTransfer(); files.items.add(new File(['bytes'], 'a.txt', { type: 'text/x' }));
     form.firstChild.files = files.files; document.body.append(form); form.submit()`,
  );
  await expect
    .poll(async () => (await shown(page, 'program'))?.seen, { timeout: 15_000 })
    .toMatch(
      /^3000 POST \/x -+\S+\s+Content-Disposition: form-data; name="f"; filename="a.txt"\s+Content-Type: text\/x\s+bytes\s+\S+\s+Content-Disposition: form-data; name="none"; filename=""\s+Content-Type: application\/octet-stream\s/,
    );

  // A form into a frame with a page of the program goes as the form says, from the page it is in.
  const parent = await openFrame(page, `${url}a?q=1`, 'program');
  await parent.evaluate(
    (action) =>
      new Promise<void>((resolve) => {
        const kid = Object.assign(document.createElement('iframe'), { name: 'kid', src: '/kid' });
        kid.addEventListener('load', () => resolve(), { once: true });
        document.body.insertAdjacentHTML(
          'beforeend',
          `<form method="post" target="kid" enctype="multipart/form-data" action="${action}"><input type="file" name="f"></form>`,
        );
        document.body.append(kid);
      }),
    `${other}/up`,
  );
  await act(
    parent,
    `const form = document.querySelector('[target=kid]'); const files = new DataTransfer();
     files.items.add(new File(['bytes'], 'a.txt', { type: 'text/x' })); form.firstChild.files = files.files; form.submit()`,
  );
  await expect
    .poll(async () => (await shown(page, 'kid'))?.seen, { timeout: 15_000 })
    .toMatch(/^3000 POST \/up -+\S+\s+Content-Disposition: form-data; name="f"; filename="a.txt"/);
  expect(await seen(frameOf(page, 'program'))).toEqual(at);

  // A fragment of its own address loads nothing; a link says whether it names its page.
  const same = await openFrame(page, `${url}a?q=1`, 'program');
  await same.evaluate(() => Object.assign(window, { same: true }));
  await act(same, `location.href = '${own}/a?q=1#'`);
  await expect.poll(() => same.evaluate(() => location.href.endsWith('#'))).toBe(true);
  expect(await same.evaluate(() => Reflect.get(window, 'same'))).toBe(true);
  for (const [more, says] of [
    ['', true],
    ["link.rel = 'noreferrer'", false],
  ] as const) {
    await openFrame(page, `${url}a?q=1`, 'program');
    await act(frameOf(page, 'program'), link(`${other}/x`, more));
    await lands(`link ${more}`, { seen: '3000 GET /x', at: '/x' });
    expect(await frameOf(page, 'program').evaluate(() => document.referrer !== '')).toBe(says);
  }

  // A file at its own address is saved, as one of its origin; of another port `download` says nothing.
  await openFrame(page, `${url}a?q=1`, 'program');
  const saved = page.waitForEvent('download');
  await act(frameOf(page, 'program'), link(`${own}/x`, "link.download = 'o.txt'"));
  expect((await saved).suggestedFilename()).toBe('o.txt');
  expect(await seen(frameOf(page, 'program'))).toEqual(at);
  await act(frameOf(page, 'program'), link(`${other}/x`, "link.download = 'o.txt'"));
  await lands('download of another port', { seen: '3000 GET /x', at: '/x' });

  // The program has its say, and hears of no failure of ours.
  const frame = await openFrame(page, `${url}a?q=1`, 'program');
  await frame.evaluate(() => {
    const heard: string[] = [];
    Object.assign(window, { heard });
    const navigation = Reflect.get(window, 'navigation') as EventTarget;
    navigation.addEventListener('navigateerror', () => heard.push('error'));
    navigation.addEventListener('navigate', (event) => {
      heard.push(`${event.defaultPrevented}`);
      event.preventDefault();
      heard.push(`${event.defaultPrevented}`);
    });
  });
  // Rejections are told of in their order: one of ours would come before the program's `end`.
  await frame.evaluate(
    (to) =>
      new Promise<void>((resolve) => {
        window.addEventListener('unhandledrejection', ({ reason }) => {
          Reflect.get(window, 'heard').push(String(reason));
          if (reason === 'end') resolve();
        });
        location.href = to;
        void Promise.reject('end');
      }),
    `${own}/x`,
  );
  expect(await frame.evaluate(() => Reflect.get(window, 'heard'))).toEqual([
    'false',
    'true',
    'error',
    'end',
  ]);
  expect(await seen(frame)).toEqual(at);

  const files: string[] = [];
  page.on('download', (file) => files.push(file.suggestedFilename()));
  for (const no of ['() => false', '(e) => { e.returnValue = false; }'])
    for (const goes of [link(`${other}/x`), link('/x', "link.download = 'no.txt'")]) {
      const stays = await openFrame(page, `${url}a?q=1`, 'program');
      await stays.evaluate(
        ([no, goes]) =>
          new Promise((resolve) => {
            const navigation = Reflect.get(window, 'navigation');
            navigation.onnavigate = new Function(`return ${no}`)();
            navigation.onnavigateerror = resolve;
            new Function(goes as string)();
          }),
        [no, goes],
      );
      expect(await seen(stays), no).toEqual(at);
    }
  expect(files).toEqual([]);

  // It hears of each once: of another port as of another origin, of its own as of its origin, so its router
  // takes that one over.
  const { origin } = new URL(page.url());
  for (const [to, heard, seen] of [
    [`${other}/x`, [`${other}/x`, false, 'A'], '3000 GET /x'],
    [`${own}/x`, [`${origin}/x`, true, 'A'], '5173 GET /x'],
  ] as const) {
    await openFrame(page, `${url}a?q=1`, 'program');
    await act(
      frameOf(page, 'program'),
      `const heard = top.heard = []; navigation.addEventListener('navigate', (e) => { heard.push([e.destination.url, e.canIntercept, e.sourceElement?.tagName]); }); ${link(to)}`,
    );
    await lands(to, { seen, at: '/x' });
    expect(await page.evaluate(() => Reflect.get(window, 'heard')), to).toEqual([heard]);
  }
  await openFrame(page, `${url}a?q=1`, 'program');
  await act(
    frameOf(page, 'program'),
    `navigation.addEventListener('navigate', (e) => { if (e.canIntercept) e.intercept(); }); ${link(`${own}/x`)}`,
  );
  await lands('a router', { seen: at.seen, at: '/x' });

  // Nobody in the project listens there: the browser's, as before.
  for (const target of ['http://localhost:3999/x', 'https://localhost:5173/x']) {
    await openFrame(page, `${url}a?q=1`, 'program');
    const asked = page.waitForRequest(target);
    await act(frameOf(page, 'program'), link(target));
    await asked;
  }
}

/** `[name, how]`: `form` is in the page, `how` sends it. Its `formdata` listeners add, count, clear. */
export const FORM_LISTENERS: [string, string][] = [
  [
    'once',
    "form.addEventListener('formdata', (e) => e.formData.append('csrf', 'token'), { once: true }); form.requestSubmit()",
  ],
  [
    'counter',
    "let n = 0; form.addEventListener('formdata', (e) => e.formData.append('n', ++n)); form.requestSubmit()",
  ],
  [
    'clear',
    "form.addEventListener('formdata', () => { form.word.value = ''; }); form.requestSubmit()",
  ],
];

/** The form changes once the browser took its data, before the navigation: no `formdata` listener. */
export const FORM_CHANGES_AFTER_SUBMIT: [string, string][] = [
  [
    'timer',
    "form.addEventListener('submit', () => setTimeout(() => { form.word.disabled = true; })); form.requestSubmit()",
  ],
  ['after submit()', "form.submit(); form.word.value = ''"],
  [
    'after a click',
    "form.addEventListener('click', () => setTimeout(() => { form.word.value = ''; })); form.lastChild.click()",
  ],
];

/** Several submits of a form before the navigation: the browser sends the last one no handler cancelled. */
export const FORM_SUBMITS_AT_ONCE: [string, string][] = [
  [
    'the second cancelled',
    "let n = 0; form.addEventListener('submit', (e) => { if (n++) e.preventDefault(); }); form.requestSubmit(); form.word.value = 'late'; form.requestSubmit(); new FormData(form)",
  ],
  [
    'submit() in a handler of submit',
    "form.addEventListener('submit', () => { form.submit(); form.word.value = 'changed'; }); form.requestSubmit()",
  ],
  [
    'cancelled once sent, then a cancelled one',
    "let n = 0; form.addEventListener('submit', async (e) => { if (n++) return e.preventDefault(); await 0; e.preventDefault(); form.word.value = 'late'; form.requestSubmit(); }); form.requestSubmit()",
  ],
  [
    'the first of a form out of the page',
    "form.addEventListener('submit', () => form.remove(), { once: true }); form.requestSubmit(); document.body.append(form); form.requestSubmit(); form.word.value = 'late'; new FormData(form)",
  ],
  [
    'a dialog closed, then a cancelled one',
    "form.submit(); form.method = 'dialog'; form.submit(); form.method = 'post'; form.addEventListener('submit', (e) => e.preventDefault()); form.requestSubmit()",
  ],
  [
    'one out of the page, then a cancelled one',
    "form.submit(); form.remove(); form.submit(); document.body.append(form); form.addEventListener('submit', (e) => e.preventDefault()); form.requestSubmit()",
  ],
  [
    'an event of the program next',
    "form.submit(); form.word.value = 'late'; form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))",
  ],
];

/**
 * A form sent to `http://localhost:<port>` carries the data the browser took as it was submitted, as
 * the same form to its own path does: that one the browser sends to the Service Worker itself.
 */
export async function proveFormsAsCollected(
  page: Page,
  url: string,
  cases: [string, string][],
): Promise<void> {
  const sent = async (to: string, how: string) => {
    await openFrame(page, `${url}a?q=1`, 'program');
    await act(
      frameOf(page, 'program'),
      `const form = document.createElement('form'); form.method = 'post'; form.action = '${to}';
       form.innerHTML = '<input name="word" value="good"><button>s</button>'; document.body.append(form); ${how}`,
    );
    const message = `${to}: ${how}`;
    await expect
      .poll(async () => (await shown(page, 'program'))?.seen ?? '', { message, timeout: 15_000 })
      .toMatch(/^\d+ POST \/x/);
    return (await seen(frameOf(page, 'program'))).seen;
  };
  for (const [name, how] of cases) {
    const native = await sent('/x', how);
    for (const port of [5173, 3000])
      expect(await sent(`http://localhost:${port}/x`, how), name).toBe(
        native?.replace(/^5173/, String(port)),
      );
  }
}

/** A page that sends no referrer keeps its frames and windows. */
export async function proveNoReferrer(page: Page, url: string): Promise<void> {
  const frame = await openFrame(page, `${url}unsaid`, 'program');
  await expect.poll(() => shown(page, 'inner')).toEqual({ seen: '5173 GET /inner', at: '/inner' });
  const opened = page.context().waitForEvent('page');
  await act(frame, "window.open('').location.href = '/later'");
  const popup = await opened;
  await expect
    .poll(() => seen(popup).catch(() => null))
    .toEqual({ seen: '5173 GET /later', at: '/later' });
  await popup.close();
}

/**
 * A page asked whose an `about:` document is must leave its blank frames alone: Chromium keeps the blank
 * window for the page that comes, and one whose `navigator.serviceWorker` was read before has no
 * `controller` ever. Such a page tells the Service Worker nothing, so a window it opens is the host's.
 */
export async function proveLoadingFrames(page: Page, url: string): Promise<void> {
  const frame = await openFrame(page, `${url}a/b`, 'program');
  /** A frame that nobody knows yet asks the program's server: whose is it? */
  const ask = () =>
    frame.evaluate(
      () =>
        new Promise((resolve) => {
          addEventListener('message', ({ data }) => resolve(data), { once: true });
          const asker = document.createElement('iframe');
          asker.srcdoc =
            "<script>location.hash = 'x'; fetch('/api/asker').then((r) => r.text()).then((t) => parent.postMessage(t, '*'))</script>";
          document.body.append(asker);
        }),
    );
  const release = () => frame.evaluate(() => fetch('/release').then((response) => response.text()));
  const controlled = () =>
    containerOf(frameOf(page, 'held')).then((its) =>
      its.evaluate((its) => its.controller !== null),
    );
  /** What the frame is before its page is asked for, and how that is done. */
  const ways: readonly [name: string, before: Record<string, string>, go: string][] = [
    ['src', { src: '/held' }, ''],
    ['location', {}, "held.contentWindow.location.href = '/held'"],
    ['link', {}, 'link.click()'],
    ['about:blank#init, then a link', { src: 'about:blank#init' }, 'link.click()'],
    ['srcdoc, then a link', { srcdoc: '<p>text' }, 'link.click()'],
  ];
  for (const [way, before, go] of ways)
    for (const blankAsked of go === '' ? [false] : [false, true]) {
      const message = blankAsked ? `${way}, asked before too` : way;
      await frame.evaluate(async (before) => {
        document.querySelector('[name=held]')?.remove();
        const held = Object.assign(document.createElement('iframe'), { name: 'held', ...before });
        const loaded = new Promise((resolve) => held.addEventListener('load', resolve));
        document.body.append(held);
        if (before.srcdoc) await loaded;
      }, before);
      if (blankAsked) expect(await ask(), message).toBe('5173 GET /api/asker');
      await frame.evaluate((go) => {
        const held = document.querySelector('[name=held]');
        const link = Object.assign(document.createElement('a'), { href: '/held', target: 'held' });
        document.body.append(link);
        new Function('held', 'link', go)(held, link);
      }, go);
      expect(await ask(), message).toBe('5173 GET /api/asker');
      await release();
      await expect
        .poll(() => shown(page, 'held'), { message })
        .toEqual({ seen: '5173 GET /held', at: '/held' });
      const opened = page.context().waitForEvent('page');
      await act(frameOf(page, 'held'), "document.querySelector('#blank').click()");
      const popup = await opened;
      await expect
        .poll(() => seen(popup).catch(() => null), { message: `${message}, then a new window` })
        .toEqual({ seen: '5173 GET /blank', at: '/blank' });
      await popup.close();
      expect(await controlled(), message).toBe(true);
    }
  // `srcdoc` has a `controller` from its first line: asked while its script is on the way, it keeps it.
  await frame.evaluate(() => {
    document.querySelector('[name=held]')?.remove();
    const held = Object.assign(document.createElement('iframe'), { name: 'held' });
    held.srcdoc = '<script src="/held.js"></script><p>text';
    document.body.append(held);
  });
  await expect.poll(() => frameOf(page, 'held').url()).toBe('about:srcdoc');
  expect(await ask(), 'srcdoc').toBe('5173 GET /api/asker');
  await release();
  await expect
    .poll(() => frameOf(page, 'held').evaluate(() => document.readyState))
    .toBe('complete');
  expect(await controlled(), 'srcdoc').toBe(true);
  expect(await frameOf(page, 'held').evaluate(() => fetch('/api/held').then((r) => r.text()))).toBe(
    '5173 GET /api/held',
  );
}

/** "Open link in new tab" of the browser's menu: the page gets neither `click` nor `auxclick`. */
export async function proveLinkMenu(page: Page, url: string): Promise<void> {
  const frame = await openFrame(page, `${url}a/b`, 'program');
  await frame.locator('#absolute').hover();
  // The menu opens on the press and takes the release.
  await page.mouse.down({ button: 'right' });
  const tab = await page.context().newPage();
  const session = await page.context().newCDPSession(tab);
  // The menu itself is the browser's own window: its navigation, as Chromium sends it.
  await session.send('Page.navigate', {
    url: new URL('/about/?x=1', page.url()).href,
    referrer: await frame.evaluate(() => location.href),
    transitionType: 'link',
    referrerPolicy: 'unsafeUrl',
  });
  await expect
    .poll(() => seen(tab).catch(() => null))
    .toEqual({ seen: '5173 GET /about/?x=1', at: '/about/?x=1' });
  await tab.close();
  await page.mouse.up({ button: 'right' });
}

const ELSEWHERE = 'http://elsewhere.test/';

/** Another site: a page, and at `/file` a download. */
async function atElsewhere(page: Page, prove: () => Promise<void>): Promise<void> {
  const headers = {
    'cross-origin-embedder-policy': 'require-corp',
    'cross-origin-resource-policy': 'cross-origin',
  };
  await page.route(`${ELSEWHERE}**`, (route) =>
    route.request().url().endsWith('/file')
      ? route.fulfill({ headers: { 'content-disposition': 'attachment' }, body: 'file' })
      : route.fulfill({ headers, contentType: 'text/html', body: '<h1>elsewhere</h1>' }),
  );
  await prove();
  await page.unroute(`${ELSEWHERE}**`);
}

/** Back from another site, however the page went there. */
export async function proveReturn(page: Page, url: string): Promise<void> {
  const program = () => shown(page, 'program');
  const go = (steps: number) => page.evaluate((steps) => history.go(steps), steps);
  await atElsewhere(page, async () => {
    for (const [name, leave, steps, restarted] of [
      ['a link', `location.href = '${ELSEWHERE}'`, -1, false],
      ['a redirect of the program', "location.href = '/out'", -1, false],
      ['two pages back', `location.href = '${ELSEWHERE}'`, -2, false],
      ['a SW restart meanwhile', `location.href = '${ELSEWHERE}'`, -1, true],
      ['the SW stopped while the second page was read', `location.href = '${ELSEWHERE}'`, -2, true],
    ] as const)
      await test.step(name, async () => {
        const frame = await openFrame(page, `${url}x`, 'program');
        await frame.evaluate(() => history.pushState({ mine: 1 }, '', '/route'));
        if (steps === -2) {
          await act(frame, "location.href = '/y'");
          await expect.poll(program).toEqual({ seen: '5173 GET /y', at: '/y' });
          if (restarted) await stopServiceWorker(page);
        }
        await act(frameOf(page, 'program'), leave);
        await expect.poll(program).toEqual({ seen: 'elsewhere', at: '/' });
        if (restarted && steps === -1) await stopServiceWorker(page);
        await go(steps);
        await expect.poll(program).toEqual({ seen: '5173 GET /route', at: '/route' });
        expect(await frameOf(page, 'program').evaluate(() => history.state)).toEqual({ mine: 1 });
      });
    await test.step('a frame in the page, where it had gone', async () => {
      await openFrame(page, `${url}unsaid`, 'program');
      const inner = () => shown(page, 'inner');
      await expect.poll(inner).toEqual({ seen: '5173 GET /inner', at: '/inner' });
      await act(frameOf(page, 'inner'), "location.href = '/deep'");
      await expect.poll(inner).toEqual({ seen: '5173 GET /deep', at: '/deep' });
      await act(frameOf(page, 'program'), `location.href = '${ELSEWHERE}'`);
      await expect.poll(program).toEqual({ seen: 'elsewhere', at: '/' });
      await go(-1);
      await expect.poll(program).toEqual({ seen: '5173 GET /unsaid', at: '/unsaid' });
      await expect.poll(inner).toEqual({ seen: '5173 GET /deep', at: '/deep' });
    });
    await test.step('another preview of the port loaded meanwhile', async () => {
      await openFrame(page, `${url}x`, 'program');
      await openFrame(page, `${url}z`, 'second');
      await act(frameOf(page, 'program'), `location.href = '${ELSEWHERE}'`);
      await expect.poll(program).toEqual({ seen: 'elsewhere', at: '/' });
      await openFrame(page, `${url}z`, 'second');
      await go(-1);
      await expect.poll(program).toEqual({ seen: '5173 GET /x', at: '/x' });
      await page.evaluate(() => document.querySelector('[name=second]')?.remove());
    });
    // A page that left keeps no address from the host.
    const host = new URL(page.url()).pathname;
    const isHost = async () =>
      (await openFrame(page, host, 'own')).evaluate(() => document.querySelector('main') !== null);
    const frame = await openFrame(page, url, 'program');
    await frame.evaluate((host) => history.replaceState(null, '', host), host);
    await act(frame, "location.href = '/y'");
    await expect.poll(program).toEqual({ seen: '5173 GET /y', at: '/y' });
    expect(await isHost(), 'the program went to a page of its own').toBe(true);
    await frameOf(page, 'program').evaluate((host) => history.replaceState(null, '', host), host);
    await page.evaluate(() => document.querySelector('[name=program]')?.remove());
    expect(await isHost(), 'the host removed the frame').toBe(true);
    const gone = await openFrame(page, url, 'program');
    await gone.evaluate((host) => history.replaceState(null, '', host), host);
    await act(gone, `location.href = '${ELSEWHERE}'`);
    await expect.poll(program).toEqual({ seen: 'elsewhere', at: '/' });
    expect(await isHost(), 'the program is on another site').toBe(true);
  });
}

/** A blank frame, a blank window or a click on `#top` of a program says nothing of others' navigations. */
export async function proveBlankClaimsNothing(
  page: Page,
  url: string,
  otherUrl?: string,
): Promise<void> {
  const host = new URL(page.url()).pathname;
  const isHost = (target: Frame | Page) =>
    target.evaluate(() => document.querySelector('main') !== null);
  const frame = await openFrame(page, url, 'program');
  const blank = page.context().waitForEvent('page');
  await frame.evaluate((host) => {
    history.replaceState(null, '', host);
    const link = Object.assign(document.createElement('a'), { href: '#top' });
    document.body.append(document.createElement('iframe'), link);
    link.click();
    window.open('');
  }, host);
  const window = await blank;
  expect(await isHost(await openFrame(page, `${host}?own`, 'own')), 'a blank frame').toBe(true);
  expect(await isHost(await openFrame(page, host, 'own')), 'a click on #top').toBe(true);
  const opened = page.context().waitForEvent('page');
  await page.evaluate((host) => void globalThis.open(host), `${host}?popup`);
  const popup = await opened;
  await expect.poll(() => isHost(popup).catch(() => null), 'a blank window').toBe(true);
  await popup.close();
  await window.close();
  if (otherUrl === undefined) return;
  const other = await openFrame(page, otherUrl, 'other');
  await other.evaluate((host) => {
    history.replaceState(null, '', host);
    const inner = document.createElement('iframe');
    inner.name = 'neighbour';
    inner.src = '/neighbour';
    document.body.append(inner);
  }, host);
  await expect
    .poll(() => shown(page, 'neighbour'))
    .toEqual({ seen: '3000 GET /neighbour', at: '/neighbour' });
}

/** The first request after a SW restart, with a second tab of the host in front. */
export async function proveFirstRequest(page: Page, url: string, otherUrl?: string): Promise<void> {
  const frame = await openFrame(page, url, 'program');
  const tab = await page.context().newPage();
  await tab.goto(page.url());
  await tab.bringToFront();
  const text = (path: string) => frame.evaluate(async (path) => (await fetch(path)).text(), path);
  await stopServiceWorker(page);
  expect(await text('/api/x')).toBe('5173 GET /api/x');
  if (otherUrl !== undefined) {
    await stopServiceWorker(page);
    expect(await text(`${new URL(otherUrl, page.url()).pathname}api/x`)).toBe('3000 GET /api/x');
  }
  await tab.close();
}

/** The host keeps its own: beside a program at the same address, with the same URL, and hung. */
export async function proveHostKeepsItsOwn(page: Page, url: string): Promise<void> {
  const host = new URL(page.url()).pathname;
  const isHost = (target: Frame | Page) =>
    target.evaluate(() => document.querySelector('main') !== null);
  const frame = await openFrame(page, url, 'program');
  // The program shows a frame of the host's URL, stands there and links there. In this order: Chromium
  // loads no frame whose URL two of its ancestors have.
  await frame.evaluate((host) => {
    const same = document.createElement('iframe');
    same.name = 'same';
    same.src = host;
    document.body.append(same);
  }, host);
  await expect.poll(() => shown(page, 'same')).toEqual({ seen: `5173 GET ${host}`, at: host });
  await frame.evaluate((host) => {
    history.pushState(null, '', host);
    const link = Object.assign(document.createElement('a'), { href: host });
    link.addEventListener('click', (event) => event.preventDefault());
    document.body.append(link);
    link.click();
  }, host);
  expect(await isHost(await openFrame(page, host, 'own'))).toBe(true);
  const opened = page.context().waitForEvent('page');
  await page.evaluate((host) => void window.open(host), host);
  const popup = await opened;
  await expect.poll(() => isHost(popup).catch(() => null)).toBe(true);
  await popup.close();

  // A program page of another tab that never answers.
  const tab = await page.context().newPage();
  await tab.goto(new URL(url, page.url()).href);
  await expect.poll(() => seen(tab)).toMatchObject({ seen: '5173 GET /' });
  // The hung page answers nothing any more, Playwright neither.
  void act(tab, "localStorage.setItem('hung', '1'); for (;;);").catch(() => {});
  await expect.poll(() => page.evaluate(() => localStorage.getItem('hung'))).toBe('1');
  expect(await isHost(await openFrame(page, host, 'own'))).toBe(true);
  expect(await isHost(await openFrame(page, host, 'own'))).toBe(true);
  expect(await page.evaluate(async (host) => (await fetch(host)).status, host)).toBe(200);
  await tab.close({ runBeforeUnload: false });
}

/** ADR-0160: what a program says of itself moves neither the host's requests nor another port's. */
export async function proveForgeryFails(page: Page, url: string, otherUrl?: string): Promise<void> {
  const other = otherUrl === undefined ? null : await openFrame(page, otherUrl, 'other');
  const frame = await openFrame(page, `${url}frames`, 'program');
  const forge = async (target: Frame) =>
    (await containerOf(target)).evaluate((its) => {
      const worker = its.controller as ServiceWorker;
      const versions = { frameVersion: '1', routingVersion: '9' };
      for (const message of [
        { type: 'rifty:preview:child/v1', token: 'forged', port: 3000 },
        { type: 'rifty:preview:listens/v1', port: 3000 },
        { type: 'rifty:preview:ready', ports: [3000], ...versions },
        { type: 'rifty:preview:goodbye', ports: [3000], ...versions },
      ])
        worker.postMessage(message);
    });
  const text = (target: Frame | Page, path: string) =>
    target.evaluate(async (path) => (await fetch(path)).text(), path);
  for (const restarted of [false, true]) {
    if (restarted) await stopServiceWorker(page);
    await forge(frame);
    await forge(frameOf(page, 'srcdoc'));
    if (other) expect(await text(other, '/api/x')).toBe('3000 GET /api/x');
    expect(await text(frame, '/api/x')).toBe('5173 GET /api/x');
    expect(await text(page, '/api/x')).not.toContain('GET /api/x');
  }
}

/** The script does not run there, so the page keeps its prefix and is routed by it, as before. */
export async function proveBlockedScript(page: Page, url: string): Promise<void> {
  const path = new URL(url, page.url()).pathname;
  const frame = await openFrame(page, `${url}csp`, 'program');
  expect(await seen(frame)).toEqual({ seen: '5173 GET /csp', at: `${path}csp` });
  expect(await frame.evaluate(async () => (await fetch('/api/x')).text())).toBe('5173 GET /api/x');
  // Not by `act`: the page's CSP stops `new Function`.
  await frame.evaluate(() => {
    setTimeout(() => document.querySelector<HTMLElement>('#absolute')?.click());
  });
  await expect
    .poll(() => shown(page, 'program'))
    .toEqual({ seen: '5173 GET /about/?x=1', at: '/about/?x=1#top' });
}

type Write = (path: string, text: string) => Promise<void>;

/** A download from another site changes no address a router reads, then or on the way back. */
async function proveRoutersAfterDownload(
  page: Page,
  url: string,
  shows: (route: string) => Promise<void>,
): Promise<void> {
  const program = page.frameLocator('[name=program]');
  await atElsewhere(page, async () => {
    await openFrame(page, url, 'program');
    await shows('home');
    // Every address the page has, from the click on.
    await frameOf(page, 'program').evaluate(() => {
      const at = new Set<string>();
      Reflect.set(window, 'addresses', at);
      setInterval(() => at.add(location.pathname), 1);
    });
    const download = page.waitForEvent('download');
    await act(frameOf(page, 'program'), `location.href = '${ELSEWHERE}file'`);
    await download;
    await shows('home');
    for (const router of ['react-router', 'vue-router', 'tanstack-router'])
      await program.locator(`#${router} a`).click();
    await shows('about');
    await page.evaluate(() => history.go(-3));
    await shows('home');
    expect(
      await frameOf(page, 'program').evaluate(() => [...Reflect.get(window, 'addresses')]),
    ).toEqual(['/', '/about']);
    // To the other site for good, and back: each router starts at its address.
    await act(frameOf(page, 'program'), `location.href = '${ELSEWHERE}'`);
    await expect(program.locator('h1')).toHaveText('elsewhere');
    await page.evaluate(() => history.back());
    await shows('home');
  });
}

/** React Router, Vue Router and TanStack Router on one page of a Vite dev server, and a nested HTML. */
export async function proveRouters(page: Page, url: string, write: Write): Promise<void> {
  const program = page.frameLocator('[name=program]');
  const shows = (route: string) =>
    expect(program.locator('body'), route).toContainText(
      new RegExp(`react-router: ${route}.*vue-router: ${route}.*tanstack-router: ${route}`, 's'),
      { timeout: 60_000 },
    );
  const title = (text: string) =>
    expect
      .poll(() => frameOf(page, 'program').title(), { message: text, timeout: 30_000 })
      .toBe(text);
  await openFrame(page, url, 'program');
  await shows('home');
  await act(frameOf(page, 'program'), "location.href = '/about'");
  await shows('about');
  await act(frameOf(page, 'program'), 'location.reload()');
  await shows('about');
  await openFrame(page, `${url}about`, 'program');
  await shows('about');

  await openFrame(page, url, 'program');
  await shows('home');
  for (const router of ['react-router', 'vue-router', 'tanstack-router']) {
    await program.locator(`#${router} a`).click();
    await expect(program.locator(`#${router}`)).toContainText(`${router}: about`);
  }
  expect(await frameOf(page, 'program').evaluate(() => location.pathname)).toBe('/about');
  // The same document: hot updates, not reloads.
  await frameOf(page, 'program').evaluate(() => Reflect.set(window, 'kept', true));
  await write('/word.js', "export const word = 'second';\n");
  await title('second');
  await stopServiceWorker(page);
  await write('/word.js', "export const word = 'third';\n");
  await title('third');
  expect(await frameOf(page, 'program').evaluate(() => Reflect.get(window, 'kept'))).toBe(true);
  await proveRoutersAfterDownload(page, url, shows);

  const nested = pageAddressFiles('spa/')['/nested/index.html'] as string;
  await openFrame(page, `${url}nested/index.html`, 'program');
  await title('nested ready');
  await write('/nested/index.html', nested.replace('before', 'after'));
  await expect(program.locator('#nested')).toHaveText('after', { timeout: 30_000 });
}

/** A framework whose server renders the page and whose client compares the address with it. */
export async function proveFramework(
  page: Page,
  url: string,
  text: { readonly home: string; readonly clicked: string; readonly about: string },
): Promise<void> {
  const heading = page.frameLocator('[name=program]').locator('h1');
  const shows = (wanted: string) => expect(heading).toHaveText(wanted, { timeout: 60_000 });
  await openFrame(page, url, 'program');
  await shows(text.home);
  await heading.locator('a').click();
  await shows(text.clicked);
  await act(frameOf(page, 'program'), 'location.reload()');
  await shows(text.about);
  await openFrame(page, `${url}about`, 'program');
  await shows(text.about);
}

/** As on Node 24.16: a click asks the loader at `/about.data`. */
export const REACT_ROUTER = {
  home: 'home / live about',
  clicked: 'about /about /about.data live',
  about: 'about /about /about live',
};
const NEXT_ABOUT = 'path /about live about';
export const NEXT = { home: 'path / live about', clicked: NEXT_ABOUT, about: NEXT_ABOUT };

/** A server that compares `Origin` with its own address takes its page's form, and its `fetch`. */
export async function proveForms(
  page: Page,
  url: string,
  sends: readonly ('click' | 'submit')[],
): Promise<void> {
  const program = page.frameLocator('[name=program]');
  await openFrame(page, url, 'program');
  for (const send of sends) {
    if (send === 'click') {
      await program.locator('[name=word]').fill(send);
      await program.locator('button').click();
    } else {
      // The form as the server wrote it: a click before the page's scripts run.
      await act(
        frameOf(page, 'program'),
        `fetch('').then((answer) => answer.text()).then((html) => {
          const [form] = new DOMParser().parseFromString(html, 'text/html').forms;
          form.elements.word.value = 'submit';
          document.body.append(form);
          form.submit();
        })`,
      );
    }
    // The first: Next streams a page's content beside its shell and puts it in a moment later.
    await expect(program.locator('h1').first()).toHaveText(`said ${send}`, { timeout: 30_000 });
  }
}
