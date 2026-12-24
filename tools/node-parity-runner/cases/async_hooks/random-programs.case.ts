import type { ParityCase } from '../../src/types.ts';

// 600 seeded random programs mixing await, then, async generators, for await, try/catch/finally,
// thenables, combinators, timers, enterWith and run: every step prints the store it sees.
// Left out, known different: compat modules.md `AsyncLocalStorage`.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    function program(seed){
      let s=seed*2654435761>>>0; const r=(n)=>{ s=(Math.imul(s^(s>>>15),2246822519)+0x9e3779b9)>>>0; s=(s^(s>>>13))>>>0; return s%n; };
      let id=0; let depth=0; const L=()=>\`L(\${id++});\`;
      const val=()=>{ switch(r(9)){ case 0:return \`\${id}\`; case 1:return 'Promise.resolve(1)'; case 2:return \`rej(\${id++})\`; case 3:return \`th(\${id++})\`; case 4:return \`ticks(\${1+r(4)})\`; case 5:return 'null'; case 6:return 'sleep()'; case 7: return depth<5?\`(\${afn()})()\`:'2'; default:return \`imm()\`; } };
      const nt=()=>val().replace(/^th\\(\\d+\\)$/,'null');
      let ingen=0;
      const afn=()=>{ depth++; const k=r(6); let t;
        if(k===0) t=\`async()=>\${val()}\`; else if(k===1) t=\`async()=>(await \${val()},\${val()})\`;
        else t=\`async()=>{\${body(1+r(4))}\${r(2)?\`return \${r(3)===0?\`\${id},\`:''}\${val()};\`:''}}\`; depth--; return t; };
      const gen=()=>{ depth++; ingen++; let t=''; for(let i=0;i<1+r(3);i++){ t+=stmt(true); t+= r(5)===0&&depth<4?\`yield* (\${gen()})();\`:\`L(\${id++},yield \${val()});\`; } depth--; ingen--; return \`async function*(){\${r(3)===0?\`try{\${t}}\${r(2)?\`catch(e){\${L()}}\`:''}finally{\${L()}\${r(3)===0?\`await \${val()};\${L()}\`:''}}\`:t}\${L()}\${r(4)===0?\`return \${val()};\`:''}}\`; };
      const stmt=(g=false)=>{ if(depth>4) return L(); depth++; let t; switch(r(17)){
        case 0: case 1: case 2: t=\`await \${val()};\${L()}\`; break;
        case 3: t=\`try{\${body(1+r(3))}}catch(e){\${L()}\${r(3)===0?\`await \${val()};\`:''}\${L()}}\`; break;
        case 4: t=\`try{\${body(1+r(2))}}catch{\${L()}}finally{\${L()}\${body(1)}}\`; break;
        case 5: t=\`S.run(\${id++},()=>{\${L()}});\${L()}\`; break;
        case 6: t=\`await S.run(\${id++},\${afn()});\${L()}\`; break;
        case 7: t=\`S.run(\${id++},\${afn()}).catch(()=>{\${L()}});\${L()}\`; break;
        case 8: t=ingen?L():\`S.enterWith(\${id++});\${L()}\`; break;
        case 9: t=\`for await(const x of (\${gen()})()){\${L()}\${r(3)===0?'break;':''}\${r(3)===0?\`await \${val()};\${L()}\`:''}\${r(3)===0?'continue;':''}}\${L()}\`; break;
        case 10: t=\`\${val().replace(/^(\\d+|null)$/,'Promise.resolve(3)').replace(/^/,'Promise.resolve(')}).then(()=>{\${L()}return \${val()}},()=>{\${L()}}).finally(()=>{\${L()}}).catch(()=>{\${L()}});\`; break;
        case 11: t=\`queueMicrotask(()=>{\${L()}});nextTick(()=>{\${L()}});\`; break;
        case 12: t=\`setTimeout(\${afn().replace(/^/,'pc(')}),\${r(3)});\`; break;
        case 13: t=\`await Promise.\${['all','allSettled','race','any'][r(4)]}([\${val()},\${val()},(\${afn()})()]);\${L()}\`; break;
        case 14: t=\`{const it=(\${gen()})();const ps=[it.next(),S.run(\${id++},()=>it.next(5)),\${r(2)?'it.return(7),':r(2)?'it.throw(9),':''}it.next()];for(const p of ps){try{await p}catch{}\${L()}}}\`; break;
        case 15: t=\`for(const v of [1,2]){await \${val()};\${L()}}\`; break;
        default: t=\`for await(const x of [\${nt()},\${nt()}]){\${L()}}\${L()}\`; }
        depth--; return t; };
      const body=(n)=>{ let t=''; for(let i=0;i<n;i++) t+=stmt(); return t; };
      let main=''; for(let i=0;i<3;i++) main+=\`S.run('r\${i}',\${afn()}).then(()=>{\${L()}},()=>{\${L()}});\`;
      return \`\${main}\${L()}\`;
    }
    const { AsyncLocalStorage } = require('node:async_hooks');
    const { nextTick } = require('node:process'); // the runner's global process is its host Node's
    process.on('unhandledRejection', () => {});
    process.removeAllListeners('warning'); // PromiseRejectionHandledWarning
    const S = new AsyncLocalStorage();
    const prelude = "const setTimeout=(f,n)=>{let k=n+1;const g=()=>k--?setImmediate(g):f();g()};const sleep=()=>new Promise(r=>setTimeout(r,1)),imm=()=>new Promise(r=>setImmediate(r)),ticks=async n=>{while(n--)await null;},th=(id)=>({then(r){L('t'+id);r(id)}}),rej=(i)=>Promise.reject(i),pc=(f)=>()=>{f().catch(()=>{})};";
    (async () => {
      const running = [];
      for (let seed = 0; seed < 600; seed++) {
        const text = prelude + program(seed);
        const log = [];
        const f = new Function('S', 'L', 'nextTick', text);
        if (!String(f).includes(text)) console.log(seed, 'text changed');
        setImmediate(() => f(S, (id) => log.push(id + ':' + S.getStore()), nextTick));
        running.push(log);
        if (seed % 50 === 49) {
          for (let i = 0; i < 80; i++) await new Promise((r) => setImmediate(r));
          // Sorted: a tick queued in a promise job has its own order in rifty (next-tick-order-as-node).
          for (const [i, l] of running.splice(0).entries()) console.log(seed - 49 + i, l.sort().join(' '));
        }
      }
    })();
  `,
};

export default c;
