import { lateMembers, processReport } from './node-members/index.ts';

const members = {
  /** Node's answer where nothing limits the process: no page can read a limit. */
  constrainedMemory: (): number => 2 ** 64,
  ...lateMembers(
    'process',
    'availableMemory binding getActiveResourcesInfo ref resourceUsage threadCpuUsage unref',
  ),
};

/** What few programs read of `process`; `node-members/process-members.ts` has the functions. */
export function defineRareMembers(process: object): void {
  Object.assign(process, members);
  // Node's has no setter: an assignment changes nothing.
  Object.defineProperty(process, 'report', {
    get: processReport,
    enumerable: true,
    configurable: true,
  });
}
