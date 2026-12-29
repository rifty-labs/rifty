/**
 * [fault: concurrent-same-key] Two projects on one origin serve one port. Workbench's server computes and
 * dies before it hears the preview's request: the request ends loud, the SDK's idle server on that port
 * never takes it.
 */
import { createPortTable, endRun, realmRecord } from '@riftydev/io';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { bridgeCrossRealmPreview } from './preview-port.ts';
import { endWorkers, project, save, sawOf } from './preview-project.fixture.ts';

const TABLE = Symbol.for('rifty.host.port-table.v1');

beforeEach(() => createPortTable());
afterEach(async () => {
  await endWorkers();
  endRun();
  Reflect.deleteProperty(realmRecord, TABLE);
});

it("a request whose server dies before it hears it is reset, never another project's", async () => {
  const sdk = await project('SDK', 5336);
  const workbench = await project('WORKBENCH', 5336, { table: true, busy: true });
  const answer = save(bridgeCrossRealmPreview(5336), 5336);
  // Its starter marks its run dead as it ends it.
  setTimeout(() => {
    void workbench.worker.terminate();
    endRun(workbench.run);
  }, 300);
  expect(await answer).toMatch(/^502 /);
  expect(await sawOf(sdk.worker)).toEqual([]);
});
