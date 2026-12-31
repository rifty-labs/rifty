/** Tests: processes of two projects on one origin, each with a server on one port. */
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { portTableForWorker } from '@riftydev/io';
import { expect } from 'vitest';
import type { bridgeCrossRealmPreview } from './preview-port.ts';

const workers: Worker[] = [];

/** A project's process with a server on `port`; with the page's table: Workbench's. */
export async function project(
  name: string,
  port: number,
  { table = false, busy = false } = {},
): Promise<{ worker: Worker; run: number | undefined }> {
  const shared = table ? portTableForWorker() : undefined;
  const worker = new Worker(new URL('./project-server.fixture.mjs', import.meta.url), {
    workerData: { name, port, table: shared, busy },
    execArgv: ['--experimental-transform-types', '--disable-warning=ExperimentalWarning'],
  });
  workers.push(worker);
  const [said] = await once(worker, 'message');
  expect(said).toBe('listening');
  return { worker, run: shared?.run };
}

/** What its server read. */
export async function sawOf(worker: Worker): Promise<string[]> {
  worker.postMessage('saw');
  const [saw] = await once(worker, 'message');
  return saw as string[];
}

/** A `POST` of the preview, as the service worker hands it to a bridge. */
export async function save(
  preview: ReturnType<typeof bridgeCrossRealmPreview>,
  port: number,
  slow = '',
): Promise<string> {
  const response = await preview.dispatchStruct({
    url: `http://localhost:${port}/save`,
    method: 'POST',
    headers: { 'content-type': 'text/plain', 'x-slow': slow },
    body: new TextEncoder().encode('demo'),
  });
  return `${response.status} ${await response.text()}`;
}

/** Node 24.16 grants a dead thread's lock only at the next lock request, of any name. */
export async function endWorkers(): Promise<void> {
  await Promise.all(workers.splice(0).map((worker) => worker.terminate()));
  await navigator.locks.request('next', () => {});
}
