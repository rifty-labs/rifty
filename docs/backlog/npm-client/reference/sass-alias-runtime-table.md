# `"sass": "npm:sass-embedded@<v>"` alone in devDependencies: what a program gets

Node: npm 11.21.3, Node 24.16.0 (`sass-alias-runtime-node.mjs`); COI, no-COI: rifty (`sass-alias-runtime.spec.ts`). Real tarballs, package code runs.

## sass-embedded@1.75.0, npm install

| step | Node | COI | no-COI |
| --- | --- | --- | --- |
| install | exit 0 | exit 0; lock: npm's (integrity, resolved aside) | exit 0; lock: npm's (integrity, resolved aside) |
| require | ok | throws: Embedded Dart Sass couldn't find the embedded compiler executable. Please make sure the optional dependency sa… | throws: Embedded Dart Sass couldn't find the embedded compiler executable. Please make sure the optional dependency sa… |
| compile | ok | - | - |
| compileAsync | ok | - | - |
| npx sass in.scss | exit 0, output | exit 1, npx: Not implemented: shell.npx.acquire | exit 1, npx: Not implemented: shell.npx.acquire |
| node_modules/.bin/sass --version | exit 0, output | exit 127, node_modules/.bin/sass: No such file or directory | exit 127, node_modules/.bin/sass: No such file or directory |
| cause: a failed execFileSync as the CLI's catch sees it | execFileSync threw Error code undefined status 1 | execFileSync threw Error code undefined status 1 | execFileSync threw NotImplementedError code undefined status undefined |

## sass-embedded@1.75.0, npm ci on npm's lock

| step | Node | COI | no-COI |
| --- | --- | --- | --- |
| install | exit 0 | exit 0; lock: npm's (integrity, resolved aside) | exit 0; lock: npm's (integrity, resolved aside) |
| require | ok | throws: Embedded Dart Sass couldn't find the embedded compiler executable. Please make sure the optional dependency sa… | throws: Embedded Dart Sass couldn't find the embedded compiler executable. Please make sure the optional dependency sa… |
| compile | ok | - | - |
| compileAsync | ok | - | - |
| npx sass in.scss | exit 0, output | exit 1, npx: Not implemented: shell.npx.acquire | exit 1, npx: Not implemented: shell.npx.acquire |
| node_modules/.bin/sass --version | exit 0, output | exit 127, node_modules/.bin/sass: No such file or directory | exit 127, node_modules/.bin/sass: No such file or directory |
| cause: a failed execFileSync as the CLI's catch sees it | execFileSync threw Error code undefined status 1 | execFileSync threw Error code undefined status 1 | execFileSync threw NotImplementedError code undefined status undefined |

## sass-embedded@1.100.0, npm install

| step | Node | COI | no-COI |
| --- | --- | --- | --- |
| install | exit 0 | exit 0; lock: npm's (integrity, resolved aside) | exit 0; lock: npm's (integrity, resolved aside) |
| require | ok | ok | ok |
| compile | ok | compile threw NotImplementedError Not implemented: worker_threads.receiveMessageOnPort (it reads a port whose … | compile threw DOMException Failed to execute 'postMessage' on 'MessagePort': SharedArrayBuffer transfer requir… |
| compileAsync | ok | program ends, exit 1: Error: spawn /usr/local/bin/node ENOENT | program ends, exit 1: Error: spawn /usr/local/bin/node ENOENT |
| npx sass in.scss | exit 0, output | exit 1, Error: Cannot find module '/home/project/node_modules/sass/dist/lib/sass.js' { | exit 0, no output |
| node_modules/.bin/sass --version | exit 0, output | exit 1, Error: Cannot find module '/home/project/node_modules/sass/dist/lib/sass.js' { | exit 0, no output |
| cause: a failed execFileSync as the CLI's catch sees it | execFileSync threw Error code undefined status 1 | execFileSync threw Error code undefined status 1 | execFileSync threw NotImplementedError code undefined status undefined |

