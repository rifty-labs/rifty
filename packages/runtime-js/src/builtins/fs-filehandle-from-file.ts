import type { FileHandleBindings, FileHandles } from './node-members/file-handle.ts';
import { nodeMembers } from './node-members/index.ts';

/** Of `node-members.js`; the isolate guest, which needs the class at its start, has it in its bundle. */
export const fileHandlesOver = (bindings: FileHandleBindings): FileHandles =>
  nodeMembers().fileHandles(bindings);
