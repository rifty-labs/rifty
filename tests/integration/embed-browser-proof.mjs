import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

import {
  checkInstallScrollback,
  checkTerminalViews,
  expectEmbedDevLoop,
  hasWorkbenchClaim,
  trackProjectWorkers,
} from './embed-dev-loop.mjs';
import { proveEditorFaults } from './embed-editor-faults.mjs';
import { repairSavedManifest } from './embed-manifest-repair.mjs';

const frame = 'iframe[title="Live preview"]';
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function unsupported(browser, url, isolated) {
  const page = await browser.newPage();
  const openings = [];
  page.context().on('request', (request) => {
    if (/\/(sw|owner-worker)\.js$/u.test(request.url())) openings.push(request.url());
  });
  if (isolated) {
    await page.context().route('**/support-worker.js?*', (route) => route.abort());
  } else {
    await page.route(url, async (route) => {
      const response = await route.fetch();
      const { 'cross-origin-embedder-policy': _policy, ...headers } = response.headers();
      await route.fulfill({ response, headers });
    });
  }
  await page.goto(url);
  assert.equal(await page.evaluate(() => crossOriginIsolated), isolated);
  await expect(page.getByText('This browser or deployment cannot run the project.')).toBeVisible({
    timeout: 30_000,
  });
  assert.deepEqual(openings, []);
  await expect(page.locator('button,iframe')).toHaveCount(0);
  await page.close();
}

async function failedInstall(browser, url) {
  const page = await browser.newPage();
  const expectWorkersClosed = trackProjectWorkers(page);
  const context = page.context();
  const release = Promise.withResolvers();
  let requested = false;
  await context.route('**/npm-registry/vite', async (route) => {
    requested = true;
    await release.promise;
    await route.fulfill({ status: 404, json: { error: 'Not found' } });
  });
  await page.goto(url);
  await expect.poll(() => requested, { timeout: 60_000 }).toBe(true);
  assert.equal(await hasWorkbenchClaim(page), true);
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.locator('.xterm-rows')).toContainText('npm: installing all from package.json', {
    timeout: 30_000,
  });
  await button(page, 'Close terminal').click();
  await expect(page.locator('.xterm')).toHaveCount(0);
  release.resolve();
  const alert = page.locator('main > [role=alert]');
  await expect(alert).toContainText(/exited/i, { timeout: 60_000 });
  await expect(alert.locator('pre')).toContainText(/vite.*404/iu);
  await expect(alert.locator('p')).not.toContainText('npm:');
  await expect(page.locator('.xterm')).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  await expectWorkersClosed();
  await page.close();
}

async function cancelReload(page) {
  const [type] = await Promise.all([
    page.waitForEvent('dialog').then(async (dialog) => {
      await dialog.dismiss();
      return dialog.type();
    }),
    page.evaluate(() => location.reload()),
  ]);
  assert.equal(type, 'beforeunload');
}

async function interruptFromSibling(browser, url) {
  const page = await browser.newPage();
  let loading;
  await page.context().route(
    '**/assets/terminal-view-*.js',
    (route) => {
      loading = route;
    },
    { times: 1 },
  );
  await page.goto(url);
  await expect(page.frameLocator(frame).locator('#app')).toHaveText('Hello from rifty', {
    timeout: 120_000,
  });
  await button(page, 'Split terminal').click();
  await button(page, 'Close terminal').click();
  const sibling = page.getByRole('region', { name: 'Second terminal' });
  await expect(page.locator('.xterm')).toHaveCount(0);
  assert.ok(loading, 'lazy terminal module still in flight');
  await loading.continue();
  await checkInstallScrollback(page, sibling);
  const lines = page.locator('.monaco-editor .view-lines');
  await lines.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await lines.hover();
  const top = await page.evaluate(() => scrollY);
  assert.ok(top > 0);
  await page.mouse.wheel(0, -100);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(top);
  await lines.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('interrupted');
  await expect(button(page, 'Close project')).toBeDisabled();
  assert.equal(await hasWorkbenchClaim(page), true);
  await sibling.locator('.xterm-rows').click();
  await page.keyboard.press('Control+c');
  await expect(page.locator('main > [role=alert]')).toContainText('Preview process exited', {
    timeout: 30_000,
  });
  await expect(page.locator('.xterm,iframe')).toHaveCount(0);
  await expect(page.getByLabel('Unsaved changes to /src/message.ts')).toHaveValue('interrupted');
  await expect(button(page, 'Close project')).toBeEnabled();
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  await expect.poll(() => page.workers().length, { timeout: 30_000 }).toBe(0);

  await button(page, 'Close project').click();
  await button(page, 'Open project').click();
  await expect(page.frameLocator(frame).locator('#app')).toHaveText('Hello from rifty', {
    timeout: 120_000,
  });
  await page.locator('.monaco-editor .view-lines').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('second draft');
  await page.locator('.xterm-rows').click();
  await page.keyboard.press('Control+c');
  const drafts = page.getByLabel('Unsaved changes to /src/message.ts');
  await expect(drafts).toHaveCount(2, { timeout: 30_000 });
  await expect(drafts.first()).toHaveValue('interrupted');
  await expect(drafts.last()).toHaveValue('second draft');
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  await cancelReload(page);
  await expect(drafts.first()).toHaveValue('interrupted');
  await expect(drafts.last()).toHaveValue('second draft');
  await button(page, 'Dismiss draft').first().click();
  await expect(drafts).toHaveValue('second draft');
  await cancelReload(page);
  await expect(drafts).toHaveValue('second draft');
  await button(page, 'Dismiss draft').click();
  await expect(drafts).toHaveCount(0);
  const dialogs = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.accept();
  });
  await page.reload({ waitUntil: 'commit' });
  assert.deepEqual(dialogs, []);
  await page.close();
}

async function checkSelectedText(page, view) {
  await view.getByText('readable', { exact: true }).dblclick();
  const selected = view.locator('.xterm-decoration-top');
  await expect(selected).toHaveText('readable');
  // The selection overlay can completely cover correctly colored glyphs.
  const png = await selected.screenshot();
  const contrast = await page.evaluate(
    async (bytes) => {
      const image = await createImageBitmap(
        new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
      );
      const { width, height } = image;
      const context = new OffscreenCanvas(width, height).getContext('2d');
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(1, 1, width - 2, height - 2).data;
      const red = pixels.filter((_, i) => i % 4 === 0);
      return Math.max(...red) - Math.min(...red);
    },
    [...png],
  );
  assert.ok(contrast > 128, `Selected text contrast: ${contrast}`);
}

async function checkComposition(page, primary, split) {
  const cdp = await page.context().newCDPSession(page);
  const text = 'にほん';
  let input = '61091b62';
  for (const [view, foreground, background] of [
    [primary, 'rgb(255, 255, 255)', 'rgb(0, 0, 0)'],
    [split, 'rgb(17, 17, 17)', 'rgb(255, 255, 255)'],
  ]) {
    await view.locator('.xterm-rows').click();
    await cdp.send('Input.imeSetComposition', {
      text,
      selectionStart: 0,
      selectionEnd: text.length,
    });
    const composing = view.locator('.composition-view.active');
    await expect(composing).toBeVisible();
    await expect(composing).toHaveText(text);
    await expect(composing).toHaveCSS('color', foreground);
    await expect(composing).toHaveCSS('background-color', background);
    await cdp.send('Input.insertText', { text });
    input += Buffer.from(text).toString('hex');
    await expect(primary.locator('.xterm-rows')).toContainText(`stdin=${input}.`);
  }
  await cdp.detach();
}

async function checkSplitLayout(page, primary, split) {
  const panels = page.locator('#panels');
  const sibling = panels.getByText('Host panel');
  const mounted = await primary.locator('.xterm').elementHandle();
  const peer = await split.locator('.xterm').elementHandle();
  const rows = primary.locator('.xterm-rows > div');
  const lineHeight = await rows.first().evaluate((row) => row.getBoundingClientRect().height);
  const cellWidth = await primary.locator('.xterm-rows').evaluate((line) => {
    const css = getComputedStyle(line);
    const context = new OffscreenCanvas(1, 1).getContext('2d');
    context.font = `${css.fontSize} ${css.fontFamily}`;
    return context.measureText('W').width;
  });
  const lastSize = split
    .locator('.xterm-rows > div')
    .filter({ hasText: /^rows=/u })
    .last();
  for (const [display, height] of [
    ['grid', 600],
    ['flex', 500],
  ]) {
    await panels.evaluate((node, display) => {
      node.style.display = display;
      node.style.flexDirection = 'column';
    }, display);
    for (const [step, pixels] of [height, 1200, height].entries()) {
      await panels.evaluate((node, pixels) => {
        node.style.height = `${pixels}px`;
      }, pixels);
      await expect(sibling).toHaveCSS('height', `${pixels / 2}px`);
      await expect(primary).toHaveCSS('height', `${pixels / 2}px`);
      const expected = Math.floor(pixels / 2 / lineHeight);
      await expect(rows).toHaveCount(expected);
      if (step > 0) await expect(lastSize).toContainText(`rows=${expected}.`);
    }
  }

  async function expectColumns(width) {
    await expect(primary).toHaveCSS('width', `${width}px`);
    const screen = primary.locator('.xterm-screen');
    await expect
      .poll(() => screen.evaluate((node) => node.offsetWidth))
      .toBeGreaterThan(width * 0.75);
    await expect.poll(() => screen.evaluate((node) => node.offsetWidth)).toBeLessThanOrEqual(width);
    const columns = Math.round((await screen.evaluate((node) => node.offsetWidth)) / cellWidth);
    await expect(lastSize).toHaveText(`rows=${await rows.count()}. cols=${columns}.`);
  }
  for (const display of ['grid', 'flex']) {
    await panels.evaluate((node, display) => {
      node.style.cssText = `display:${display}; grid-template-columns:1fr 1fr; height:340px`;
    }, display);
    for (const width of [800, 1200, 800]) {
      await panels.evaluate((node, width) => {
        node.style.width = `${width}px`;
      }, width);
      await expect(sibling).toHaveCSS('width', `${width / 2}px`);
      await expectColumns(width / 2);
    }
  }
  await panels.evaluate((node) => {
    node.lastElementChild.style.flex = 'initial';
  });
  const intrinsic = await primary.evaluate((node) => node.offsetWidth);
  assert.ok(intrinsic >= 100, `Auto width ${intrinsic}px`);
  await expectColumns(intrinsic);
  await panels.evaluate((node) => {
    node.style.display = 'none';
  });
  await expect(primary).toBeHidden();
  await panels.evaluate((node) => {
    node.lastElementChild.style.width = '96px';
    node.lastElementChild.style.height = '170px';
    node.style.cssText = '';
  });
  await expect(rows).toHaveCount(Math.floor(170 / lineHeight));
  await expectColumns(96);
  await panels.evaluate((node) => {
    node.lastElementChild.style.height = '';
  });
  await expect(primary).toBeVisible();
  await expect(rows).toHaveCount(1);
  assert.ok(await mounted.evaluate((node) => node.isConnected));
  assert.ok(await peer.evaluate((node) => node.isConnected));
}

async function terminalIo(browser, url) {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.terminalErrors = [];
    window.addEventListener('error', (event) => window.terminalErrors.push(event.message));
  });
  await page.goto(new URL('terminal-io.html', url).href);
  await expect(page.frameLocator('iframe').locator('h1')).toHaveText('Live', { timeout: 120_000 });
  const primary = page.getByRole('region', { name: 'Terminal' });
  const split = page.getByRole('region', { name: 'Split' });
  await expect(split).toHaveCSS('height', '256px');
  await checkSelectedText(page, primary);
  await checkSelectedText(page, split);
  for (const [word, decoration] of [
    ['under', 'underline'],
    ['over', 'overline'],
    ['strike', 'line-through'],
  ]) {
    await expect(primary.getByText(word, { exact: true })).toHaveCSS(
      'text-decoration-line',
      decoration,
    );
  }
  await primary.locator('.xterm-rows').click();
  await page.keyboard.press('a');
  await page.keyboard.press('Tab');
  await expect(split.locator('.xterm-rows')).toContainText('stdin=6109.');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(split.locator('textarea')).toBeFocused();
  await page.keyboard.press('b');
  await expect(primary.locator('.xterm-rows')).toContainText('stdin=61091b62.');
  const rows = split.locator('.xterm-rows > div');
  const before = await rows.count();
  await split.evaluate((node) => {
    node.style.height = '420px';
  });
  await expect.poll(() => rows.count()).toBeGreaterThan(before);
  await expect(primary.locator('.xterm-rows')).toContainText(`rows=${await rows.count()}.`);
  await checkComposition(page, primary, split);
  await checkSplitLayout(page, primary, split);
  assert.deepEqual(await page.evaluate(() => window.terminalErrors), []);
  await page.evaluate(() => window.closeProject());
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  await page.close();
}

async function invalidGate(browser, url) {
  const page = await browser.newPage();
  await page.goto(new URL('invalid-gate.html', url).href);
  await expect(page.getByRole('alert')).toContainText('probeBaseUrl');
  await expect(page.locator('#root')).not.toContainText(/Supported|Fallback/);
  await page.close();
}

async function previewStyles(browser, url) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(new URL('preview-style.html', url).href);
  const heading = page.frameLocator(frame).locator('h1');
  await expect(heading).toHaveText('Live', { timeout: 120_000 });
  const guest = await heading.elementHandle();
  async function compare(style, themed = true) {
    const [plain, preview] = await page.evaluate(
      ({ style, themed }) => {
        window.paint(style, themed);
        return [...document.querySelectorAll('iframe')].map((node) => {
          const css = getComputedStyle(node);
          return [
            css.borderTop,
            css.borderRight,
            css.borderBottom,
            css.borderLeft,
            css.backgroundColor,
            css.padding,
          ];
        });
      },
      { style, themed },
    );
    assert.deepEqual(preview, plain, JSON.stringify({ style, themed }));
  }
  await compare(undefined, false);
  await compare({ border: 'none' }, false);
  await compare(undefined);
  await compare({ borderWidth: 4, borderColor: 'red' });
  await compare({ borderWidth: 4 });
  await expect(page.locator(frame)).toHaveCSS('border-width', '4px');
  await compare(undefined);
  for (const style of [
    { all: 'unset' },
    { all: 'unset', borderTop: '4px dotted red' },
    { all: 'unset', backgroundColor: 'yellow' },
    { borderWidth: 4, borderTop: 'var(--accent)' },
    { borderWidth: 4, borderTop: 'inherit' },
    { border: 'none', background: 'none' },
    { border: 0, background: 'transparent' },
    { border: 'var(--accent)', backgroundColor: 'yellow' },
    { border: 'none', borderTop: '1px solid red' },
    { border: '1px solid red', borderBottom: 'none' },
    { borderTop: 'none', background: 'white' },
    { borderTopWidth: 9, backgroundColor: 'yellow' },
    { border: '', background: undefined },
  ]) {
    await compare({ padding: 3, ...style });
    await compare(undefined);
  }
  assert.equal(await guest.evaluate((element) => element.isConnected), true);
  await page.evaluate(() => window.closeProject());
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  assert.deepEqual(errors, []);
  await page.close();
}

/** Each archive the page asks for, answered or not; the returned check: all of them by the proxy. */
function trackArchives(context, url) {
  const asked = [];
  context.on('request', (request) => {
    if (request.url().endsWith('.tgz')) asked.push(request.url());
  });
  return () => {
    const proxy = new URL('/npm-registry/', url).href;
    assert.ok(
      asked.some((href) => href.startsWith(`${proxy}-/tarballs/vite-`)),
      asked.join('\n'),
    );
    assert.ok(
      asked.every((href) => href.startsWith(proxy)),
      asked.join('\n'),
    );
  };
}

async function strictMode(browser, url) {
  const context = await browser.newContext();
  const assertArchivesByProxy = trackArchives(context, url);
  const page = await context.newPage();
  const expectWorkersClosed = trackProjectWorkers(page);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (/Workbench close failed|Warning:/.test(message.text())) errors.push(message.text());
  });
  // Keep registration pending across unmount + immediate remount. Real SW,
  // real owner, only the delivery of the first script is delayed.
  let registration;
  await context.route(
    '**/sw.js',
    (route) => {
      registration = route;
    },
    { times: 1 },
  );
  await page.goto(url);
  await expect.poll(() => Boolean(registration), { timeout: 30_000 }).toBe(true);
  await expect(button(page, 'Wide preview')).toBeVisible();
  await expect(button(page, 'Close terminal')).toBeVisible();
  const files = page.getByRole('region', { name: 'Project files' });
  await expect(files).toHaveCount(0);
  await expect(page.locator('.monaco-editor')).toHaveCount(0);
  await expect(page.locator('.xterm')).toHaveCount(0);
  await button(page, 'Close project').click();
  await button(page, 'Open project').click();
  await expect(page.locator('iframe')).toHaveCount(0);
  const bodyClass = await page.locator('body').evaluate((node) => node.className);
  await registration.continue();

  const app = page.frameLocator(frame).locator('#app');
  await expect(app).toHaveText('Hello from rifty', { timeout: 120_000 });
  await expect(page.locator(frame)).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.locator(frame)).toHaveCSS('border-top-width', '2px');
  await checkTerminalViews(page, app);
  const guest = await app.elementHandle();
  const theme = await page.addStyleTag({
    content: 'main { --rifty-preview-background: green } .preview { border-top-width: 6px }',
  });
  await expect(page.locator(frame)).toHaveCSS('background-color', 'rgb(0, 128, 0)');
  await button(page, 'Wide preview').click();
  await expect(page.locator(frame)).toHaveCSS('background-color', 'rgb(238, 238, 255)');
  await expect(page.locator(frame)).toHaveCSS('border-top-width', '8px');
  await expect(page.locator(frame)).toHaveCSS('border-right-width', '4px');
  await button(page, 'Wide preview').click();
  await expect(page.locator(frame)).toHaveCSS('background-color', 'rgb(0, 128, 0)');
  await expect(page.locator(frame)).toHaveCSS('border-top-width', '2px');
  await theme.evaluate((node) => node.remove());
  await expect(page.locator(frame)).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  assert.equal(await guest.evaluate((element) => element.isConnected), true);

  const other = await context.newPage();
  await other.goto(url);
  await expect(other.getByRole('alert')).toContainText('WorkbenchOriginOccupiedError', {
    timeout: 30_000,
  });
  await expect(other.locator('iframe')).toHaveCount(0);
  await expect(app).toHaveText('Hello from rifty');
  await other.close();

  const layout = await button(page, 'Wide preview').elementHandle();
  const terminal = await page.locator('.xterm').elementHandle();
  const editor = await page.locator('.monaco-editor').elementHandle();
  await button(files, 'Delete').click();
  await expect(button(files, 'Confirm delete')).toBeVisible();
  const oldFiles = await files.elementHandle();
  await button(page, 'Restart project').click();
  await expect.poll(() => oldFiles.evaluate((node) => node.isConnected)).toBe(false);
  await expect.poll(() => terminal.evaluate((node) => node.isConnected)).toBe(false);
  await expect.poll(() => editor.evaluate((node) => node.isConnected)).toBe(false);
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('Hello from rifty', {
    timeout: 120_000,
  });
  await expect(app).toHaveText('Hello from rifty', { timeout: 120_000 });
  await expect(page.locator('.xterm-rows')).toContainText(/ready in/iu);
  await expect(page.locator('.xterm-rows')).not.toContainText('npm:');
  await expect(button(files, 'message.ts')).toHaveAttribute('aria-current', 'true');
  await expect(button(files, 'Confirm delete')).toHaveCount(0);
  assert.ok(await layout.evaluate((node) => node.isConnected));

  await button(page, 'Close project').click();
  await button(page, 'Open project').click();
  await expect(app).toHaveText('Hello from rifty', { timeout: 120_000 });
  assert.equal(await hasWorkbenchClaim(page), true);
  await button(page, 'Close project').click();
  await expectWorkersClosed();
  await expect(page.locator('body')).toHaveJSProperty('className', bodyClass);
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  assert.deepEqual(errors, []);
  assertArchivesByProxy();
  await context.close();
}

export async function proveEmbed(url, dev, proof) {
  const browser = await chromium.launch();
  try {
    if (dev) {
      await strictMode(browser, url);
      await terminalIo(browser, url);
      await previewStyles(browser, url);
      return await invalidGate(browser, url);
    }
    await unsupported(browser, url, false);
    await unsupported(browser, url, true);
    await failedInstall(browser, url);
    await repairSavedManifest(browser, url);
    await proveEditorFaults(browser, url);
    await interruptFromSibling(browser, url);
    const page = await browser.newPage();
    const assertArchivesByProxy = trackArchives(page.context(), url);
    await expectEmbedDevLoop(page, url, proof);
    assertArchivesByProxy();
  } finally {
    await browser.close();
  }
}
