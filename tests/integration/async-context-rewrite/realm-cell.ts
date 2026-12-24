import {
  activateAsyncContext,
  asyncContext,
  runInFrame,
} from '../../../packages/io/src/util/async-context.ts';

// Bundled and run in each realm: the cell holds that realm's intrinsics.
Object.assign(globalThis, { realmCell: { activateAsyncContext, asyncContext, runInFrame } });
