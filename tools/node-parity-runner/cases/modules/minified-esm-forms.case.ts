import type { ParityCase } from '../../src/types.ts';

/**
 * ES modules as minifiers print them: no space between a keyword and the bracket, quote,
 * template or operator after it. Top-level `await` is recorded per site (ADR-0594), so each form
 * whose argument starts right after `await` is a row.
 */
export default {
  kind: 'esm',
  setup: {
    files: {
      'dep.mjs':
        'export const n=2;export function f(...a){return a.length}export const tag=(s,...v)=>s.raw.join("|")+v;export default[1,2];',
      'str.mjs': 'export default"text";export{n as"a-b"}from"./dep.mjs";export*from"./dep.mjs";',
      'call.mjs': 'export default(()=>7)();',
      'obj.mjs': 'import{n}from"./dep.mjs";export default{n,async*g(){yield n;yield[n]}};',
      'cond.mjs': 'let r;if(1)r=await[1];else r=await{};export default r;await(0,r.push)`x`;',
    },
  },
  code: `import*as ns from"./dep.mjs";import list,{f,n as two,tag}from"./dep.mjs";import s,{"a-b"as ab}from"./str.mjs";import seven from"./call.mjs";import o from"./obj.mjs";
const g=async()=>5,out=[];
out.push(await(0,g)());out.push(await(0,f)(1,2));out.push(await(g()));
out.push(await tag\`a\${two}b\`);out.push(await\`x\${two}\`);out.push(await[two,3]);out.push(await{two});
out.push(await"q");out.push(await'q');out.push(await-two);out.push(await+two);out.push(await!two);out.push(await~two);
out.push(String(await/a[/]b/g));out.push(await(async()=>{return(0,f)(1)})());out.push(await await[9]);
out.push(await(await import("./cond.mjs").catch(e=>e.constructor.name)));
for await(const x of o.g())out.push(x);for await(const[x]of[[4]])out.push(x);
if(two)await[0];else await(0,g)();
out.push(typeof(await(0,f)),await void 0===void 0,s,ab,seven,list,ns.n);
console.log(JSON.stringify(out));
`,
} satisfies ParityCase;
