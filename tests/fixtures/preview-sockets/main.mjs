// The server in a process of its own, started again when it ends: a dev server that restarts.
import { fork } from 'node:child_process';

const start = () => fork('server.mjs', [process.argv[2]]).on('exit', () => setTimeout(start, 500));
start();
