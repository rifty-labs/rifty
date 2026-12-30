import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

// An unmounted xterm has no viewport. Its scrollLines is a no-op in Node.
const update = '[dev] rebuilt /components/section/controls.tsx';

test('empty prompt UI follows scrollback and never decorates a program prompt or saved output', async ({
  page,
}) => {
  await gotoHarness(page);
  await page.addStyleTag({ path: 'apps/playground/node_modules/@xterm/xterm/css/xterm.css' });
  const host = await page.evaluateHandle(
    async (root) => {
      const { RiftyTerminal } = await import(`/@fs${root}/packages/terminal/src/index.ts`);
      const el = document.createElement('div');
      el.style.cssText = 'width:520px;height:120px';
      document.body.append(el);
      const hint = document.createElement('span');
      hint.textContent = 'Host hint';
      const term = new RiftyTerminal({ onInput: () => {}, webgl: false, promptHint: hint });
      term.mount(el);
      term.write('first\n');
      return { term, el };
    },
    process.cwd().replaceAll('\\', '/'),
  );
  const hint = page.getByText('Host hint', { exact: true });
  try {
    await expect(hint).toBeVisible();
    const slot = hint.locator('..');
    const rows = page.locator('.xterm-rows > div');
    const bottom = () => slot.evaluate((el) => el.getBoundingClientRect().bottom);
    await expect
      .poll(bottom)
      .toBe(await rows.last().evaluate((el) => el.getBoundingClientRect().bottom));
    await host.evaluate(({ term }) => {
      term.write('\n\nretained\n');
      term.write('\x1b[2;1H\x1b[2K');
    });
    const retained = rows.filter({ hasText: 'retained' });
    await expect(retained).toBeVisible();
    await expect.poll(bottom).toBe(await retained.evaluate((el) => el.getBoundingClientRect().top));
    await host.evaluate(({ term }) => term.write('output\n'.repeat(25)));
    await expect(rows.first()).toHaveText('output');
    await expect(hint).toBeVisible();
    await host.evaluate(async ({ term }) => term.snapshotBufferSettled());
    const copy = await host.evaluate(({ term }) => [term.serializeText(), term.serializeHtml()]);
    for (const text of copy) {
      expect(text).toContain('output');
      expect(text).not.toContain('Host hint');
    }
    const viewport = page.locator('.xterm-viewport');
    await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await viewport.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(hint).toBeHidden();
    await viewport.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(hint).toBeVisible();
    await host.evaluate(({ term }) => {
      void term.executeLine('interactive', () => {
        term.write('> ');
        return new Promise<number>((resolve) =>
          window.addEventListener('finish-command', () => resolve(0), { once: true }),
        );
      });
    });
    await expect(hint).toBeHidden();
    await expect
      .poll(() => host.evaluate(({ term }) => term.snapshotBufferSettled()))
      .toMatch(/interactive\s+> $/);
    await page.evaluate(() => window.dispatchEvent(new Event('finish-command')));
    await expect(hint).toBeVisible();
  } finally {
    await host.evaluate(({ term, el }) => {
      term.dispose();
      el.remove();
    });
    await host.dispose();
  }
});

test('an unmeasurable panel retains its terminal columns and the cursor inside an edit', async ({
  page,
}) => {
  await gotoHarness(page);
  await page.addStyleTag({ path: 'apps/playground/node_modules/@xterm/xterm/css/xterm.css' });
  const mount = await page.evaluateHandle(
    async (root) => {
      const { RiftyTerminal } = await import(`/@fs${root}/packages/terminal/src/index.ts`);
      const el = document.createElement('div');
      el.id = 'transient';
      el.style.cssText = 'width:540px;height:120px';
      document.body.append(el);
      const sizes: number[][] = [];
      const term = new RiftyTerminal({
        onInput: () => {},
        onResize: (cols: number, rows: number) => sizes.push([cols, rows]),
        webgl: false,
      });
      term.mount(el);
      term.replaceLine('echo value', 5);
      await term.snapshotBufferSettled();
      return { term, el, sizes };
    },
    process.cwd().replaceAll('\\', '/'),
  );
  try {
    const line = page.locator('#transient .xterm-rows > div').filter({ hasText: /^> / });
    await expect(line).toContainText('> echo value');
    const first = await mount.evaluate(({ term }) => [term.cols, term.rows]);
    for (const [width, height] of [
      [0, 120],
      [540, 0],
      [620, 140],
    ]) {
      const result = await mount.evaluate(
        async ({ el, term }, size) => {
          el.style.width = `${size.width}px`;
          el.style.height = `${size.height}px`;
          await new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          );
          return [term.cols, term.rows];
        },
        { width, height },
      );
      if (!width || !height) expect.soft(result).toEqual(first);
      else expect.soft(result[0]).toBeGreaterThan(first[0]!);
    }
    expect.soft(await mount.evaluate(({ sizes }) => sizes)).not.toContainEqual([2, first[1]]);
    await page.keyboard.insertText('new-');
    await expect(line).toContainText('echo new-value', { timeout: 1500 });
  } finally {
    await mount.evaluate(({ term }) => term.dispose());
  }
});

test('playground terminals use normal character widths again after a narrow split', async ({
  page,
}) => {
  await gotoHarness(page);
  await page.addStyleTag({ path: 'apps/playground/node_modules/@xterm/xterm/css/xterm.css' });
  const widths = await page.evaluate(
    async (root) => {
      const { RiftyTerminal } = await import(`/@fs${root}/packages/terminal/src/index.ts`);
      const { TERMINAL_APPEARANCE } = await import(
        `/@fs${root}/apps/playground/src/components/terminal-appearance.ts`
      );
      const mount = (options: typeof TERMINAL_APPEARANCE) => {
        const el = document.createElement('div');
        el.style.cssText = 'width:390px;height:140px';
        document.body.append(el);
        const term = new RiftyTerminal({ onInput: () => {}, ...options, webgl: false });
        term.mount(el);
        return { term, el };
      };
      const responsive = mount(TERMINAL_APPEARANCE);
      const normal = mount({ ...TERMINAL_APPEARANCE, letterSpacing: 0 });
      const columns = () => ({ responsive: responsive.term.cols, normal: normal.term.cols });
      try {
        const narrow = columns();
        for (const { el } of [responsive, normal]) el.style.width = '720px';
        // Measure after the browser delivers the mounts' ResizeObserver records.
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
        return { narrow, wide: columns() };
      } finally {
        responsive.term.dispose();
        normal.term.dispose();
      }
    },
    process.cwd().replaceAll('\\', '/'),
  );
  expect(widths.narrow.responsive).toBeGreaterThan(widths.narrow.normal);
  expect(widths.wide.normal).toBeGreaterThan(widths.narrow.normal);
  expect(widths.wide.responsive).toBe(widths.wide.normal);
});

for (const action of ['follow', 'widen', 'read history'] as const) {
  test(`a narrow terminal keeps a wrapped update above the prompt, then can ${action}`, async ({
    page,
  }) => {
    await gotoHarness(page);
    await page.addStyleTag({ path: 'apps/playground/node_modules/@xterm/xterm/css/xterm.css' });
    const terminal = await page.evaluateHandle(
      async ({ root, update }) => {
        const { RiftyTerminal } = await import(`/@fs${root}/packages/terminal/src/index.ts`);
        const element = document.createElement('div');
        element.id = 'mount';
        element.style.cssText = 'width:720px;height:140px';
        document.body.append(element);
        const terminal = new RiftyTerminal({ onInput: () => {}, webgl: false });
        terminal.mount(element);
        terminal.write('\x1b[H');
        terminal.write('history\n'.repeat(20));
        terminal.write('\x1b[H');
        terminal.write('\x1b[J');
        terminal.write(`${update}\n`);
        await terminal.snapshotBufferSettled();
        return terminal;
      },
      { root: process.cwd().replaceAll('\\', '/'), update },
    );
    try {
      const host = page.locator('#mount');
      const width = (w: number) =>
        host.evaluate((el, w) => {
          el.style.width = `${w}px`;
        }, w);
      const rows = host.locator('.xterm-rows >div');
      const visible = async () => (await rows.allTextContents()).join('').trimEnd();
      const top = () => terminal.evaluate((t) => t.getViewportLine());
      await expect.poll(visible).toContain(update);
      expect(await top()).toBeGreaterThan(1);
      await width(160);
      await expect(rows.first()).not.toContainText('controls.tsx');
      await expect.poll(visible).toContain(update);
      expect(await visible()).toMatch(/>$/);
      if (action === 'widen') {
        await width(720);
        await expect(rows.first()).toContainText(update);
      }
      if (action === 'read history') {
        await host.hover();
        await page.mouse.wheel(0, -2000);
        await expect.poll(top).toBe(0);
        await width(150);
        await expect(rows.first()).toContainText('history');
      }
      await terminal.evaluate(async (t) => {
        t.write(`${'more output\n'.repeat(15)}last update\n`);
        await t.snapshotBufferSettled();
      });
      if (action === 'read history') {
        expect(await top()).toBe(0);
        await expect(rows.first()).toContainText('history');
      } else {
        await expect.poll(visible).toContain('last update');
        expect(await visible()).toMatch(/>$/);
      }
    } finally {
      await terminal.evaluate((t) => t.dispose());
    }
  });
}

test('responsive spacing keeps pointer selection on the rendered word after a resize', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await gotoHarness(page);
  await page.addStyleTag({ path: 'apps/playground/node_modules/@xterm/xterm/css/xterm.css' });
  const terminal = await page.evaluateHandle(
    async (root) => {
      const { RiftyTerminal } = await import(`/@fs${root}/packages/terminal/src/index.ts`);
      const el = document.createElement('div');
      el.id = 'cells';
      el.style.cssText = 'width:720px;height:150px';
      document.body.append(el);
      const term = new RiftyTerminal({
        onInput: () => {},
        copyOnSelect: true,
        webgl: false,
        fontSize: 13,
        letterSpacing: (width: number) => (width < 450 ? -1 : 0),
      });
      term.mount(el);
      term.write('src/assets/app.bundle.js          18.43 kB    built\n');
      await term.snapshotBufferSettled();
      return term;
    },
    process.cwd().replaceAll('\\', '/'),
  );
  try {
    const host = page.locator('#cells');
    const row = host.locator('.xterm-rows > div').filter({ hasText: 'built' });
    const initialColumns = await terminal.evaluate((t) => t.cols);
    for (const width of [390, 720]) {
      await host.evaluate((el, w) => {
        el.style.width = `${w}px`;
      }, width);
      await expect(row).toHaveCSS('font-size', '13px');
      const columns = () => terminal.evaluate((t) => t.cols);
      if (width < 450) await expect.poll(columns).toBeLessThan(initialColumns);
      else await expect.poll(columns).toBe(initialColumns);
      const point = await row.evaluate((el) => {
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = text.nextNode(); node; node = text.nextNode()) {
          const start = node.nodeValue?.indexOf('built') ?? -1;
          if (start < 0) continue;
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + 5);
          const rect = range.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        }
        throw new Error('output word missing');
      });
      await page.evaluate(() => navigator.clipboard.writeText(''));
      await page.mouse.dblclick(point.x, point.y);
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('built');
    }
  } finally {
    await terminal.evaluate((t) => t.dispose());
  }
});

test('after a clear, growing the terminal still accepts the first scrollbar drag', async ({
  page,
}) => {
  await gotoHarness(page);
  await page.addStyleTag({ path: 'apps/playground/node_modules/@xterm/xterm/css/xterm.css' });
  const host = await page.evaluateHandle(
    async (root) => {
      const { RiftyTerminal } = await import(`/@fs${root}/packages/terminal/src/index.ts`);
      const el = document.createElement('div');
      el.style.cssText = 'width:720px;height:126px';
      document.body.append(el);
      const term = new RiftyTerminal({ onInput: () => {}, webgl: false });
      term.mount(el);
      term.write('\x1b[H');
      term.write('history\n'.repeat(24));
      term.write('\x1b[H\x1b[Jrebuilt\n');
      await term.snapshotBufferSettled();
      return { term, el };
    },
    process.cwd().replaceAll('\\', '/'),
  );
  try {
    const rows = page.locator('.xterm-rows > div');
    const viewport = page.locator('.xterm-viewport');
    await expect(rows.first()).toContainText('rebuilt');
    const before = await rows.count();
    await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await host.evaluate(({ el }) => {
      el.style.height = '172px';
    });
    await expect.poll(() => rows.count()).toBeGreaterThan(before);
    await expect(rows.first()).toContainText('rebuilt');
    // One user gesture must move both the scrollbar and the visible text.
    await viewport.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(rows.first()).toContainText('history', { timeout: 1500 });
    await expect(rows.last()).toContainText('history');
    expect(await host.evaluate(({ term }) => term.getViewportLine())).toBe(0);
  } finally {
    await host.evaluate(({ term }) => term.dispose());
  }
});
