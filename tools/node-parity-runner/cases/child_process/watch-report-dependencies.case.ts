import type { ParityCase } from '../../src/types.ts';

// What a program hears of its own `fork` under `node --watch`: the child has the watcher's
// `WATCH_REPORT_DEPENDENCIES` and names every module it asks for, to whoever is its parent.
const FILES = {
  '/project/package.json': '{"name":"z","imports":{"#gone":"./zip.js","#ok":"./one.js"}}',
  '/project/imports.cjs': 'for(const x of ["#gone","#nope","#ok",1,""])try{require(x)}catch{}',
  '/project/imports.mjs': 'for(const x of ["#gone","#nope","#ok"])await import(x).catch(()=>{})',
  '/project/one.js': 'exports.n=1',
  '/project/two.js': 'require("./one")',
  '/project/lib/three.js': 'require("../one");require("../one")',
  '/project/data.json': '{}',
  '/project/node_modules/dep/index.js': 'require("./inner")',
  '/project/node_modules/dep/inner.js': '1',
  '/project/node_modules/dep/package.json': '{"name":"dep"}',
  '/project/a.mjs': 'import "./b.mjs"',
  '/project/b.mjs': 'export default 1',
  '/project/bad.js': 'throw new Error("x")',
  '/project/syn.mjs': 'let = ;',
  '/project/n.ts': 'export const x:number=1',
  '/project/req.cjs':
    'require("./one");require("./one");require("./one.js");require("./two");require("./lib/three");require("fs");require("node:path");require("./data.json");require("./data.json");delete require.cache[require.resolve("./one")];require("./one");require("dep");module.createRequire?0:require("module").createRequire(__filename)("./one")',
  '/project/esm.mjs':
    'import "./a.mjs";import "./b.mjs";import "node:fs";import path from "path";import "dep";import j from "./data.json" with {type:"json"};import "./a.mjs"',
  '/project/cjsfromesm.mjs': 'import "./two.js";import "./one.js";import "./lib/three.js"',
  '/project/dyn.cjs':
    '(async()=>{await import("./b.mjs");await import("./b.mjs");await import("./two.js");await import("fs")})()',
  '/project/miss.cjs':
    'try{require("./gone")}catch{};try{require("nopkg")}catch{};try{require("./bad.js")}catch{};try{require("./bad.js")}catch{};try{require("./lib")}catch{}',
  '/project/missesm.mjs':
    'await import("./gone.mjs").catch(()=>{});await import("nopkg").catch(()=>{});await import("./syn.mjs").catch(()=>{});await import("./syn.mjs").catch(()=>{})',
  '/project/bad.cjs': 'require("./bad.js")',
  '/project/resolve.cjs': 'require.resolve("./one");require.resolve("./lib/three")',
  '/project/reqesm.cjs': 'require("./a.mjs");require("./a.mjs")',
  '/project/hooks.cjs':
    'require("module").registerHooks({load(u,c,n){return n(u,c)}});require("./two");require("./two");import("./a.mjs")',
  '/project/own.cjs':
    'process.send({own:1});const M=require("module");M._load("./one",module);new M("x").require("fs")',
  '/project/query.mjs': 'import "./b.mjs?x=1";import "./b.mjs#h"',
  '/project/create.mjs':
    'import {createRequire} from "module";const r=createRequire(import.meta.url);r("./two");r("./one")',
  '/project/ts.ts': 'import {x} from "./n.ts";const y:number=x;console.log(y)',
  '/project/detected.js': 'import "./b.mjs"',
  '/project/sub/start.cjs':
    "require.resolve('dep');require.resolve('dep');require('dep');require('dep/in');try{require('dep/no')}catch{}",
  '/project/sub/node_modules/other/index.js': '1',
  '/project/node_modules/dep/in/index.js': '1',
  '/project/node_modules/ex/package.json':
    '{"name":"ex","exports":{".":"./i.js","./gone":"./gone.js"}}',
  '/project/node_modules/ex/i.js': '1',
  '/project/node_modules/nomain/package.json': '{"main":"./x.js"}',
  '/project/ex.cjs': "for(const x of ['ex','ex/no','ex/gone','nomain'])try{require(x)}catch{}",
  '/project/ex.mjs':
    "for(const x of ['ex','ex/no','ex/gone','nomain','dep/no','@s/p/q','#no'])await import(x).catch(()=>{})",
  '/project/url.mjs':
    "for(const x of [new URL('./gone.mjs',import.meta.url),'./missing.mjs?q=1','./sp%20ace.mjs#h','./lib','./lib/','/abs/no.mjs','data:text/x,1','https://x.y/z'])await import(x).catch(()=>{})",
  '/project/slash.cjs':
    "for(const x of ['./missing/','./missing','./lib','./lib/','/abs/no','.','./'])try{require(x)}catch{}",
  '/project/bad.ts': 'const x: = 2',
  '/project/enum.mts': 'enum A{B}',
  '/project/badts.cjs':
    "for(let i=0;i<2;i++)try{require('./bad.ts')}catch{};try{require('./enum.mts')}catch{}",
  '/project/badts.mjs': "import './bad.ts'",
  '/project/badts2.mjs':
    "await import('./enum.mts').catch(()=>{});await import('./bad.ts').catch(()=>{});await import('./bad.ts').catch(()=>{})",
  '/project/cache.mjs':
    "import {createRequire} from 'module';const r=createRequire(import.meta.url);await import('./one.js');r('./one.js');delete r.cache[r.resolve('./one.js')];await import('./one.js');r('./one.js');r('./one.js')",
  '/project/env.mjs':
    "await import('./b.mjs');delete process.env.WATCH_REPORT_DEPENDENCIES;await import('./one.js');const {createRequire}=await import('module');createRequire(import.meta.url)('./two.js')",
  '/project/node_modules/broken/package.json': '{',
  '/project/sub/node_modules/broken/index.js': '1',
  '/project/sub/twice.cjs':
    "for(const x of ['ex','ex','ex/no','ex/gone','broken'])try{require.resolve(x)}catch{}",
  '/project/lookup.cjs': `
    const to=(x,paths)=>{try{process.send(require.resolve(x,{paths}))}catch(e){process.send(e.code)}};
    to('broken',['sub']);to('broken',['.']);to('absent',[]);to('absent',['sub','.']);to('dep',['sub']);
    to('./one',['sub','.']);to('./one',['sub','.']);to('../one',['sub','none']);to('/abs/no',['sub']);to('./none',['sub','none'])`,
  '/project/self/package.json':
    '{"name":"broken","exports":{".":"./main.js","./gone":"./gone.js"}}',
  '/project/self/main.js': '1',
  '/project/self/start.cjs':
    "for(const x of ['broken','broken/gone','broken/no'])try{require(x)}catch(e){process.send(e.code)}",
  '/project/mixed.cjs':
    "require('node:fs');(async()=>{await import('./one.js');require('node:fs')})()",
  '/project/again.cjs':
    "require('./one.js');(async()=>{await import('./one.js');delete require.cache[require.resolve('./one.js')];require('./one.js')})()",
  '/project/late.cjs':
    "process.env.WATCH_REPORT_DEPENDENCIES='';import('./b.mjs').then(()=>require('./one.js'))",
};
const ENTRIES = [
  'imports.cjs',
  'imports.mjs',
  'req.cjs',
  'esm.mjs',
  'cjsfromesm.mjs',
  'dyn.cjs',
  'miss.cjs',
  'missesm.mjs',
  'bad.cjs',
  'resolve.cjs',
  'reqesm.cjs',
  'ts.ts',
  'detected.js',
  'hooks.cjs',
  'own.cjs',
  'query.mjs',
  'create.mjs',
  'sub/start.cjs',
  'ex.cjs',
  'ex.mjs',
  'url.mjs',
  'slash.cjs',
  'badts.cjs',
  'badts.mjs',
  'badts2.mjs',
  'cache.mjs',
  'env.mjs',
  'late.cjs',
  'sub/twice.cjs',
  'lookup.cjs',
  'self/start.cjs',
  'mixed.cjs',
  'again.cjs',
];

export default {
  setup: { files: FILES },
  cwd: '/project',
  code: `
const { fork } = require('node:child_process');
const root = process.cwd();
module.exports = (async () => {
  for (const entry of ${JSON.stringify(ENTRIES)}) {
    console.log('--', entry);
    await new Promise((done) => {
      const child = fork('./' + entry, {
        env: { ...process.env, NODE_PATH: '', WATCH_REPORT_DEPENDENCIES: '1' },
        stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
      });
      child.stdout.on('data', (text) => console.log(String(text).trimEnd().replaceAll(root, '')));
      child.on('message', (message) => console.log(JSON.stringify(message).replaceAll(root, '')));
      child.on('close', (code) => done(console.log('exit', code)));
    });
  }
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: ENTRIES.length,
} satisfies ParityCase;
