import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { browseFiles, nestedCreation, protectDirtyFile, rejectOverwrite } from './embed-files.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const preview = 'iframe[title="Live preview"]';
const editor = '.monaco-editor .view-lines';
const initial = 'Hello from rifty';

// A realm lock can outlive the project. Only the Workbench lease must go.
export function hasWorkbenchClaim(page) {
  return page.evaluate(async () =>
    (await navigator.locks.query()).held.some((lock) => lock.name === 'rifty:workbench:v1'),
  );
}

// Restarts reuse worker URLs. Record distinct lifetimes before navigation.
export function trackProjectWorkers(page) {
  const events = [];
  const start = Date.now();
  const record = (event) => events.push(`+${Date.now() - start}ms ${event}`);
  let next = 0;
  page.on('worker', (worker) => {
    const id = ++next;
    record(`worker ${id} opened ${worker.url()}`);
    worker.on('close', () => record(`worker ${id} closed`));
  });
  page.on('console', (message) => {
    if (message.text().includes('Workbench close failed')) record(message.text());
  });
  return async function expectWorkersClosed() {
    try {
      await expect
        .poll(() => page.workers().map((worker) => worker.url()), { timeout: 30_000 })
        .toEqual([]);
    } catch (error) {
      record(`Workbench claim held: ${await hasWorkbenchClaim(page).catch(String)}`);
      console.error(events.join('\n'));
      throw error;
    }
  };
}

async function livePreview(page, open, message) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (reply) =>
        reply.request().isNavigationRequest() &&
        /^\/preview\/\d+\/$/u.test(new URL(reply.url()).pathname),
      { timeout: 120_000 },
    ),
    open(),
  ]);
  assert.equal(response.status(), 200);
  assert.equal(response.fromServiceWorker(), true, 'SW-served guest document');
  assert.equal(new URL(response.url()).origin, new URL(page.url()).origin);
  const app = page.frameLocator(preview).locator('#app');
  await expect(app).toHaveText(message, { timeout: 60_000 });
  // ADR-0690: the iframe navigates to the SW route, then the guest sees its own root.
  const iframe = await page.locator(preview).elementHandle();
  assert.ok((await iframe.contentFrame()) === response.frame(), 'navigation belongs to preview');
  assert.equal(await iframe.evaluate((node) => node.src), response.url());
  assert.equal(await app.evaluate(() => location.href), new URL('/', page.url()).href);
  assert.ok(page.workers().length > 0, 'project workers started');
  assert.equal(await hasWorkbenchClaim(page), true);
  return { app, url: response.url() };
}

async function closeProject(page, url, expectWorkersClosed) {
  await button(page, 'Close project').click();
  await expect(button(page, 'Open project')).toBeVisible();
  await expect(page.locator(preview)).toHaveCount(0);
  await expectWorkersClosed();
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  const retired = await page.evaluate(async (path) => {
    const response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    return {
      status: response.status,
      marker: response.headers.get('x-rifty-preview-error'),
      text: await response.text(),
    };
  }, url);
  assert.equal(retired.status, 503);
  assert.ok(retired.marker, 'SW transport failure');
  // The window still exists after goodbye. Direct client-id routing can wait for its retired bridge.
  assert.match(
    retired.text,
    /^(?:No client to serve preview port \d+|preview-bridge not ready within \d+ms)$/u,
  );
}

async function reopenProject(page, message) {
  const packages = [];
  const collect = (request) => {
    if (new URL(request.url()).pathname.startsWith('/npm-registry/')) packages.push(request.url());
  };
  page.context().on('request', collect);
  try {
    const reopened = await livePreview(page, () => button(page, 'Open project').click(), message);
    const rows = page.locator('.xterm-rows');
    await expect(rows).toContainText(/ready in/iu);
    // A trusted reopen goes straight to Vite, with no install even from cache.
    await expect(rows).not.toContainText('npm:');
    await expect(page.locator('.xterm-viewport')).toHaveJSProperty('scrollTop', 0);
    assert.deepEqual(packages, []);
    return reopened;
  } finally {
    page.context().off('request', collect);
  }
}

export async function checkInstallScrollback(page, terminal) {
  const rows = terminal.locator('.xterm .xterm-rows');
  const started = /npm:\s*installing\s+all\s+from\s+package\.json/u;
  const completed = /npm:\s*installed\s+[1-9]\d*\s+package\(s\)/u;
  await expect(rows).toBeVisible();
  await expect(rows).toContainText(completed);
  await expect(rows).toContainText(/VITE\s+v.*ready in/iu);
  await expect(rows).not.toContainText(started);
  await rows.hover();
  await page.mouse.wheel(0, -10_000);
  await expect(rows).toContainText(started);
  await expect(rows.locator(':scope > div').first()).toHaveText('$ npm install');
  await expect(rows).toContainText(/npm: \+ \S+@/u);
  await expect(rows).not.toContainText(completed);
  await page.mouse.wheel(0, 10_000);
  await expect(rows).toContainText(completed);
}

async function checkTerminalFocus(page, terminal, sibling) {
  const input = terminal.locator('textarea');
  const second = sibling.locator('textarea');
  await terminal.locator('.xterm-rows').click();
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(second).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('x');
  await page.keyboard.press('Shift+Tab');
  await expect(second).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Tab');
  await expect(input).toBeFocused();
}

export async function checkTerminalViews(page, app) {
  const guest = await app.elementHandle();
  const terminal = page.getByRole('region', { name: 'Terminal', exact: true });
  await expect(terminal).toHaveClass('console');
  await expect(terminal).toHaveCSS('margin-top', '16px');
  await expect(terminal.locator('.xterm-viewport')).toHaveCSS(
    'background-color',
    'rgb(20, 24, 35)',
  );
  await checkInstallScrollback(page, terminal);
  const theme = await page.addStyleTag({
    content: `
      .workspace .console { text-align: center; text-transform: uppercase }
      .workspace [aria-label="Second terminal"] {
        --rifty-terminal-background: #fff;
        --rifty-terminal-foreground: #111;
      }`,
  });
  const rows = terminal.locator('.xterm-rows > div');
  const line = rows.filter({ hasText: 'npm: installed' }).first();
  await expect(line).toContainText('npm: installed', { useInnerText: true });
  const offset = await line.evaluate(
    (row) => row.firstElementChild.getBoundingClientRect().left - row.getBoundingClientRect().left,
  );
  assert.ok(Math.abs(offset) < 1, `First terminal cell offset ${offset}`);
  const mounted = await terminal.locator('.xterm-rows').elementHandle();
  const wrapper = await terminal.elementHandle();
  await wrapper.evaluate((node) => {
    node.style.visibility = 'hidden';
    node.style.pointerEvents = 'none';
  });
  assert.deepEqual(
    await mounted.evaluate((node) => {
      const css = getComputedStyle(node);
      return [css.visibility, css.pointerEvents];
    }),
    ['hidden', 'none'],
  );
  await wrapper.evaluate((node) => {
    node.style.visibility = '';
    node.style.pointerEvents = '';
  });
  await expect(terminal.locator('.xterm-rows')).toBeVisible();
  assert.ok(await mounted.evaluate((node) => node.isConnected));
  const count = await rows.count();
  await terminal.evaluate((element) => {
    element.style.height = '320px';
  });
  await expect.poll(() => rows.count()).toBeGreaterThan(count);
  const outsidePosition = await page.evaluate(() => {
    const outside = document.createElement('div');
    outside.className = 'xterm';
    document.body.append(outside);
    const position = getComputedStyle(outside).position;
    outside.remove();
    return position;
  });
  assert.equal(outsidePosition, 'static');

  await button(page, 'Split terminal').click();
  const sibling = page.getByRole('region', { name: 'Second terminal' });
  await expect(page.locator('.xterm')).toHaveCount(2);
  const siblingView = await sibling.locator('.xterm').elementHandle();
  await expect(sibling.locator('.xterm-rows')).toContainText(/ready in/iu);
  await checkTerminalFocus(page, terminal, sibling);
  await sibling.locator('.xterm-rows').dblclick();
  await expect(sibling.locator('.xterm-viewport')).toHaveCSS(
    'background-color',
    'rgb(255, 255, 255)',
  );
  for (const selector of ['.xterm-cursor', '.xterm-selection > div']) {
    await expect(sibling.locator(selector).first()).toHaveCSS(
      'background-color',
      'rgb(17, 17, 17)',
    );
  }
  await theme.evaluate((node) => node.remove());
  await button(page, 'Close terminal').click();
  await expect(page.locator('.xterm')).toHaveCount(1);
  assert.ok(await siblingView.evaluate((node) => node.isConnected));
  await checkInstallScrollback(page, sibling);
  await button(page, 'Close split').click();
  await expect(page.locator('.xterm')).toHaveCount(0);
  await button(page, 'Open terminal').click();
  await checkInstallScrollback(page, terminal);
  assert.ok(await guest.evaluate((node) => node.isConnected));
  await expect(app).toHaveText(initial);
}

async function save(page, source) {
  const save = button(page, 'Save');
  await expect(save).toBeDisabled();
  await page.locator(editor).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(source);
  await expect(save).toBeEnabled();
  const close = button(page, 'Close project');
  const restart = button(page, 'Restart project');
  await expect(restart).toBeDisabled();
  await restart.evaluate((element) => element.click());
  await expect(close).toBeDisabled();
  await close.evaluate((element) => element.click());
  await expect(page.locator(editor)).toContainText(source.trim());
  await protectDirtyFile(page);
  await page.locator(editor).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Tab');
  await expect(button(page, 'Discard changes')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(save).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(close).toBeEnabled();
  await expect(restart).toBeEnabled();
  await expect(save).toBeDisabled();
}

async function editAndObserveHmr(page, app, message, { waitForHmrBridge, assertHmrProof }) {
  await expect(page.locator(editor)).toContainText(initial);
  await waitForHmrBridge(app, 30_000);
  const expectedSentinel = await app.evaluate(() => {
    const proof = { sentinel: crypto.randomUUID(), beforeUnload: null, messages: [] };
    globalThis.embedHmrProof = proof;
    addEventListener('beforeunload', () => {
      proof.beforeUnload = true;
    });
    addEventListener('rifty:ws:message', (event) => proof.messages.push(event.detail));
    return proof.sentinel;
  });
  await save(page, `export const message = ${JSON.stringify(message)};\n`);
  await expect(app).toHaveText(message, { timeout: 60_000 });
  const proof = await app.evaluate(() => globalThis.embedHmrProof);
  assertHmrProof({ expectedSentinel, ...proof });
}

async function nameFile(page, action, name) {
  await button(page, action).click();
  const input = page.getByRole('textbox', { name: 'File name', exact: true });
  await input.fill(name);
  await input.press('Enter');
  await expect(button(page, name)).toBeVisible();
}

/** Fresh Chromium page on the packed app. */
export async function expectEmbedDevLoop(page, url, { registryResponses, ...hmr }) {
  const expectWorkersClosed = trackProjectWorkers(page);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (entry) => {
    if (entry.type() === 'error' && entry.text().includes('Workbench close failed'))
      errors.push(entry.text());
  });
  // Other fixture pages also install Vite against the same registry.
  const beforeInstall = registryResponses.length;
  const first = await livePreview(page, () => page.goto(url), initial);
  assert.ok(
    registryResponses
      .slice(beforeInstall)
      .some(
        ({ kind, packageName, status }) =>
          kind === 'tarball' && packageName === 'vite' && status === 200,
      ),
    'built host installed Vite from registry',
  );
  await checkTerminalViews(page, first.app);
  await expect(page.locator(editor)).toContainText(initial);
  await browseFiles(page);
  const message = `saved-${Date.now()}`;
  await button(page, 'message.ts').click();
  await editAndObserveHmr(page, first.app, message, hmr);

  await nestedCreation(page);
  await nameFile(page, 'New file', 'note.txt');
  await expect(button(page, 'note.txt')).toHaveAttribute('aria-current', 'true');
  await button(page, 'note.txt').click();
  await expect(page.locator(editor)).toHaveText('');
  const note = `note-${message}`;
  // A save between intent and confirmation must defeat the old remove CAS.
  await button(page, 'Delete').click();
  await save(page, note);
  await button(page, 'Confirm delete').click();
  const files = page.getByRole('region', { name: 'Project files' });
  await expect(files.getByRole('alert')).toContainText('/note.txt changed');
  await expect(page.locator(editor)).toHaveText(note);
  await rejectOverwrite(page, note);
  await nameFile(page, 'Rename', 'renamed.txt');
  await expect(button(page, 'note.txt')).toHaveCount(0);
  await expect(button(page, 'renamed.txt')).toHaveAttribute('aria-current', 'true');
  await expect(page.locator(editor)).toHaveText(note);
  await button(page, 'Close terminal').click();
  await expect(page.locator('.xterm')).toHaveCount(0);
  await expect(first.app).toHaveText(message);
  await closeProject(page, first.url, expectWorkersClosed);

  const beforeReopen = registryResponses.length;
  const reopened = await reopenProject(page, message);
  assert.equal(registryResponses.length, beforeReopen, 'trusted reopen reached the registry');
  await expect(page.locator(editor)).toContainText(message);
  await button(page, 'message.ts').click();
  await expect(page.locator(editor)).toContainText(message);
  await expect(button(page, 'note.txt')).toHaveCount(0);
  await button(page, 'renamed.txt').click();
  await expect(page.locator(editor)).toHaveText(note);
  await button(page, 'Delete').click();
  await button(page, 'Confirm delete').click();
  await expect(button(page, 'renamed.txt')).toHaveCount(0);
  await expect(page.locator(editor)).toHaveCount(0);
  await expect(button(page, 'Rename')).toHaveCount(0);
  await closeProject(page, reopened.url, expectWorkersClosed);
  assert.deepEqual(errors, []);
}
