import type { ParityCase } from '../../src/types.ts';
import isProxy from '../util/types-is-proxy-vm.case.ts';

/** `util.types.isProxy` over a context's own Proxies, on QuickJS. */
export default {
  code: `globalThis.__RIFTY_VM_ENGINE = 'quickjs';\n${isProxy.code}`,
} satisfies ParityCase;
