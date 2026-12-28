import type { ParityCase } from '../../src/types.ts';

// What a program hears of its own `fork` under `node --watch`: the child has the watcher's
// `WATCH_REPORT_DEPENDENCIES` and names every module it asks for, to whoever is its parent.
const FILES = {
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
};
const ENTRIES = [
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
