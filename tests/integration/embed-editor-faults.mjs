import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { hasWorkbenchClaim } from './embed-dev-loop.mjs';

async function closeDuringInstall(browser, url) {
  const page = await browser.newPage();
  let blocked;
  await page.context().route(
    '**/npm-registry/vite',
    (route) => {
      blocked = route;
    },
    { times: 1 },
  );
  await page.goto(new URL('editor.html?manifest', url).href);
  await expect.poll(() => Boolean(blocked), { timeout: 60_000 }).toBe(true);
  await page.getByText('Toggle editor').click();
  const lines = page.locator('.code .view-lines');
  await expect(lines).toContainText('vite');
  await lines.click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.insertText('"name":"saved",');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Saving…');
  await lines.click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.insertText('draft');
  await page.getByText('Toggle project').click();
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  await expect.poll(() => page.workers().length, { timeout: 30_000 }).toBe(0);
  await expect(page.getByLabel('Unsaved changes to /package.json')).toHaveValue(
    /^draft\{"name":"saved",/u,
  );
  assert.ok(
    await page.evaluate(() =>
      window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
    ),
  );
  await page.getByText('Toggle project').click();
  await expect(lines).toContainText('{"name":"saved",', { timeout: 60_000 });
  await expect(page.frameLocator('iframe').locator('h1')).toHaveText('Ready', { timeout: 120_000 });
  await page.close();
}

async function expectHostStyles(page) {
  await expect(page.locator('body')).toHaveClass('host reduce-motion underline-links');
  await expect(page.locator('#outside')).toHaveCSS('text-decoration-line', 'underline');
  await expect(page.locator('#outside')).toHaveCSS('transition-duration', '0s');
  await expect(page.locator('body > .context-view')).toHaveCount(0);
}

async function expectEditorFits(section) {
  await expect
    .poll(() =>
      section.locator('.monaco-editor').evaluate((editor) => {
        const panel = editor.getRootNode().host.parentElement;
        const bounds = editor.getBoundingClientRect();
        const bottom = panel.getBoundingClientRect().top + panel.clientTop + panel.clientHeight;
        return bounds.height > 0 && Math.abs(bounds.bottom - bottom) < 1;
      }),
    )
    .toBe(true);
}

async function checkEditorLayout(page, section) {
  const root = page.locator('#root');
  const layout = await page.addStyleTag({
    content: `
      #root { grid-template-columns: 1fr 1fr }
      #root > :not(.code, iframe) { display: none }
      .code, iframe { flex: 1; justify-self: stretch; border: 0 }
    `,
  });
  for (const display of ['grid', 'flex']) {
    for (const width of [800, 1200, 800]) {
      await root.evaluate(
        (node, { display, width }) => {
          node.style.cssText = `display:${display}; width:${width}px`;
        },
        { display, width },
      );
      await expect(section).toHaveCSS('width', `${width / 2}px`);
      await expect(page.locator('iframe')).toHaveCSS('width', `${width / 2}px`);
      await expect(section.locator('.monaco-editor')).toHaveCSS('width', `${width / 2}px`);
      assert.equal(await root.evaluate((node) => node.scrollWidth), width);
    }
  }
  await root.evaluate((node) => node.removeAttribute('style'));
  await layout.evaluate((node) => node.remove());
}

async function checkHostOverlay(page, lines) {
  await lines.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('long file\n'.repeat(100));
  await page.keyboard.press('ControlOrMeta+Home');
  await page.locator('.code .monaco-editor').hover();
  const bar = page.locator('.code .scrollbar.vertical.visible');
  await expect(bar).toBeVisible();
  const covered = await bar.evaluate((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed; inset:0; z-index:10';
    document.body.append(overlay);
    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
    overlay.remove();
    return hit === overlay;
  });
  assert.ok(covered, 'Host overlay receives hits above the Monaco scrollbar');
}

export async function proveEditorFaults(browser, url) {
  await closeDuringInstall(browser, url);
  // Exercise Monaco's Windows default alongside existing CRLF and BOM input.
  const page = await browser.newPage({
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`,
  });
  const downloads = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (entry) => {
    if (/Workbench close failed|Could not create web worker/u.test(entry.text()))
      errors.push(entry.text());
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const lines = page.locator('.code .monaco-editor .view-lines');
  const preview = page.frameLocator('iframe[title="Probe"]').locator('h1');
  const ready = async () => {
    await expect(preview).toHaveText('Ready', { timeout: 120_000 });
    assert.equal(await hasWorkbenchClaim(page), true);
  };
  const bytes = (method = 'GET') =>
    preview.evaluate(async (_, method) => {
      const response = await fetch('./file-bytes', { method });
      return response.json();
    }, method);
  const saved = button('Save');
  const toggle = button('Toggle editor');
  const assets = [];
  page.on('request', (request) => {
    if (/\/monaco-[^/]+\.js$/u.test(request.url())) assets.push(request.url());
  });
  await page.goto(new URL('editor.html', url).href);
  await ready();
  assert.deepEqual(assets, []);
  await page.addStyleTag({
    content:
      '.code { border: 3px solid currentColor; text-transform: uppercase; text-align: center; word-spacing: 10px; font-variant: small-caps; font-style: italic; text-shadow: 2px 2px red; direction: rtl }',
  });
  await page.addStyleTag({
    content:
      '.underline-links #outside { text-decoration: underline } .enable-motion #outside { transition-duration: 1s }',
  });
  await expectHostStyles(page);
  const token = page.locator('.mtk1').first();
  const color = await token.evaluate((el) => getComputedStyle(el).color);
  await page.evaluate(() => {
    window.MonacoEnvironment = { globalAPI: true };
  });
  const chunk = Promise.withResolvers();
  await page.route('**/monaco-*.js', (route) => chunk.resolve(route), { times: 1 });
  await toggle.click();
  await expect.poll(() => assets.length).toBe(1);
  await toggle.click();
  await (await chunk.promise).continue();
  await expect(lines).toHaveCount(0);
  // Fail the first editor construction at the browser's automatic layout boundary.
  const observer = await page.evaluateHandle(() =>
    Object.getOwnPropertyDescriptor(window, 'ResizeObserver'),
  );
  await page.evaluate(() => Reflect.deleteProperty(window, 'ResizeObserver'));
  try {
    await toggle.click();
    await expect(page.locator('.code > [role=alert]')).toContainText('ResizeObserver');
    await expectHostStyles(page);
    await toggle.click();
  } finally {
    await page.evaluate((descriptor) => {
      Object.defineProperty(window, 'ResizeObserver', descriptor);
    }, observer);
    await observer.dispose();
  }
  await toggle.click();
  await expect(lines).toContainText('α');
  await expectHostStyles(page);
  const section = page.locator('.code');
  await expect(section.locator('.monaco-aria-container')).toHaveCount(1);
  await expect(section.getByRole('textbox')).toHaveAccessibleName(/Escape, then Tab/u);
  await expect(lines).toContainText('α', { useInnerText: true });
  await expect(lines).toHaveCSS('text-align', 'left');
  await expect(lines).toHaveCSS('word-spacing', '0px');
  await expect(lines).toHaveCSS('font-variant', 'normal');
  await expect(lines).toHaveCSS('font-style', 'normal');
  await expect(lines).toHaveCSS('text-shadow', 'none');
  await expect(lines).toHaveCSS('direction', 'ltr');
  assert.equal(await page.evaluate(() => 'monaco' in window), false);
  await expect(page.locator('.code')).toHaveCSS('border-top-width', '3px');
  await expect(token).toHaveCSS('color', color);
  await expect(page.locator('head style.monaco-colors')).toHaveCount(0);
  const column = await page.addStyleTag({
    content:
      '.code { display:flex; flex-direction:column; height:50vh; --rifty-editor-height:100% }',
  });
  await expectEditorFits(section);
  await lines.click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('Tab');
  await expect(lines).toHaveText(/^\s+α/u, { useInnerText: true });
  await page.keyboard.press('Shift+Tab');
  await expect(lines).toHaveText(/^α/u, { useInnerText: true });
  await page.keyboard.insertText('X');
  await expect(page.locator('#form')).toHaveText('Editing');
  await expectEditorFits(section);
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, height: 500 });
  await expectEditorFits(section);
  await page.setViewportSize(viewport);
  await expectEditorFits(section);
  await column.evaluate((node) => node.remove());
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(page.locator('iframe[title="Probe"]')).toBeFocused();
  await expect(saved).toBeEnabled();
  const mounted = await page.locator('.code .monaco-editor').elementHandle();
  await checkEditorLayout(page, section);
  const hidden = await page.addStyleTag({
    content: '.code { visibility: hidden; pointer-events: none }',
  });
  await expect(lines).toHaveCSS('visibility', 'hidden');
  await expect(lines).toHaveCSS('pointer-events', 'none');
  await hidden.evaluate((node) => node.remove());
  await expect(lines).toBeVisible();
  await expect(lines).toHaveCSS('pointer-events', 'auto');
  await expect(lines).toContainText('Xα', { useInnerText: true });
  await expect(lines).toHaveCSS('text-shadow', 'none');
  const surface = section.locator('.monaco-editor-background').first();
  const light = await surface.evaluate((element) => getComputedStyle(element).backgroundColor);
  await button('Toggle theme').click();
  await expect(surface).toHaveCSS('background-color', 'rgb(30, 30, 30)');
  await expect(token).toHaveCSS('color', color);
  await button('Toggle theme').click();
  await expect(surface).toHaveCSS('background-color', light);
  await page.evaluate(() =>
    document.body.style.setProperty('--rifty-editor-border', '5px solid currentColor'),
  );
  await expect(section).toHaveCSS('border-top-width', '5px');
  await button('Toggle border override').click();
  await expect(section).toHaveCSS('border-top-width', '7px');
  await button('Toggle border override').click();
  await expect(section).toHaveCSS('border-top-width', '5px');
  await button('Toggle border removal').click();
  await expect(section).toHaveCSS('border-top-style', 'none');
  await button('Toggle border removal').click();
  await expect(section).toHaveCSS('border-top-width', '5px');
  assert.ok(await mounted.evaluate((element) => element.isConnected));
  await expect(lines).toContainText('Xα');
  await expect(saved).toBeEnabled();
  await toggle.click();
  await expect(lines).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expectHostStyles(page);
  await toggle.click();
  await expect(lines).toContainText('Xα');
  await expect(section.locator('.reduce-motion .monaco-editor')).toHaveCount(1);
  await expect(section.locator('.monaco-aria-container')).toHaveCount(1);
  await expectHostStyles(page);
  // One task. No owner ACK can arrive between the click and the next edit.
  await lines.click();
  await page.keyboard.press('ControlOrMeta+Home');
  await saved.evaluate((button) => {
    button.click();
    if (!document.execCommand('insertText', false, 'Y')) throw new Error('No focused input');
  });
  await expect(lines).toContainText('YXα');
  await expect(saved).toBeEnabled();
  await expect(page.getByRole('status')).toHaveText('Unsaved changes');
  assert.deepEqual(await bytes(), [...Buffer.from('\uFEFFXα\r\nβ\r\n')]);

  await checkHostOverlay(page, lines);
  await lines.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('local');
  assert.deepEqual(await bytes('POST'), [...Buffer.from('external')]);
  await saved.click();
  await expect(page.locator('.code > [role=alert]')).toContainText('conflict');
  await expect(lines).toContainText('local');
  assert.deepEqual(await bytes(), [...Buffer.from('external')]);
  await button('Discard changes').click();
  await expect(lines).toContainText('external');
  await lines.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('more');
  await saved.click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  assert.deepEqual(await bytes(), [...Buffer.from('external\nmore')]);

  await lines.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('recovery');
  await saved.evaluate(
    (button, switchProject) => {
      button.click();
      if (!document.execCommand('insertText', false, '!')) throw new Error('No focused input');
      switchProject.click();
    },
    await button('Switch project').elementHandle(),
  );
  await expect(page.getByLabel('Unsaved changes to /file.txt')).toHaveValue('recovery!');
  await expect(page.locator('.code > [role=alert]')).toContainText('UTF-8', { timeout: 60_000 });
  await expect(lines).toHaveCount(0);
  await ready();
  assert.deepEqual(await bytes(), [255]);
  await expectHostStyles(page);
  await button('Switch project').click();
  await expect(lines).toContainText('recovery', { timeout: 60_000 });
  await ready();
  assert.deepEqual(await bytes(), [...Buffer.from('recovery')]);
  await expectHostStyles(page);

  await lines.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('retained');
  const cdp = await page.context().newCDPSession(page);
  const origin = new URL(page.url()).origin;
  const alert = page.locator('.code > [role=alert]');
  try {
    await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 });
    await saved.click();
    await expect(alert).toHaveText(
      'Save could not be confirmed. The project may already show this edit. Your draft is still here. Try Save again.',
    );
    await expect(page.getByRole('status')).toHaveText('Unsaved changes');
    await expect(lines).toHaveText('retained');
    await expect(saved).toBeEnabled();
  } finally {
    await cdp.send('Storage.overrideQuotaForOrigin', { origin });
  }
  await lines.click();
  await page.keyboard.press('ControlOrMeta+End');
  await saved.evaluate((button) => {
    button.click();
    if (!document.execCommand('insertText', false, '!')) throw new Error('No focused input');
  });
  await expect(saved).toBeEnabled();
  await expect(lines).toHaveText('retained!');
  await expect(alert).toHaveCount(0);
  assert.deepEqual(await bytes(), [...Buffer.from('retained')]);
  await saved.click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(page.locator('#form')).toHaveText('Idle');
  await expect(alert).toHaveCount(0);
  await button('Toggle project').click();
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  await button('Toggle project').click();
  await ready();
  assert.deepEqual(await bytes(), [...Buffer.from('retained!')]);
  await button('Toggle project').click();
  await expect.poll(() => page.workers().length, { timeout: 30_000 }).toBe(0);
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  await expectHostStyles(page);
  assert.equal(assets.length, 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(downloads, []);
  await page.close();
}
