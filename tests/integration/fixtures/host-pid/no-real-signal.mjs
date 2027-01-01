// OS exit of the host process, closed: each way from Node to a real signal is a stub that names the call
// on stderr and sends nothing, to any pid, its own too (host-pid-real.test.ts).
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
