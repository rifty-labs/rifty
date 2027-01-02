// Run from the repository root: `pnpm exec tsx <this file>`. rifty's `NodeProcess`, timers and drain in Node, beside Node itself.
const C = process.cwd();
const { NodeProcess } = await import(`${C}/packages/runtime-js/src/builtins/process.ts`);
const { setActiveNodeProcessBootstrap } = await import(
  `${C}/packages/runtime-js/src/builtins/process-bootstrap-identity.ts`
);
const { awaitDrain, resetKeepalive } = await import(
  `${C}/packages/runtime-js/src/internal/event-loop-keepalive.ts`
);
const timers = await import(`${C}/packages/runtime-js/src/builtins/timers.ts`);
import { spawnSync } from 'node:child_process';
const cases: Record<string, string> = {
  // reviewer shape: deadline timer + pure-microtask flush of N hops
  await64: `let c=0;process.on('beforeExit', async()=>{console.log('before',++c);if(c>=4)return;const t=setTimeout(()=>console.log('expired'),1000);for(let i=0;i<64;i++)await null;clearTimeout(t);console.log('done')});`,
  await65: `let c=0;process.on('beforeExit', async()=>{console.log('before',++c);if(c>=4)return;const t=setTimeout(()=>console.log('expired'),1000);for(let i=0;i<65;i++)await null;clearTimeout(t);console.log('done')});`,
  // same but with once(): the usual idiom
  once65: `let c=0;process.once('beforeExit', async()=>{console.log('before',++c);const t=setTimeout(()=>console.log('expired'),1000);for(let i=0;i<65;i++)await null;clearTimeout(t);console.log('done')});`,
  // deadline + a real macrotask in the flush (setImmediate-backed): Node itself re-emits
  macro: `let c=0;process.on('beforeExit', async()=>{console.log('before',++c);if(c>=4)return;const t=setTimeout(()=>console.log('expired'),1000);await new Promise(r=>setTimeout(r,5));clearTimeout(t);console.log('done')});`,
  // no deadline timer, long microtask chain only
  notimer200: `let c=0;process.on('beforeExit', async()=>{console.log('before',++c);if(c>=4)return;for(let i=0;i<200;i++)await null;console.log('done')});`,
};
for (const [name, code] of Object.entries(cases)) {
  const native = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' })
    .stdout.trim()
    .split('\n');
  const guest = new NodeProcess();
  resetKeepalive();
  setActiveNodeProcessBootstrap(guest);
  const out: string[] = [];
  new Function('process', 'setTimeout', 'clearTimeout', 'console', code)(
    guest,
    timers.setTimeout,
    timers.clearTimeout,
    { log: (...a: unknown[]) => out.push(a.join(' ')) },
  );
  await awaitDrain({ capMs: 5000 }).catch((e: Error) =>
    out.push(`DRAIN-REJECT ${e.message.slice(0, 60)}`),
  );
  await new Promise((r) => setTimeout(r, 50));
  setActiveNodeProcessBootstrap(null);
  console.log(name, '\n  node ', JSON.stringify(native), '\n  rifty', JSON.stringify(out));
}
