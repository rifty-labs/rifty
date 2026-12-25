/**
 * What the lazy QuickJS engine takes from eager code; the loader passes it in. The engine
 * imports no eager module itself: esbuild makes its chunk an entry of every build that reaches
 * the loader, the page's too, and moves what both import into the page's eager code.
 */

import { NotImplementedError, primordials } from '@riftydev/io';
import { proxyIdentity, runtimeProxy } from '../../internal/proxy-identity.ts';

export const membraneHost = { NotImplementedError, primordials, proxyIdentity, runtimeProxy };

export type MembraneHost = typeof membraneHost;
