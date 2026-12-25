import { expect, test } from './fixtures/test.ts';

// The page that embeds the SDK runs no Node program: its event listeners stay the browser's own
// (ADR-0664 puts the turns of the event loop into the realms that do).

const root = process.cwd().replaceAll('\\', '/');

test("importing the SDK leaves the page's event listeners alone", async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(async (root) => {
    const read = () => [
      EventTarget.prototype.addEventListener,
      EventTarget.prototype.removeEventListener,
      Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage')?.set,
      Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage')?.set,
    ];
    const target = new EventTarget();
    let calls = 0;
    const listener = () => {
      calls++;
    };
    const before = read();
    target.addEventListener('x', listener);
    await import(`/@fs${root}/packages/rifty/src/index.ts`);
    target.addEventListener('x', listener);
    target.dispatchEvent(new Event('x'));
    return { calls, same: read().map((value, index) => value === before[index]) };
  }, root);
  expect(observed).toEqual({ calls: 1, same: [true, true, true, true] });
});
