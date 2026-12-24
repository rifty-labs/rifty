/**
 * Frames on a line that suspends keep the source's column: at, inside and after an `await`; an
 * anonymous function there keeps the name the engine gives it after the text around.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'cjs',
  patchesSharedRealm: true,
  code: `
    const at = (error) => /:(\\d+)\\)?$/.exec(error.stack.split('\\n')[1])[1];
    const make = (value) => ({ column: at(new Error('x')), value });
    const boom = async (label) => { throw new Error(label) };
    async function one() { const a = await 1; const b = new Error('b'); const c = (await 2, new Error('c')); return [at(b), at(c)] }
    async function two() { try { await boom('t'); } catch (error) { return at(new Error('in catch')) } finally { await 0; one.f = at(new Error('in finally')) } }
    const three = async () => [await 0, at(new Error('arrow'))];
    async function* four() { yield at(new Error('gen')); yield 1; yield at(new Error('after')) }
    async function five() { const out = []; for await (const x of four()) out.push(x, at(new Error('body'))); out.push(at(new Error('done'))); return out }
    async function six() { await null; return null.x }
    (async () => {
      console.log(JSON.stringify([await one(), await two(), one.f, await three(), await five()]));
      console.log(at(await six().catch((error) => error)));
      const hook = Error.prepareStackTrace;
      Error.prepareStackTrace = (error, sites) => sites[0].getColumnNumber();
      const seen = await (async () => { await 1; return new Error('hooked').stack })();
      Error.prepareStackTrace = hook;
      console.log(seen);
      const name = () => new Error('x').stack.split('\\n')[2].replace(/ ?\\(?[^ ]*:\\d+:\\d+\\)?/, '').replace(/ eval$/, '').trim(); // CJS bodies compile in eval
      const names = [], o = {}, call = (...all) => all.map((f) => f?.());
      const first = await new Promise((resolve) => { names.push(name()); resolve() });
      o.second = await new Promise(function (resolve) { names.push(name()); resolve() });
      const third = await Promise.resolve().then(() => { names.push(name()) }, () => {});
      const list = [() => name(), await 1]; names.push(list[0]());
      const fourth = await call(() => { names.push(name()) }, { b() { names.push(name()) } }.b);
      call(() => { names.push(name()) }, await null);
      await new Promise((resolve) => { names.push(name()); resolve() });
      const fifth = (await new Promise((resolve) => { names.push(name()); resolve() })) || 1;
      for await (const x of [1].map(() => { names.push(name()) }));
      console.log(names.join('|'));
    })();
  `,
};

export default c;
