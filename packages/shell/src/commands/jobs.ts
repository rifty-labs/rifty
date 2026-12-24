import type { ShellCommand } from '../types.ts';

export interface ShellJobListItem {
  readonly id: number;
  readonly command: string;
  readonly status: 'Running' | 'Done' | `Exit ${number}`;
}

export const formatJob = ({ id, status, command }: Partial<ShellJobListItem>): string =>
  `[${id}] ${status} ${command}\n`;

export function jobs(listJobs: () => readonly ShellJobListItem[]): ShellCommand {
  return async (_args, ctx) => {
    for (const job of listJobs()) {
      ctx.stdout.write(formatJob(job));
    }
    return 0;
  };
}
