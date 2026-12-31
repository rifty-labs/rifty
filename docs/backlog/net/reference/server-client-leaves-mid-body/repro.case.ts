// pnpm -s test:parity repro docs/backlog/net/reference/server-client-leaves-mid-body
import { readFileSync } from 'node:fs';

export default {
  kind: 'http',
  code: readFileSync(new URL('program.cjs', import.meta.url), 'utf8'),
};
