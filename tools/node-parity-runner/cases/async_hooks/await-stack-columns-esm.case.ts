/** `await-stack-columns` in an ES module, with a top-level await. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'esm',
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
    await 0; console.log(at(new Error('top')), await one(), at(new Error('top')));
    await (async () => {
      console.log(JSON.stringify([await one(), await two(), one.f, await three(), await five()]));
      console.log(at(await six().catch((error) => error)));
      const hook = Error.prepareStackTrace;
      Error.prepareStackTrace = (error, sites) => sites[0].getColumnNumber();
      const seen = await (async () => { await 1; return new Error('hooked').stack })();
      Error.prepareStackTrace = hook;
      console.log(seen);
    })();
  `,
};

export default c;
