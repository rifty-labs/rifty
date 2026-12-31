/**
 * Workbench and an SDK sandbox on one origin (packages/workbench/README.md §Persistence policy), both with
 * a server on one port: a preview's request is its own project's, as a request to localhost of another
 * machine is not this one's.
 */
import { createPortTable, endRun, realmRecord } from '@riftydev/io';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { bridgeCrossRealmPreview } from './preview-port.ts';
import { endWorkers, project, save, sawOf } from './preview-project.fixture.ts';

const TABLE = Symbol.for('rifty.host.port-table.v1');

// The page that holds Workbench has its table (`workbench-browser-owner-spawn.ts`).
beforeEach(() => createPortTable());
afterEach(async () => {
  await endWorkers();
  endRun();
  Reflect.deleteProperty(realmRecord, TABLE);
});

it("Workbench's preview reaches its own server alone, the SDK's on the same port hears nothing", async () => {
  const sdk = await project('SDK', 5333);
  const workbench = await project('WORKBENCH', 5333, { table: true });
  // Its own server answers late: another one that heard the request would answer first.
  expect(await save(bridgeCrossRealmPreview(5333), 5333, 'WORKBENCH')).toBe('200 from WORKBENCH');
  expect(await sawOf(workbench.worker)).toEqual(['POST /save demo']);
  expect(await sawOf(sdk.worker)).toEqual([]);
});

it("the SDK's preview reaches its own server alone, Workbench's on the same port hears nothing", async () => {
  const sdk = await project('SDK', 5335);
  const workbench = await project('WORKBENCH', 5335, { table: true });
  // `mountToolchainPreview`'s bridge: its Worker has no table, the page has one.
  const preview = bridgeCrossRealmPreview(5335, { table: false });
  expect(await save(preview, 5335, 'SDK')).toBe('200 from SDK');
  expect(await sawOf(sdk.worker)).toEqual(['POST /save demo']);
  expect(await sawOf(workbench.worker)).toEqual([]);
});
