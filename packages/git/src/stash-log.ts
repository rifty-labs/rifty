import { NotImplementedError } from '@riftydev/io';
/**
 * `logs/refs/stash`, the list of stashes. git passes over a line that is not in its form, and when
 * it drops an entry it writes the log anew without such lines: the other stashes are gone. Where a
 * line does not name the stash before it, `git stash pop stash@{1}` takes another one.
 */
import { joinPath } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { FileSystem } from 'isomorphic-git/models';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import type { StashEntry } from './types.ts';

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
  `${oids} ${name.replace(/[<>\n]/g, '')} <${email.replace(/[<>\n]/g, '')}> ${at}\t${message.replace(/[ \t\n\r]+/g, ' ').replace(/^ | $/g, '')}`;

/** isomorphic-git wrote these: no `<>` round the address, a message in several lines as it was. */
const FOREIGN = /^(\w{40} \w{40}) ([^\t\n]*) ([^ \t\n]*[^ \t\n>]|) (\d+ [+-]\d{4})\t([^\n]*)$/gm;
const BROKEN = /\n(?!\w{40,} \w{40,} |$)/g;
const NONE = '0'.repeat(40);

/** Each entry names the one before it. */
const chained = (text: string): string => {
  let last = NONE;
  return text.replace(/^\w{40} (\w{40}) /gm, (_, oid) => {
    const oids = `${last} ${oid} `;
    last = oid;
    return oids;
  });
};

const write = (repo: Repo, text: string): Promise<void> =>
  new FileSystem(repo.fs).write(pathOf(repo), text);

const mended = (text: string): string =>
  chained(
    text
      .replace(BROKEN, ' ')
      .replace(FOREIGN, (_, oids, name, email, at, message) =>
        lineOf(oids, name, email, at, message),
      ),
  );

/** Gives the entries rifty wrote before git's form. */
export async function mendStashLog(repo: Repo): Promise<void> {
  const text = await read(repo);
  if (/^\w{64} /.test(text)) throw new NotImplementedError('git.object-format.sha256');
  if (mended(text) !== text) await write(repo, mended(text));
}

/** Writes nothing, as in git: the shell runs it outside the repository's turn. */
export async function listStashes(repo: Repo): Promise<StashEntry[]> {
  const line = /^\w+ (\w+) ([^\t\n]*) ?<([^\t\n]*)> (\d+) ([+-])(\d\d)(\d\d)(?:\t([^\n]*))?$/;
  const lines = mended(await read(repo))
    .split('\n')
    .filter(Boolean)
    .reverse();
  return lines.flatMap((text, index) => {
    const found = line.exec(text);
    // `pop stash@{1}` counts such a line, so the numbers do too.
    if (!found) return [];
    const [, oid = '', name = '', email = '', at, sign, hours, minutes, message = ''] = found;
    const offset = Number(hours) * 60 + Number(minutes);
    const timezoneOffset = sign === '+' && offset > 0 ? -offset : offset;
    const by = { name: name.trimEnd(), email, timestamp: Number(at), timezoneOffset };
    return [{ index, oid, message, by }];
  });
}

/** The commit `oid` as the newest stash. */
export async function logStash(repo: Repo, oid: string, message: string): Promise<void> {
  const { committer } = (await git.readCommit({ ...repo, oid })).commit;
  const { name, email, timestamp, timezoneOffset } = committer;
  const minutes = Math.abs(timezoneOffset);
  const zone = String(Math.floor(minutes / 60) * 100 + (minutes % 60)).padStart(4, '0');
  const text = await read(repo);
  const last = text.trimEnd().split('\n').at(-1)?.split(' ')[1] ?? NONE;
  if (last === oid) return;
  const at = `${timestamp} ${timezoneOffset > 0 ? '-' : '+'}${zone}`;
  const line = lineOf(`${last} ${oid}`, name, email, at, message);
  await write(repo, `${text}${line}\n`);
}

/** Drops the stash `index`, 0 the newest; isomorphic-git leaves the chain broken and a packed ref. */
export async function dropStash(repo: Repo, index: number): Promise<void> {
  const lines = (await read(repo)).split('\n').filter(Boolean);
  lines.splice(-1 - index, 1);
  const newest = lines.at(-1)?.split(' ')[1];
  if (!newest) return clearStashes(repo);
  await write(repo, chained(`${lines.join('\n')}\n`));
  await git.writeRef({ ...repo, ref: 'refs/stash', value: newest, force: true });
}

export async function clearStashes(repo: Repo): Promise<void> {
  await git.deleteRef({ ...repo, ref: 'refs/stash' });
  await new FileSystem(repo.fs).rm(pathOf(repo));
}
