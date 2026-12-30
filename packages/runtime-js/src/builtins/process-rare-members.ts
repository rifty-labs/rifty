import { lateMembers } from './node-members/index.ts';

/** What few programs read of `process`; `node-members/process-members.ts` has the functions. */
export const rareMembers = {
  /** Node's answer where nothing limits the process: no page can read a limit. */
  constrainedMemory: (): number => 2 ** 64,
  ...lateMembers(
    (all) => all.process,
    'availableMemory binding dlopen getActiveResourcesInfo ref resourceUsage threadCpuUsage unref',
  ),
};
