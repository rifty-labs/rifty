import assert from 'node:assert';

it('sees what --import prepared', () => assert.equal(globalThis.prepared, 'by --import'));
