import type { ParityCase } from '../../src/types.ts';
import { REPLACED } from './connect-replaced.ts';
import plain from './lookup-of-a-request.case.ts';

// A request over a socket with its own `lookup`, behind a `connect` of the program's own (ADR-0709): it goes as
// bytes, whose write calls back behind the server here (net/http-objects-stream-lifecycle), so that is told apart.
export default {
  ...plain,
  patchesSharedRealm: true,
  code:
    REPLACED +
    plain.code
      .replace('let out;', 'let out, written;')
      .replace('out = [];', 'out = []; written = [];')
      .replace("out.push('written ' +", "written.push('written ' +")
      .replace('console.log(name, out.join());', 'console.log(name, out.join(), written.join());'),
} satisfies ParityCase;
