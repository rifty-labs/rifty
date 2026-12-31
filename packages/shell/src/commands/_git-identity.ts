import { type GitDate, type GitIdentity, cleanIdent, type makeGit, parseDate } from '@riftydev/git';
import { dateNow } from '@riftydev/io/internal';

type Git = ReturnType<typeof makeGit>;

const DEFAULT_NAME = 'rifty';
const DEFAULT_EMAIL = 'rifty@localhost';

/** Who the environment says, else the configuration, and when: now, unless the environment has a date. */
async function identity(
  g: Git,
  env: Record<string, string>,
  who: 'author' | 'committer',
  given?: { name: string; email: string },
): Promise<GitIdentity> {
  const variable = `GIT_${who.toUpperCase()}`;
  const config = async (key: 'name' | 'email'): Promise<string | undefined> =>
    (await g.getConfig(`${who}.${key}`)) ?? (await g.getConfig(`user.${key}`));
  const told = given ?? {
    name: env[`${variable}_NAME`] ?? (await config('name')) ?? DEFAULT_NAME,
    email: env[`${variable}_EMAIL`] ?? (await config('email')) ?? DEFAULT_EMAIL,
  };
  const date = env[`${variable}_DATE`];
  const now = { timestamp: Math.floor(dateNow() / 1000), timezoneOffset: 0 };
  return { ...cleanIdent(told), ...(date ? parseDate(date) : now) };
}

/** `given`: from `--author`, in place of the environment's and the configuration's. */
export const authorFrom = (
  g: Git,
  env: Record<string, string>,
  given?: { name: string; email: string },
): Promise<GitIdentity> => identity(g, env, 'author', given);
export const committerFrom = (g: Git, env: Record<string, string>): Promise<GitIdentity> =>
  identity(g, env, 'committer');
export const bothFrom = async (g: Git, env: Record<string, string>) => ({
  author: await authorFrom(g, env),
  committer: await committerFrom(g, env),
});

/** git's default date: `Sun Sep 13 12:26:40 2020 +0000`. */
export function formatDate({ timestamp, timezoneOffset }: GitDate): string {
  const at = new Date((timestamp - timezoneOffset * 60) * 1000).toUTCString();
  const [, week, day, month, year, time] = /^(\w+), (\d+) (\w+) (\d+) ([\d:]+)/.exec(at) ?? [];
  const minutes = Math.abs(timezoneOffset);
  const two = (n: number): string => String(n).padStart(2, '0');
  const zone = `${timezoneOffset > 0 ? '-' : '+'}${two(Math.floor(minutes / 60))}${two(minutes % 60)}`;
  return `${week} ${month} ${Number(day)} ${time} ${year} ${zone}`;
}
