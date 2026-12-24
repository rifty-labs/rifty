/**
 * `logs/refs/stash`, the list of stashes. git passes over a line that is not in its form, and when
 * it drops an entry it writes the log anew without such lines: the other stashes are gone.
 */
import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { FileSystem } from 'isomorphic-git/models';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
  readonly gitdir: string;
}

const pathOf = ({ gitdir }: Repo): string => joinPath(gitdir, 'logs/refs/stash');

const read = async (repo: Repo): Promise<string> =>
  String((await repo.fs.promises.readFile(pathOf(repo), 'utf8').catch(absentOnProbe)) || '');

/** A line of git's: no part holds what ends it. */
const lineOf = (oids: string, name: string, email: string, at: string, message: string): string =>
  `${oids} ${name.replace(/[<>\n]/g, '')} <${email.replace(/[<>\n]/g, '')}> ${at}\t${message.trim().replace(/\s+/g, ' ')}`;

/** isomorphic-git wrote these: no `<>` round the address, a message in several lines as it was. */
const FOREIGN = /^(\w{40} \w{40}) ([^\t\n]*) ([^ \t\n]*[^ \t\n>]|) (\d+ [+-]\d{4})\t(.*)$/gm;
const BROKEN = /\n(?!\w{40} \w{40} |$)/g;

/** Gives the entries rifty wrote before git's form. */
export async function mendStashLog(repo: Repo): Promise<void> {
  const text = await read(repo);
  const mended = text
    .replace(BROKEN, ' ')
    .replace(FOREIGN, (_, oids, name, email, at, message) =>
      lineOf(oids, name, email, at, message),
    );
  if (mended !== text) await new FileSystem(repo.fs).write(pathOf(repo), mended);
}

/** The commit `oid` as the newest stash. */
export async function logStash(repo: Repo, oid: string, message: string): Promise<void> {
  const { committer } = (await git.readCommit({ ...repo, oid })).commit;
  const { name, email, timestamp, timezoneOffset } = committer;
  const minutes = Math.abs(timezoneOffset);
  const zone = String(Math.floor(minutes / 60) * 100 + (minutes % 60)).padStart(4, '0');
  const text = await read(repo);
  const last = text.trimEnd().split('\n').at(-1)?.split(' ')[1] ?? '0'.repeat(40);
  const at = `${timestamp} ${timezoneOffset > 0 ? '-' : '+'}${zone}`;
  const line = lineOf(`${last} ${oid}`, name, email, at, message);
  await new FileSystem(repo.fs).write(pathOf(repo), `${text}${line}\n`);
}
