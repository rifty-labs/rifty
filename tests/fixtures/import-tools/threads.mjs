import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

for (let i = 0; i < 2; i++) await once(new Worker(new URL('./main.cts', import.meta.url)), 'exit');
