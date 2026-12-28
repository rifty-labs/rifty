/**
 * `rejections.ts <node|rifty> <one|new> <kind> <part> <parts> [returns]`: programs whose async functions throw in
 * several stores, one error or a new one each time, and the store each `unhandledRejection` listener
 * reads, as JSON lines. `every`: `try` × `catch` × `finally` of `TRY`, `CATCH`, `FINALLY`; `pool`: three
 * that wait for a query, each in every way of `WAITS`; else a seed of random ones. Without `returns` each
 * `return X` is `return await X`: a promise returned as it is has no store (compat `modules.md`).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { runInThisContext } from 'node:vm';
import {
  asyncLocalStorage,
  rejectionFrame,
  runInFrame,
} from '../../../packages/io/src/util/index.ts';
import { rewriteScript } from '../../../packages/runtime-js/src/module-loader/script-rewrite.ts';

const RANDOM = 20_000;
const BAD = ['async()=>{throw e}', 'async()=>{await 0;throw e}'];
const GOES = ['', 'await 0;', 'throw e;', 'return;', 'break;', 'continue;'];
const TRY = [
  "await T('A',bad);",
  'await bad();',
  'throw e;',
  'await 0;',
  "return T('A',bad);",
  'await 0;break;',
  'await 0;continue;',
];
const CATCH = ['catch{', 'catch(x){', 'catch({}){'].flatMap((head) =>
  [...GOES, "await T('A2',bad);"].map((body) => `${head}${body}}`),
);
const FINALLY = [...GOES, "await T('A3',bad);"].map((body) => `finally{${body}}`);
const NEXT = ['', "T('C',bad);", "setImmediate(()=>T('C',bad));"];
const WITHIN = [
  (body: string) => `T('B',async()=>{${body}});`,
  (body: string) =>
    `T('B',async()=>{for await(const y of (async function*(){yield 1;${body}})());});`,
  (body: string) => `T('B',async()=>{for await(const y of [1,2]){${body}}});`,
];

function* every(): Generator<string> {
  for (const within of WITHIN)
    for (const bad of BAD)
      for (const block of TRY)
        for (const handler of ['', ...CATCH])
          for (const finalizer of handler ? ['', ...FINALLY] : FINALLY)
            for (const after of ['', 'throw e;'])
              for (const next of NEXT) {
                const body = `for(let i=0;i<2;i++){try{${block}}${handler}${finalizer}${after}}`;
                yield `const bad=${bad};${within(body)}${next}`;
              }
}

/** Every query waited for: one nobody does is the program's own `reject`, a gap (compat `modules.md`). */
const QUERIES = [
  'const Q=()=>new Promise((_,j)=>queue.push(j));',
  'let o;const Q=()=>o??=new Promise((_,j)=>queue.push(j));',
  'const Q=async()=>{await 0;throw e};',
  'let o;const Q=()=>o??=(async()=>{await 0;throw e})();',
];
const HAND = [
  'new Promise((r,j)=>{Q().then(r,j)})',
  'new Promise((r,j)=>{Q().catch((x)=>j(x))})',
  'new Promise((r,j)=>{(async()=>{try{r(await Q())}catch(x){j(x)}})()})',
];
const WAITS = [
  ...['Q()', "T('inner',async()=>{await Q()})", ...HAND].flatMap((query) => [
    `await ${query};`,
    `try{await ${query}}catch{}`,
  ]),
  'try{await Q()}catch(x){for(let i=0;i<4;i++)await null;throw x}',
  "try{await T('inner',async()=>{await Q()})}catch(x){await 0;throw x}",
  'return Q();',
  'await Q().then(()=>1);',
  'try{await Q()}finally{await 0}',
];
function* pool(): Generator<string> {
  for (const query of QUERIES)
    for (const a of WAITS)
      for (const b of WAITS)
        for (const c of WAITS)
          yield `const queue=[];${query}T('A',async()=>{${a}});T('B',async()=>{${b}});T('C',async()=>{${c}});setImmediate(()=>{for(const j of queue)j(e)});`;
}

const REACTIONS = [
  '.catch(()=>{})',
  '.catch((x)=>{throw x})',
  '.catch(async(x)=>{throw x})',
  '.catch(async(x)=>{await 0;throw x})',
  '.catch((x)=>Promise.reject(x))',
  '.then(()=>1,async(x)=>{await 0;return bad()})',
  '.finally(()=>{})',
  '.finally(async()=>{await 0})',
  '.finally(()=>bad())',
];
function* random(seed: number): Generator<string> {
  let state = seed;
  const pick = <T>(list: readonly T[]): T => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return list[(state >>> 8) % list.length] as T;
  };
  let stores = 0;
  const store = () => `'s${stores++}'`;
  const fn = (deep: number): string =>
    pick([
      () => 'bad',
      () => `async()=>{${statements(deep - 1)}}`,
      () => `async()=>(${call(deep - 1)})`,
      () => `async()=>await ${call(deep - 1)}`,
    ])();
  const call = (deep: number): string =>
    deep <= 0
      ? pick([() => `T(${store()},bad)`, () => 'bad()', () => '0'])()
      : pick([
          () => `T(${store()},${fn(deep)})`,
          () => `(${fn(deep)})()`,
          () => `Promise.all([${call(deep - 1)},${call(deep - 1)}])`,
          () => `Promise.allSettled([${call(deep - 1)}])`,
          () => `Promise.resolve(${call(deep - 1)})${pick(REACTIONS)}`,
          () => `Promise.resolve().then(()=>${call(deep - 1)})`,
          () =>
            `(async()=>{for await(const y of T(${store()},async function*(){yield 1;${statements(deep - 1)}})){${statements(deep - 1)}}})()`,
          () => `({then(r,j){${pick(['r()', 'j(e)', 'throw e', 'r();j(e)'])}}})`,
        ])();
  const statement = (deep: number): string =>
    pick([
      () => `await ${call(deep)};`,
      () => 'await 0;',
      () => `return ${call(deep)};`,
      () => 'throw e;',
      () => `${call(deep)};`,
      ...(deep > 0
        ? [
            () =>
              `try{${statements(deep - 1)}}${pick(['catch{', 'catch(x){', 'catch({}){'])}${statements(deep - 1)}}`,
            () => `try{${statements(deep - 1)}}finally{${statements(deep - 1)}}`,
            () =>
              `for(let i=0;i<2;i++){${statements(deep - 1)}${pick(['', 'break;', 'continue;'])}}`,
            () => `for await(const y of [${call(deep - 1)},1]){${statements(deep - 1)}}`,
            () =>
              `for(const y of{[Symbol.iterator]:(n=0)=>({next:()=>({done:n++>1}),return(){${pick(['throw e', 'return{}'])}}})}){${statements(deep - 1)}}`,
            () =>
              `{using y={[Symbol.dispose](){${pick(['throw e', ''])}}};${statements(deep - 1)}}`,
          ]
        : []),
    ])();
  const statements = (deep: number): string =>
    statement(deep) + pick([() => '', () => statement(deep)])();
  for (let i = 0; i < RANDOM; i++) {
    stores = 0;
    const one = () => pick(['', 'setImmediate(()=>']);
    let text = `const bad=${pick(BAD)};`;
    for (let n = pick([1, 2, 3]); n > 0; n--) {
      const late = one();
      text += `${late}T(${store()},${fn(3)})${late && ')'};`;
    }
    yield text;
  }
}

const [mode, errors, kind, part, parts, returns] = process.argv.slice(2);
const own =
  mode === 'rifty' ? new (asyncLocalStorage())<string>() : new AsyncLocalStorage<string>();
const read = () => String(own.getStore());
let told: string[] = [];
process.on('unhandledRejection', (reason, promise) => {
  const frame = mode === 'rifty' ? rejectionFrame(promise, reason) : null;
  if (mode === 'node') told.push(read());
  else
    told.push(frame === undefined ? 'undefined' : String(runInFrame(frame, read, undefined, [])));
});
const T = (name: string, body: () => unknown) => own.run(name, body);
let at = 0;
const lines: string[] = [];
const programs = kind === 'every' ? every() : kind === 'pool' ? pool() : random(Number(kind));
for (const written of programs) {
  if (at++ % Number(parts) !== Number(part)) continue;
  const program = returns ? written : written.replaceAll('return ', 'return await ');
  told = [];
  const text =
    errors === 'new'
      ? program
          .replaceAll('throw e', "throw new Error('n')")
          .replaceAll('j(e)', "j(new Error('n'))")
      : program;
  const source = `((T,e)=>{${text}})`;
  (
    runInThisContext(mode === 'rifty' ? rewriteScript(source).source : source) as (
      t: typeof T,
      e: Error,
    ) => void
  )(T, new Error('e'));
  for (let turn = 0; turn < 6; turn++) await new Promise((resolve) => setImmediate(resolve));
  lines.push(JSON.stringify([text, told]));
}
process.stdout.write(lines.join('\n'), () => process.exit(0));
