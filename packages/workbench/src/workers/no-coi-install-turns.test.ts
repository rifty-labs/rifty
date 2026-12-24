import { describe, expect, it } from 'vitest';
import { createNoCoiInstallTurns } from './no-coi-install-turns.ts';

const outside = { env: {} };
/** npm's variable of a package's place in the tree: its install script, or what that started. */
const inScript = { env: { npm_package_optional: '' } };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

describe('turns of the installs of a no-COI command', () => {
  it('take one at a time, a failed one too', async () => {
    const turns = createNoCoiInstallTurns();
    const order: string[] = [];
    const first = gate();
    const failed = turns.take({ cwd: '/a', ...outside }, async () => {
      order.push('a');
      await first.opened;
      throw new Error('a failed');
    });
    const next = turns.take({ cwd: '/a', ...outside }, async () => void order.push('b'));
    await settle();
    expect(order).toEqual(['a']);
    first.open();
    await expect(failed).rejects.toThrow('a failed');
    await next;
    expect(order).toEqual(['a', 'b']);
  });

  it('let an install a script started finish inside the one that runs the script', async () => {
    const turns = createNoCoiInstallTurns();
    const order: string[] = [];
    const install = (cwd: string, scripts?: () => Promise<unknown>, at = inScript) =>
      turns.take({ cwd, ...at }, async () => {
        order.push(`${cwd} starts`);
        if (scripts) await turns.during(cwd, scripts);
        order.push(`${cwd} ends`);
      });
    let queued: Promise<void> | undefined;
    await install(
      '/app',
      async () => {
        queued = install('/other', undefined, outside as never);
        await Promise.all([
          install('/app/node_modules/x', () => install('/app/node_modules/x/y')),
          install('/tmp/z'),
        ]);
      },
      outside as never,
    );
    await queued;
    expect(order).toEqual([
      '/app starts',
      '/app/node_modules/x starts',
      '/app/node_modules/x/y starts',
      '/app/node_modules/x/y ends',
      '/app/node_modules/x ends',
      '/tmp/z starts',
      '/tmp/z ends',
      '/app ends',
      '/other starts',
      '/other ends',
    ]);
    expect(turns.runsScripts('/app')).toBe(false);
  });

  it('end the scripts only with the installs these left running', async () => {
    const turns = createNoCoiInstallTurns();
    const left = gate();
    let ended = false;
    const outer = turns.take({ cwd: '/app', ...outside }, () =>
      turns.during('/app', async () => {
        void turns.take({ cwd: '/app/node_modules/x', ...inScript }, () => left.opened);
      }),
    );
    void outer.then(() => {
      ended = true;
    });
    await settle();
    expect(ended).toBe(false);
    expect(turns.runsScripts('/app')).toBe(true);
    left.open();
    await outer;
    expect(turns.runsScripts('/app')).toBe(false);
  });

  it('end them so also when one left running has scripts of its own', async () => {
    const turns = createNoCoiInstallTurns();
    const left = gate();
    const order: string[] = [];
    const outer = turns.take({ cwd: '/app', ...outside }, () =>
      turns.during('/app', async () => {
        void turns
          .take({ cwd: '/app/node_modules/x', ...inScript }, () =>
            turns.during('/app/node_modules/x', () => left.opened),
          )
          .then(() => order.push('left'));
        await settle();
      }),
    );
    void outer.then(() => order.push('outer'));
    await settle();
    await settle();
    left.open();
    await outer;
    await settle();
    expect(order).toEqual(['left', 'outer']);
  });

  it('refuse an install of the project whose install runs the script', async () => {
    const turns = createNoCoiInstallTurns();
    await turns.take({ cwd: '/app', ...outside }, () =>
      turns.during('/app', async () => {
        await expect(turns.take({ cwd: '/app', ...inScript }, async () => {})).rejects.toThrow(
          'npm.install-in-script',
        );
      }),
    );
  });
});
