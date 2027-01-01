// Preload of the host process: these four calls send no real signal, to any pid, its own too; each is named
// on stderr. This thread only; what else could send one: host-pid-real.test.ts.
import { ChildProcess } from 'node:child_process';
import { writeSync } from 'node:fs';

const stub =
  (name) =>
  (...args) => {
    writeSync(2, `real signal: ${name}(${args.map(String).join(', ')})\n`);
    return true;
  };
process.kill = stub('process.kill');
process._kill = stub('process._kill');
process._debugProcess = stub('process._debugProcess');
ChildProcess.prototype.kill = stub('ChildProcess.kill');
