import type { ParityCase } from '../../src/types.ts';

// The loader wraps the operand of `for await` and of `yield*` in an async generator: the engine's
// own error for one that is not iterable, its text and place.
const c: ParityCase = {
  kind: 'esm',
  code: `
    const a = { b: { c: 1 }, f() { return 1; }, 'c-d': 1, no: undefined }, b = 'b', n = 1, nil = null;
    const f = () => 1;
    const bad = { [Symbol.asyncIterator]: 1 }, badResult = { [Symbol.asyncIterator]() { return 1; } }, noNext = { [Symbol.iterator]() { return {}; } };
    const at = (e) => { const m = /:(\\d+)\\)?$/.exec(e.stack.split('\\n')[1]); return e.constructor.name + ' ' + e.message + ' @' + m?.[1]; };
    const text = (e) => e.constructor.name + ' ' + e.message; // a member's column: compat modules.md
    const members = ['member', 'members', 'computed', 'string key', 'method', 'after a line', 'undefined', 'yield* member', 'yield* undefined'];
    const run = async (name, g) => { try { await g(); console.log(name, 'ok'); } catch (e) { console.log(name, members.includes(name) ? text(e) : at(e)); } };
    await run('name', async () => { for await (const _ of n); });
    await run('member', async () => { for await (const _ of a.b); });
    await run('members', async () => { for await (const _ of a.b.c); });
    await run('computed', async () => { for await (const _ of a[b]); });
    await run('string key', async () => { for await (const _ of a['c-d']); });
    await run('call', async () => { for await (const _ of f()); });
    await run('method', async () => { for await (const _ of a.f()); });
    await run('literal', async () => { for await (const _ of 1); });
    await run('after a line', async () => {
      await 1; for await (const _ of
        a.b);
    });
    await run('undefined', async () => { for await (const _ of a.no); });
    await run('null', async () => { for await (const _ of nil); });
    await run('await', async () => { for await (const _ of await 1); });
    await run('function', async () => { for await (const _ of () => 1); });
    await run('bad method', async () => { for await (const _ of bad); });
    const thrower = { [Symbol.asyncIterator]() { throw new Error('mine'); } };
    const own = async (x) => { for await (const _ of x); };
    await own(thrower).catch((e) => console.log(e.stack.split('\\n').slice(1, 3).map((l) => l.trim().split(' (')[0]).join()));
    await run('bad iterator', async () => { for await (const _ of badResult); });
    await run('no next', async () => { for await (const _ of noNext); });
    await run('yield* member', () => (async function* () { yield* a.b; })().next());
    await run('yield* call', () => (async function* () { yield* f(); })().next());
    await run('yield* undefined', () => (async function* () { yield* a.no; })().next());
    await run('string', async () => { for await (const _ of 'ab'); });
    try { for await (const _ of n); } catch (e) { console.log('top level', at(e)); }
  `,
};

export default c;
