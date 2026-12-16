# Vite 7.3.6 at `/` — root layout control (ADR-0533)

[Run 6](vite-at-root-watcher-oracle-2026-10-16.md) observed restarts and root-file changes
without edits. Its container root listing wasn't recorded. On Linux x64 with Node 24.16.0,
Vite’s bundled Chokidar gave these results three times per layout without any edits.

```text
Root without links
[["unlinkDir","/"],["unlink","/vite.config.js"]]
Root with ignored symlink
[["unlinkDir","/"],["unlink","/vite.config.js"],["unlink","/index.html"],["unlink","/package-lock.json"],["unlink","/package.json"]]
```

Line numbers refer to `v7.js` below (upstream `dist/node/chunks/config.js`).

- Vite watches the root and config dependencies separately (25461–25466).
- Chokidar adds `basename('/')` (`''`) to the root's own children (13261–13268, 13770–13774).
  At scan end that entry is absent. Removing it recursively removes the children already
  registered (13209–13246, 14278–14300). Only the config was registered in the first layout.
- readdirp awaits a link's realpath and lstat before filtering (11083–11095, 11148–11163).
  With `sbin → src`, earlier files finish registering during that wait (13308–13332).
  Vite handles the config as a restart and the other files as changes (26029–26048).

Run from the repo root in Bash on Linux with unprivileged user namespaces.
The script uses the committed tarballs and changes only the symlink between runs.

```bash
set -euo pipefail
T=tests/integration/fixtures/registry/rollup-companions/packages
root=$(mktemp -d)
mkdir -p "$root/node_modules/picomatch" "$root/src"
cp "$(command -v node)" "$root/node"
ldd "$(command -v node)" | awk '$2=="=>" {print $3} $1~/^\// {print $1}' | xargs -r cp --parents -t "$root"
tar xzf "$T/picomatch-4.0.7.tgz" --strip-components=1 -C "$root/node_modules/picomatch"
tar xOf "$T/vite-7.3.6.tgz" package/dist/node/chunks/chunk.js >"$root/chunk.mjs"
tar xOf "$T/vite-7.3.6.tgz" package/dist/node/chunks/config.js >"$root/v7.js"
for f in index.html vite.config.js package.json package-lock.json; do echo '{}' >"$root/$f"; done
{
echo 'import {i as __require,t as __commonJSMin} from "./chunk.mjs";'
sed -n '10962,14366p' "$root/v7.js"
cat <<'JS'
const chokidar=require_chokidar()
const keep=/^\/(?:src(?:\/|$)|index\.html$|vite\.config\.js$|package(?:-lock)?\.json$)/
const run=async()=>{
 const events=[]
 const w=chokidar.watch(['/','/vite.config.js'],{ignoreInitial:true,ignorePermissionErrors:true,ignored:p=>p!=='/'&&!keep.test(p)})
 w.on('all',(e,p)=>events.push([e,p]))
 await new Promise(r=>setTimeout(r,250))
 await w.close()
 console.log(JSON.stringify(events))
}
for(let i=0;i<3;i++)await run()
JS
} >"$root/run.mjs"
echo 'Root without links'
unshare -Ur chroot "$root" /node /run.mjs
echo 'Root with ignored symlink'
ln -s src "$root/sbin"
unshare -Ur chroot "$root" /node /run.mjs
```
