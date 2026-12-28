/**
 * What a program in the preview gets of its cookies, as on localhost. Shared by the COI and no-COI
 * lanes; every expected value is of Node 24.16 and Chromium with the same `preview-cookies/server.mjs`.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { type Frame, type Page, expect } from '@playwright/test';
import { openFrame } from './page-address.ts';

export const COOKIE_SERVER = readFileSync(
  new URL('./preview-cookies/server.mjs', import.meta.url),
  'utf8',
);

const program = (page: Page): Frame => {
  const frame = page.frame({ name: 'program' });
  if (frame === null) throw new Error('no program');
  return frame;
};
const text = (target: Frame | Page, path: string, init: RequestInit = {}) =>
  target.evaluate(async ([path, init]) => (await fetch(path, init)).text(), [path, init] as const);
const shows = (page: Page, heading: string) =>
  expect(page.frameLocator('[name=program]').locator('h1')).toHaveText(heading, {
    timeout: 15_000,
  });
const submit = (page: Page, form: string) =>
  program(page).evaluate((form) => {
    setTimeout(() => document.querySelector<HTMLFormElement>(form)?.submit());
  }, form);
const set = (...lines: string[]) =>
  `set?${lines.map((line) => `line=${encodeURIComponent(line)}`).join('&')}`;

/** express-session with passport, by redirects through another port too; Koa's signed cookies. */
export async function proveLogins(page: Page, url: string): Promise<void> {
  await openFrame(page, `${url}oauth`, 'program');
  await shows(page, 'user oauth');
  await submit(page, '#logout');
  await shows(page, 'user nobody');
  await submit(page, '#login');
  await shows(page, 'user ann');
  await openFrame(page, url, 'program');
  await shows(page, 'user ann');
  await openFrame(page, `${url}koa/`, 'program');
  await shows(page, 'Koa nobody');
  await openFrame(page, `${url}koa/login`, 'program');
  await shows(page, 'Koa kim');
}

export async function proveNextLogin(page: Page, url: string): Promise<void> {
  await openFrame(page, url, 'program');
  await shows(page, 'user nobody');
  await submit(page, '#login');
  await shows(page, 'user ann');
}

/** Of a page logged in: the session is read from the cookie of the opening request, `HttpOnly`. */
export async function proveSocketIo(page: Page, url: string): Promise<void> {
  const frame = await openFrame(page, url, 'program');
  for (const transports of [['websocket'], ['polling'], ['polling', 'websocket']])
    expect(
      await frame.evaluate(
        (transports) =>
          new Promise((resolve) => {
            const socket = Reflect.get(window, 'io')({ transports, forceNew: true });
            socket.on('connect_error', (error: Error) => resolve(String(error)));
            socket.on('user', (user: string) => {
              socket.close();
              resolve(user);
            });
          }),
        transports,
      ),
      transports.join(),
    ).toBe('ann');
}

/**
 * Its page asks for a token kept in a cookie, its session is a second one. By the buttons of its own pages:
 * their forms and the redirects after them name `http://localhost:<port>`.
 */
export async function proveAuthJs(page: Page, url: string): Promise<void> {
  const shown = page.frameLocator('[name=program]');
  await openFrame(page, `${url}me`, 'program');
  await shows(page, 'Auth.js nobody');
  await openFrame(page, `${url}auth/signin?callbackUrl=/me`, 'program');
  expect(await shown.locator('form').getAttribute('action')).toMatch(/^http:\/\/localhost:5173\//);
  await shown.locator('input[name=user]').fill('eve');
  await shown.locator('button[type=submit]').click();
  await shows(page, 'Auth.js eve');
  expect(await program(page).evaluate(() => location.pathname)).toBe('/me');
  await openFrame(page, `${url}auth/signout`, 'program');
  await shown.locator('button[type=submit]').click();
  await shows(page, 'Auth.js nobody');
  expect(await program(page).evaluate(() => location.pathname)).toBe('/me');
}

/** Of a page logged in: the preview in a tab of its own is the same browser. */
export async function proveSecondTab(page: Page, url: string): Promise<void> {
  const heading = async () => (await openFrame(page, url, 'program')).locator('h1');
  await expect(await heading()).toHaveText('user ann');
  const tab = await page.context().newPage();
  try {
    await tab.goto(url);
    await expect(tab.locator('h1')).toHaveText('user ann');
    await text(tab, '/logout', { method: 'POST' });
    await expect(await heading()).toHaveText('user nobody');
    await text(await openFrame(page, url, 'program'), '/login', {
      method: 'POST',
      body: 'user=ann',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    await tab.reload();
    await expect(tab.locator('h1')).toHaveText('user ann');
  } finally {
    await tab.close();
  }
}

export const PLAIN_SERVER = readFileSync(
  new URL('./preview-cookies/plain.mjs', import.meta.url),
  'utf8',
);

/** Of a socket a page opens: the cookies its server was sent, or how it ended. */
const socket = (
  frame: Frame,
  query: string,
  { leave = false, server = '' }: { leave?: boolean; server?: string } = {},
) =>
  frame.evaluate(
    ([query, leave, server]) =>
      new Promise<string>((resolve) => {
        const socket = new WebSocket(`ws://${server || location.host}/socket?${query}`);
        socket.onmessage = ({ data }) => {
          resolve(data);
          socket.close();
        };
        socket.onclose = ({ code }) => resolve(`closed ${code}`);
        if (leave) socket.close();
      }),
    [query, leave, server] as const,
  );

/** Submits an empty form of the page to `action`. */
const send = (target: Frame | Page, method: string, action: string) =>
  target.evaluate(
    ([method, action]) => {
      const form = document.createElement('form');
      Object.assign(form, { method, action });
      document.body.append(form);
      setTimeout(() => form.submit());
    },
    [method, action] as const,
  );

const lines = (...of: string[]) => of.map((line) => `line=${encodeURIComponent(line)}`).join('&');

/**
 * What {@link PLAIN_SERVER} at two ports is sent, step by step. The same on `http://localhost` and in
 * the preview.
 */
export async function plainFacts(page: Page, url: string, otherUrl: string) {
  const frame = await openFrame(page, `${url}page`, 'program');
  const [port, otherPort] = [url, otherUrl].map((of) => of.match(/(\d+)\/$/)?.[1]);
  const facts: Record<string, string> = {};
  const get = (path: string, init?: RequestInit) => text(frame, path, init);
  const fact = async (name: string, value: Promise<string>) => {
    facts[name] = await value;
  };
  /** Its server hears that a socket has ended, however it did. */
  const ended = (after: string) =>
    expect
      .poll(async () => JSON.parse(await get('/seen')).live, { message: `live after ${after}` })
      .toBe(0);
  const clear = async () => {
    const names = (await get('/echo')).split('; ').map((pair) => pair.split('=')[0]);
    await get(`/set?${lines(...names.map((name) => `${name}=; Max-Age=0`))}`);
  };

  // A login: the next request has the cookies already.
  await fact('302', get(`/login?status=302&to=/echo&${lines('a=1; HttpOnly', 'b=2; Path=/')}`));
  await send(
    frame,
    'post',
    `/login?status=303&to=/page%3Fafter&${lines('c=3; HttpOnly; SameSite=Lax')}`,
  );
  await frame.waitForURL(/after/);
  await fact('303 of a form', frame.locator('h1').innerText());
  await clear();

  await get(`/set?${lines('a=1')}`);
  for (const credentials of ['omit', 'same-origin', 'include'] as const) {
    await fact(`${credentials}, sent`, get('/echo', { credentials }));
    await get(`/set?${lines(`own-${credentials}=1`)}`, { credentials });
    await fact(`${credentials}, kept`, get('/echo'));
    await fact(`${credentials} to another port, sent`, get(`${otherUrl}echo`, { credentials }));
    await get(`${otherUrl}set?${lines(`other-${credentials}=1`)}`, { credentials });
    await fact(`${credentials} to another port, kept`, get('/echo'));
  }
  // Another port leads it back: `same-origin` ends there, for its own port too.
  for (const credentials of ['same-origin', 'include'] as const) {
    const back = `/login?status=302&to=${encodeURIComponent(`http://localhost:${port}/set?${lines(`back-${credentials}=1`)}`)}`;
    const there = `/login?status=302&to=${encodeURIComponent(`http://localhost:${otherPort}${back}`)}`;
    await fact(`${credentials} there and back, sent`, get(there, { credentials }));
    await fact(`${credentials} there and back, kept`, get('/echo'));
  }
  await clear();

  // Both are asked before either is answered; the one answered last is kept.
  await fact(
    'two at once',
    Promise.all([
      get(`/slow?wait=600&${lines('a=slow', 'b=slow')}`),
      get(`/fast?wait=200&${lines('a=fast', 'c=fast')}`),
    ]).then((both) => both.join()),
  );
  await fact('after both', get('/echo'));
  await clear();

  await get(`/set?${lines('a=1; HttpOnly', 'deep=1; Path=/socket')}`);
  await fact(
    'socket',
    socket(frame, `status=101&${lines('b=2; Path=/', 'c=3; HttpOnly; Path=/')}`),
  );
  await ended('socket');
  await fact('after the socket', get('/echo'));
  await fact('refused by 403', socket(frame, `status=403&${lines('d=403; Path=/')}`));
  await ended('refused by 403');
  await fact('refused by 401', socket(frame, `status=401&${lines('e=401; Path=/')}`));
  await ended('refused by 401');
  await fact('a wrong accept', socket(frame, `status=101&wrong&${lines('f=wrong; Path=/')}`));
  await ended('a wrong accept');
  await fact('after those refused', get('/echo'));
  await fact('left at once', socket(frame, 'status=101', { leave: true }));
  await ended('left at once');
  // Another host, with cookies of its own. Not 127.0.0.1: the host page of a suite can be at it, and
  // a page's own site is the program's `localhost`.
  await fact(
    'of [::1]',
    socket(frame, `status=101&${lines('g=ipv6')}`, { server: `[::1]:${port}` }),
  );
  await ended('of [::1]');
  await fact('after [::1]', get('/echo'));
  // The page asks as soon as it hears the port.
  for (const time of [1, 2, 3]) {
    const server = `localhost:${await get('/start')}`;
    await fact(`of a port just opened, ${time}`, socket(frame, 'status=101', { server }));
  }
  await clear();
  return facts;
}

/** Another site leads a tab to the program, by a GET and by a POST; its own page hides who it is. */
export async function crossSiteFacts(page: Page, url: string) {
  const facts: Record<string, string> = {};
  const outside = 'http://outside.test/';
  const tab = await page.context().newPage();
  try {
    const own = await openFrame(page, `${url}page`, 'program');
    await text(
      own,
      `/set?${lines('strict=1; SameSite=Strict', 'lax=1; SameSite=Lax', 'none=1; SameSite=None; Secure', 'new=1')}`,
    );
    await tab.route(`${outside}**`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html>outside' }),
    );
    for (const method of ['get', 'post']) {
      await tab.goto(outside);
      await send(tab, method, new URL(`${url}page`, page.url()).href);
      await expect(tab.locator('h1')).toBeVisible();
      facts[method] = await tab.locator('h1').innerText();
    }
    facts['its own'] = await text(tab, '/echo');
    // Helmet's default.
    const hidden = await openFrame(page, `${url}page?policy=no-referrer`, 'program');
    await send(hidden, 'post', '/page?after');
    await hidden.waitForURL(/after/);
    facts['its own, no referrer'] = await hidden.locator('h1').innerText();
  } finally {
    await tab.close();
  }
  return facts;
}

/** Runs `facts` against Node, in a browser context of its own. */
export async function onNode<T>(
  page: Page,
  facts: (page: Page, url: string, otherUrl: string) => Promise<T>,
): Promise<T> {
  const ports = await freePorts(2);
  const path = fileURLToPath(new URL('./preview-cookies/plain.mjs', import.meta.url));
  const server = spawn(process.execPath, [path, ...ports.map(String)]);
  const context = await page.context().browser()?.newContext();
  if (!context) throw new Error('no browser');
  try {
    let log = '';
    await new Promise<void>((resolve, reject) => {
      server.stdout.on('data', (chunk) => {
        log += chunk;
        if (log.split('listening').length > ports.length) resolve();
      });
      server.once('exit', () => reject(new Error(log)));
    });
    const host = await context.newPage();
    const [url, otherUrl] = ports.map((port) => `http://localhost:${port}/`) as [string, string];
    // Its frames are of one site with it, as those of the preview's host are.
    await host.goto(url);
    return await facts(host, url, otherUrl);
  } finally {
    await context.close();
    server.kill();
  }
}

async function freePorts(count: number): Promise<number[]> {
  const servers = Array.from({ length: count }, () => createServer());
  const ports = await Promise.all(
    servers.map(
      (server) =>
        new Promise<number>((resolve) =>
          server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
        ),
    ),
  );
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

/** The browser's own cookies are the host's: its program is sent none of them. */
export const giveHostCookies = (page: Page) =>
  page.context().addCookies([
    { name: 'host', value: 'secret', url: page.url() },
    { name: 'host-http', value: 'secret', url: page.url(), httpOnly: true },
  ]);

/** The preview is as Node, and no request of all these had a cookie of the host's page. */
export async function provePlain(page: Page, url: string, otherUrl: string): Promise<void> {
  await giveHostCookies(page);
  expect(await plainFacts(page, url, otherUrl)).toEqual(await onNode(page, plainFacts));
  expect(await crossSiteFacts(page, url)).toEqual(await onNode(page, crossSiteFacts));
  for (const credentials of ['same-origin', 'include'] as const)
    await text(page, `${url}echo`, { credentials });
  const { seen } = JSON.parse(await text(page, `${url}seen`));
  expect(seen.length).toBeGreaterThan(30);
  expect(seen.join()).not.toContain('host');
}

/**
 * Cookies of {@link PLAIN_SERVER} at `url`, a socket's too, before and after it sets `cookie`. Two projects of an origin
 * each start with none: our decision, on localhost all programs of a machine share them.
 */
export async function visitPlain(page: Page, url: string, cookie: string): Promise<string[]> {
  const frame = await openFrame(page, url, 'program');
  const before = [await text(frame, '/echo'), await socket(frame, 'status=101')];
  await text(frame, `/${set(cookie)}`);
  return [...before, await text(frame, '/echo')];
}

/** Which request takes cookies, and keeps those of its answer. `otherUrl`: another port of the project. */
export async function proveRequests(page: Page, url: string, otherUrl?: string): Promise<void> {
  const frame = await openFrame(page, `${url}deep/page`, 'program');
  // Each run starts with what logins left: only these names are looked at.
  const named = (header: string) =>
    header
      .split('; ')
      .filter((pair) => /^[a-h]=/.test(pair))
      .join('; ');
  const echo = async (path = '/echo', init?: RequestInit, from: Frame | Page = frame) =>
    named(await text(from, path, init));
  const tomorrow = new Date(Date.now() + 86_400_000).toUTCString();

  expect(
    await text(frame, `/${set('a=1; HttpOnly', `b=2; Expires=${tomorrow}`, 'c=3; Path=/deep')}`),
  ).toBe('set');
  expect(await echo()).toBe('a=1; b=2');
  expect(await echo('/deep/echo')).toBe('c=3; a=1; b=2');
  // A script never reads the header.
  expect(
    await frame.evaluate(
      async (path) => {
        const { headers } = await fetch(path);
        return [
          headers.get('set-cookie'),
          headers.getSetCookie(),
          [...headers.keys()].includes('set-cookie'),
        ];
      },
      `/${set('b=2')}`,
    ),
  ).toEqual([null, [], false]);

  expect(await echo('/echo', { credentials: 'omit' })).toBe('');
  await text(frame, `/${set('d=4')}`, { credentials: 'omit' });
  expect(await echo('/echo', { credentials: 'same-origin' })).toBe('a=1; b=2');
  expect(await echo('/echo', { credentials: 'include' })).toBe('a=1; b=2');
  await frame.evaluate(async () => {
    const image = new Image();
    await new Promise((resolve) => {
      image.onload = image.onerror = resolve;
      image.src = '/seen/image';
    });
    const events = new EventSource('/seen/events');
    await new Promise((resolve) => {
      events.onmessage = events.onerror = resolve;
    });
    events.close();
    navigator.sendBeacon('/seen/beacon');
    const request = new XMLHttpRequest();
    request.open('GET', '/seen/xhr');
    await new Promise((resolve) => {
      request.onloadend = resolve;
      request.send();
    });
  });
  const seen: Record<string, string> = JSON.parse(await text(frame, '/seen'));
  for (const by of ['image', 'events', 'xhr'])
    expect(named(seen[by] as string), by).toBe('a=1; b=2');

  // A client inside the project keeps none and sends none.
  expect(JSON.parse(await text(frame, '/inside'))).toEqual({
    answered: ['inside=1', 'b=2'],
    byHttp: ['inside=1', 'b=2'],
    then: '-',
  });
  expect(await echo()).toBe('a=1; b=2');

  // The host's page is another site's origin: by `include` only.
  expect(await text(page, `${url}echo`)).toBe('-');
  expect(await echo(`${url}echo`, { credentials: 'include' }, page)).toBe('a=1; b=2');

  if (otherUrl === undefined) return;
  // One store for all ports, and another port is another origin.
  expect(await text(frame, `${otherUrl}echo`)).toBe('-');
  expect(await echo(`${otherUrl}echo`, { credentials: 'include' })).toBe('a=1; b=2');
  const other = await openFrame(page, `${otherUrl}deep/page`, 'other');
  await text(other, `/${set('e=5')}`);
  expect(await echo()).toBe('a=1; b=2; e=5');
}
