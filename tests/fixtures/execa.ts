import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';

function project(scenario: string) {
  return {
    'package.json': readFileSync(
      new URL(`../registry-locks/${scenario}/package.json`, import.meta.url),
      'utf8',
    ),
    ...registryLockFile('package-lock.json', scenario),
  };
}

const cleanup = {
  ...project('bu-execa'),
  'run.mjs': `
    import { execa, $ } from 'execa';
    console.log(JSON.stringify([
      (await execa('echo')).stdout,
      (await execa('node', ['-e', 'console.log(1+1)'])).stdout,
      (await execa('node', ['-e', 'process.exit(7)'], { reject: false })).exitCode,
      (await $\`echo tag\`).stdout,
    ]));
  `,
};

const ipc = {
  'cancel.mjs': `
    import { getCancelSignal, sendMessage } from 'execa';
    const signal = await getCancelSignal();
    const timer = setInterval(() => {}, 1000);
    signal.addEventListener('abort', () => {
      console.log('aborted');
      clearInterval(timer);
    });
    await sendMessage('ready');
  `,
  'ipc.mjs': `
    import { sendMessage, getOneMessage } from 'execa';
    await sendMessage({ hi: 1 });
    console.log(await getOneMessage());
  `,
  'kid.mjs': "console.log('kid', process.argv[2], typeof process.send, process.connected)",
  'many.mjs': `
    import { sendMessage } from 'execa';
    await sendMessage(1);
    await sendMessage(2);
    process.exitCode = 7;
  `,
  'bare.cjs': 'process.exitCode = 0',
  'wait.cjs': 'setInterval(() => {}, 1000)',
  'main.mjs': `
    import { execaNode, execa } from 'execa';
    const log = value => console.log(JSON.stringify(value));
    const kid = await execaNode('kid.mjs', ['x']);
    log([kid.exitCode, kid.stdout]);

    const peer = execa('node', ['ipc.mjs'], { ipc: true });
    log(await peer.getOneMessage());
    await peer.sendMessage('bye');
    const reply = await peer;
    log([reply.exitCode, reply.stdout]);

    const many = execa('many.mjs', { node: true, reject: false });
    const messages = [];
    for await (const message of many.getEachMessage()) messages.push(message);
    log([messages, (await many).exitCode]);

    const bare = execaNode('bare.cjs', { reject: false });
    try { await bare.getOneMessage() } catch (error) { console.log(error.message) }
    const done = await bare;
    log([done.exitCode, done.failed, done.isTerminated, done.stdout]);

    const ok = await execa('node', ['kid.mjs', 'y'], {
      ipc: true, gracefulCancel: true, cancelSignal: new AbortController().signal,
    });
    log([ok.exitCode, ok.stdout]);

    for (const gracefulCancel of [true, false]) {
      const controller = new AbortController();
      const task = execaNode('cancel.mjs', {
        reject: false, gracefulCancel, cancelSignal: controller.signal,
      });
      console.log(await task.getOneMessage());
      controller.abort();
      const r = await task;
      log([r.isCanceled, r.isGracefullyCanceled, r.exitCode, r.signal, r.stdout]);
    }

    const late = await execaNode('wait.cjs', { reject: false, timeout: 100 });
    log([late.timedOut, late.signal]);

    const missing = await execa('missing', { ipc: true, reject: false });
    log([missing.failed, missing.code, missing.exitCode, missing.shortMessage]);
  `,
};

const output = `[0,"kid x function true"]
{"hi":1}
[0,"bye"]
[[1,2],7]
subprocess.getOneMessage() could not complete: the subprocess exited or disconnected.
[0,false,false,""]
[0,"kid y function true"]
ready
[true,true,0,null,"aborted"]
ready
[true,false,null,"SIGTERM",""]
[true,"SIGTERM"]
[true,"ENOENT",null,"Command failed with ENOENT: missing\\nspawn missing ENOENT"]
`;

export const scenarios = [
  {
    title: 'recognises stdin cleanup on child exit',
    files: cleanup,
    command: 'node run.mjs',
    stdout: '["","2",7,"tag"]\n',
  },
  ...['bu-execa', 'bu-execa10'].map((scenario) => {
    const files = project(scenario);
    const { dependencies } = JSON.parse(files['package.json']);
    return {
      title: `${dependencies.execa} Node IPC, exit, cancellation and timeout`,
      files: { ...files, ...ipc },
      command: 'node main.mjs',
      stdout: output,
    };
  }),
];
