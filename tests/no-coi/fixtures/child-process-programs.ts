import { signalChildDirectory } from '../../../tools/node-parity-runner/cases/fs/signal-child-directory-program.ts';

export const childProcessFiles: Readonly<Record<string, string>> = {
  'parent.cjs': `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
globalThis.parentOnly = 'parent';
const child = spawn(process.execPath, ['node_modules/helper/cli.cjs'], { env: { CHILD_VALUE: 'child' } });
let output = '';
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.stdout.on('data', chunk => {
  output += chunk;
  if (output === 'ready\\n') {
    fs.writeFileSync('shared.txt', 'parent-update');
    child.stdin.end('go');
  }
});
child.on('error', error => { throw error; });
child.on('close', code => {
  console.log(JSON.stringify({code, output, shared:fs.readFileSync('shared.txt','utf8'),
    parent:globalThis.parentOnly, child:typeof globalThis.childOnly,
    builtin:require('node:fs').childOnly === undefined}));
});
`,
  'shared.txt': 'initial',
  'node_modules/helper/cli.cjs': `#!/usr/bin/env node
const fs = require('node:fs');
const dependency = require('helper-dependency');
globalThis.childOnly = true;
fs.childOnly = true;
process.stderr.write('child-stderr\\n');
process.stdout.write('ready\\n');
let input = '';
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  console.log(JSON.stringify({parent:typeof globalThis.parentOnly, dependency,
    env:process.env.CHILD_VALUE, input, shared:fs.readFileSync('shared.txt','utf8')}));
  fs.writeFileSync('shared.txt', 'child-update');
});
`,
  'node_modules/helper-dependency/index.js': "module.exports = 'loaded-from-node_modules';",
  'esbuild.cjs': `
require('esbuild-wasm').transform('let x: number = 1', {loader:'ts'}).then(result => {
  process.stdout.write(result.code);
});
`,
  'errors.cjs': `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['node_modules/helper/errors.cjs']);
child.stdout.on('data', chunk => process.stdout.write(chunk));
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('close', code => console.log('close', code));
`,
  'node_modules/helper/errors.cjs': `#!/usr/bin/env node
const fs = require('node:fs');
try { fs.readFileSync('absent.txt'); } catch (error) { console.log(error.code); }
process.exitCode = 7;
`,
  'fs-signal.cjs': `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['node_modules/helper/fs-signal.cjs']);
child.stdout.on('data', chunk => process.stdout.write(chunk));
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('close', code => console.log('close', code));
`,
  'node_modules/helper/fs-signal.cjs': signalChildDirectory,
  'kill.cjs': `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['node_modules/helper/forever.cjs']);
child.stdout.on('data', chunk => { process.stdout.write(chunk); child.kill(); });
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('close', (code, signal) => console.log('closed', code, signal));
`,
  'node_modules/helper/forever.cjs': `#!/usr/bin/env node
setInterval(() => {}, 1000);
console.log('ready-to-kill');
`,
  'nested.cjs': `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['node_modules/helper/nested.cjs']);
child.stdout.on('data', chunk => process.stdout.write(chunk));
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('close', code => console.log('parent-close', code));
`,
  'node_modules/helper/nested.cjs': `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['node_modules/helper/leaf.cjs']);
let output = '';
child.stdout.on('data', chunk => { output += chunk; });
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('close', code => console.log(JSON.stringify({code, distinct:process.pid !== child.pid, parent:Number(output) === process.pid})));
`,
  'node_modules/helper/leaf.cjs': 'console.log(process.ppid);',
  'close-authority.cjs': `
const {spawn} = require('node:child_process');
const child = spawn(process.execPath,['node_modules/helper/empty.cjs']);
child.on('close',()=> {
  const ps = spawn('ps',['-A','-o','ppid,pid'],{env:{PATH:'/usr/bin:/bin'}});
  let output = '';
  ps.stdout.on('data',chunk=>{output+=chunk;});
  ps.on('close',()=>console.log('dead-visible',output.trim().split('\\n').some(line=>Number(line.trim().split(/\\s+/)[1])===child.pid)));
});
`,
  'node_modules/helper/empty.cjs': 'void 0;',
  'snapshot.cjs': `
const {spawn} = require('node:child_process');
const env = {CHILD_VALUE:'before'};
const args = ['node_modules/helper/snapshot.cjs','before'];
const child = spawn(process.execPath,args,{env});
args[1] = 'after'; env.CHILD_VALUE = 'after';
child.stdout.on('data',chunk=>process.stdout.write(chunk));
child.stderr.on('data',chunk=>process.stderr.write(chunk));
`,
  'node_modules/helper/snapshot.cjs':
    'console.log(JSON.stringify([process.env.CHILD_VALUE,process.argv[2]]));',
  'unref-pipes.cjs': `
const {spawn} = require('node:child_process');
const child = spawn(process.execPath, ['node_modules/helper/delayed.cjs']);
child.stdout.on('data',chunk=>process.stdout.write(chunk));
child.stderr.on('data',chunk=>process.stderr.write(chunk));
child.unref();
`,
  'node_modules/helper/delayed.cjs': "setTimeout(()=>console.log('pipe-keeps-parent'),60);",
  // A listening server and an open client connection hold their process: nothing else does here.
  'upgrade.cjs': `
const { createHash } = require('node:crypto');
const { fork } = require('node:child_process');
const http = require('node:http');
const [, , role, port] = process.argv;
const serve = listening => {
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.on('error', () => {}).on('end', () => socket.end()).resume();
    socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
    setTimeout(() => socket.write(Buffer.from([0x81, 2, 104, 105])), 700);
  });
  server.listen(role === 'server' ? 4513 : 4512, listening);
  return server;
};
const hear = (port, heard) => {
  const req = http.request({ port, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'AQIDBAUGBwgJCgsMDQ4PEA==' } });
  req.on('upgrade', (res, socket) => socket.on('data', data => { heard(data.subarray(2).toString()); socket.destroy(); }));
  req.on('error', error => console.log(error.code));
  req.end();
};
if (role === 'client') hear(port, text => console.log('client heard', text));
else if (role === 'server') serve(() => {
  process.send('up', () => process.disconnect());
  // Busy as its client comes.
  setTimeout(() => { for (const end = Date.now() + 1500; Date.now() < end;); }, 600);
});
else {
  const server = serve(() => {
    fork(__filename, ['client', 4512]).on('exit', code => {
      console.log('client exit', code);
      server.close();
      const child = fork(__filename, ['server']);
      child.on('message', () => setTimeout(() => hear(4513, text => {
        console.log('heard', text);
        child.on('exit', (code, signal) => console.log('server exit', code, signal)).kill();
      }), 900));
    });
  });
}
`,
  'fork.cjs': `
const { fork } = require('node:child_process');
const child = fork('node_modules/helper/fork.cjs', [], {silent:true});
child.stdout.on('data', chunk => process.stdout.write(chunk));
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('message', message => console.log(JSON.stringify(message)));
child.on('close', code => console.log('fork-close', code, child.connected));
child.send({ value:42 });
`,
  'node_modules/helper/fork.cjs': `
process.on('message', message => { process.send({value:message.value}); process.disconnect(); });
`,
  'disconnect.cjs': `
const child = require('node:child_process').fork('node_modules/helper/disconnect.cjs', [], {silent:true});
child.stdout.on('data', chunk => process.stdout.write(chunk));
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('close', code => console.log('fork-close', code, child.connected));
child.disconnect();
`,
  'send-disconnect.cjs': `
const child = require('node:child_process').fork('node_modules/helper/disconnect.cjs', [], {silent:true});
child.stdout.on('data', chunk => process.stdout.write(chunk));
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('close', code => console.log('fork-close', code, child.connected));
child.send({value:42});
child.disconnect();
`,
  'node_modules/helper/disconnect.cjs': `
process.on('message', message => console.log(JSON.stringify(message)));
process.on('exit', () => console.log('child-connected', process.connected));
`,
  'signal.cjs': `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['node_modules/helper/signal.cjs']);
child.stdout.on('data', chunk => { process.stdout.write(chunk); if(String(chunk).includes('ready')) child.kill('SIGUSR2'); });
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('close', code => console.log('signal-close', code));
`,
  'node_modules/helper/signal.cjs': `
const timer = setInterval(() => {}, 1000);
process.on('SIGUSR2', () => { clearInterval(timer); console.log('handled'); });
console.log('ready');
`,
  'process-kill.cjs': `
const { spawn } = require('node:child_process');
const reading = (run) => { try { return run(); } catch (error) { return error.code; } };
const start = (mode) => {
  const child = spawn(process.execPath, ['node_modules/helper/signalled.cjs', mode]);
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  return child;
};
const caught = start('caught');
caught.stdout.on('data', chunk => {
  process.stdout.write(chunk);
  if (!String(chunk).includes('ready')) return;
  console.log('alive', reading(() => process.kill(caught.pid, 0)));
  console.log('unknown', reading(() => process.kill(caught.pid, 'SIGNOPE')));
  console.log('ignored', reading(() => process.kill(caught.pid, 'SIGWINCH')));
  console.log('sent', reading(() => process.kill(caught.pid, 'SIGTERM')));
});
caught.on('close', (code, signal) => {
  console.log('caught closed', code, signal);
  console.log('gone', reading(() => process.kill(caught.pid, 0)));
  const plain = start('plain');
  plain.stdout.on('data', () => process.kill(plain.pid, 'SIGINT'));
  plain.on('close', (code, signal) => console.log('plain closed', code, signal));
});
`,
  'node_modules/helper/signalled.cjs': `
if (process.argv[2] === 'caught') {
  process.on('SIGTERM', (name, number) => { console.log('handler', name, number); process.exit(7); });
}
setInterval(() => {}, 1000);
console.log('ready');
`,
  // Three processes deep: the root knows only the realm nearest to it.
  'deep-signal.cjs': `
const { spawn } = require('node:child_process');
const run = signal => {
  const child = spawn(process.execPath, ['node_modules/helper/deep.cjs', '1']);
  let output = '';
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  child.stdout.on('data', chunk => {
    const sent = output.includes('\\n');
    output += chunk;
    if (!sent && output.includes('\\n')) console.log(signal, process.kill(Number.parseInt(output), signal));
  });
  child.on('close', (code, end) => {
    console.log(output.replace(/^[0-9]+/, 'pid').trim(), '| closed', code, end);
    if (signal !== 'SIGKILL') run(signal === 'SIGTERM' ? 'SIGHUP' : 'SIGKILL');
  });
};
run('SIGTERM');
`,
  // A process ends before its child: Node leaves an orphan to kill, rifty ends it too. The
  // program doing it is a child itself: the root hears of all three by one route.
  'ended-parent.cjs': `
const { spawn } = require('node:child_process');
const probe = (pid, signal) => { try { return process.kill(pid, signal); } catch (error) { return error.code; } };
const run = how => {
  const child = spawn(process.execPath, ['node_modules/helper/mid.cjs', how]);
  let output = '';
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  child.stdout.on('data', chunk => {
    output += chunk;
    if (how !== 'exit' && output.includes('\\n')) child.kill(how);
  });
  child.on('close', (code, signal) => {
    const orphan = Number.parseInt(output);
    probe(orphan, 'SIGKILL');
    setTimeout(() => {
      console.log(how, code, signal, probe(orphan, 0));
      if (how !== 'exit') run(how === 'SIGTERM' ? 'SIGKILL' : 'exit');
    }, 500);
  });
};
if (process.argv[2]) run('SIGTERM');
else spawn(process.execPath, [__filename, 'nested']).stdout.pipe(process.stdout);
`,
  'node_modules/helper/mid.cjs': `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, [require('node:path').join(__dirname, 'deep.cjs'), '3']);
child.stdout.once('data', chunk => {
  process.stdout.write(chunk);
  if (process.argv[2] === 'exit') process.exit(0);
});
`,
  'node_modules/helper/deep.cjs': `
const { spawn } = require('node:child_process');
const level = Number(process.argv[2]);
if (level === 3) {
  process.on('SIGTERM', () => { console.log('caught'); process.exit(8); });
  setInterval(() => {}, 1000);
  console.log(process.pid);
} else {
  const child = spawn(process.execPath, [__filename, String(level + 1)]);
  child.stdout.on('data', chunk => process.stdout.write(chunk));
  child.on('close', (code, signal) => console.log('level', level, 'saw', code, signal));
}
`,
  // A tick's error is its own process's, whatever else runs when the tick does.
  'tick-owner.cjs': `
const { exec, fork } = require('node:child_process');
const heard = [];
process.on('uncaughtException', error => heard.push(error.message));
const fail = why => process.nextTick(() => { throw new Error(why); });
const closed = child => new Promise(resolve => child.on('close', resolve));
const kid = mode => fork('node_modules/helper/ticks.cjs', [mode], { silent: true });
fail('before a child');
const busy = kid('busy');
busy.once('message', () => {
  fail('from a child event');
  setTimeout(() => fail('from a timer'), 5);
  (async () => { await null; fail('after an await'); })();
});
const shell = new Promise(resolve => exec('node -e "process.nextTick(() => { throw 1 })"', error => {
  fail('from an exec callback');
  setImmediate(resolve, error.code);
}));
(async () => {
  console.log(await closed(busy), await closed(kid('throw')), await closed(kid('listen')), await shell);
  console.log(heard.sort().join());
})();
`,
  'node_modules/helper/ticks.cjs': `
const mode = process.argv[2];
if (mode === 'listen') process.on('uncaughtException', () => process.exit(7));
if (mode !== 'busy') process.nextTick(() => { throw new Error(mode); });
else {
  process.send('up');
  let left = 40;
  const timer = setInterval(() => process.nextTick(() => { if (--left === 0) clearInterval(timer); }), 1);
}
`,
};
