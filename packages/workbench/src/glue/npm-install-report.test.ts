import { expect, it } from 'vitest';
import type { InstallStampPromotionResult } from './install-stamp-authority.ts';
import { installNotKeptReason } from './npm-install-report.ts';

const REFUSED = [
  { reason: 'guarded-scope-not-durable' },
  { reason: 'claim-not-durable' },
  { reason: 'identity-drift' },
  { reason: 'claim-replaced' },
  { reason: 'write-failed' },
  { reason: 'flush-failed' },
].map((row) => ({ status: 'refused', ...row }) as InstallStampPromotionResult & typeof row);

// An open leaves the tree that stands (ADR-0635, Corrections 2027-01-02): nothing re-installs it.
it.each(REFUSED)('npm install not kept, $reason: names npm install, promises no open', (result) => {
  const reason = installNotKeptReason(result, '/app');
  expect(reason).toContain('run npm install again');
  expect(reason).not.toContain('re-installs');
});

it.each(REFUSED)("an open's install not kept, $reason", (result) => {
  // Storage that refused the packages has no tree: there the next open does install.
  const isTreeLost = /^(guarded-scope-not-durable|flush-failed)$/.test(result.reason);
  expect(installNotKeptReason(result, '/app', 'open')).toContain(
    isTreeLost ? 'the next boot re-installs' : 'run npm install again',
  );
});
