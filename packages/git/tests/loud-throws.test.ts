/**
 * Network-verb transport guards — the browser ceiling made LOUD. Smart-HTTP is
 * the ONLY supported git transport (ssh/git/ftp/... → NotImplementedError); a
 * cross-origin smart-HTTP target with no CORS proxy is unreachable in a browser
 * and throws a directed error BEFORE any network call. The CORS guard is INERT
 * in Node (no `globalThis.location`) so real-server integration tests proceed.
 *
 * All guards fire before the network, so these run over a real MemoryVfs with no
 * server. The "corsProxy present → guard passes" case injects an http plugin
 * whose request immediately rejects with a sentinel: observing that sentinel
 * proves the guard was cleared and the real isomorphic-git path was entered.
 */
import { inspect } from 'node:util';
import { NotImplementedError } from '@riftydev/io';
import { afterEach, describe, expect, it } from 'vitest';
import { mapGitNetworkError, withoutLogins } from '../src/errors.ts';
import { makeGit } from '../src/git.ts';
import { gitFsOf, memoryVfs } from './memory-fs.ts';

const g = globalThis as { location?: { origin?: string } };

async function freshGit(over: Parameters<typeof makeGit>[0] | Record<string, unknown> = {}) {
  const vfs = memoryVfs();
  await vfs.mkdir('/repo', { recursive: true });
  return makeGit({
    fs: gitFsOf(vfs),
    dir: '/repo',
    corsProxy: '',
    ...(over as object),
  });
}

describe('transport guard (clone)', () => {
  it('ssh:// → Not implemented: git.transport.ssh', async () => {
    const git = await freshGit();
    await expect(git.clone({ url: 'ssh://github.com/x/y.git' })).rejects.toThrow(
      /Not implemented: git\.transport\.ssh/,
    );
  });

  it('git:// → Not implemented: git.transport.git', async () => {
    const git = await freshGit();
    await expect(git.clone({ url: 'git://host/x' })).rejects.toThrow(
      /Not implemented: git\.transport\.git/,
    );
  });

  it('scp-like git@host:path → git.transport.ssh', async () => {
    const git = await freshGit();
    await expect(git.clone({ url: 'git@github.com:x/y.git' })).rejects.toThrow(
      /Not implemented: git\.transport\.ssh/,
    );
  });

  it('ftp:// → git.transport.ftp', async () => {
    const git = await freshGit();
    await expect(git.clone({ url: 'ftp://host/x' })).rejects.toThrow(
      /Not implemented: git\.transport\.ftp/,
    );
  });

  it('the rejection is a real NotImplementedError instance', async () => {
    const git = await freshGit();
    await expect(git.clone({ url: 'ssh://github.com/x/y.git' })).rejects.toBeInstanceOf(
      NotImplementedError,
    );
  });
});

describe('browser CORS guard (clone)', () => {
  const savedLocation = g.location;
  afterEach(() => {
    // Restore: undefined ⇒ guard inert (Node), matching the pre-test state.
    g.location = savedLocation;
  });

  it('cross-origin + no corsProxy → Not implemented: git.cors', async () => {
    g.location = { origin: 'https://app.example' };
    const git = await freshGit({ corsProxy: '' });
    for (const url of ['https://github.com/x/y.git', 'https://me:s3\\cret@github.com/x/y.git']) {
      await expect(git.clone({ url })).rejects.toThrow(/Not implemented: git\.cors/);
    }
  });

  it('corsProxy present → guard passes, real path entered (sentinel surfaces)', async () => {
    g.location = { origin: 'https://app.example' };
    const sentinel = new Error('SENTINEL_NET_BOUNDARY');
    // Inject an http plugin whose request rejects immediately: reaching it proves
    // the CORS guard was cleared (cross-origin + proxy present → reachable).
    const http = {
      request: () => Promise.reject(sentinel),
    } as unknown as Parameters<typeof makeGit>[0]['http'];
    const git = await freshGit({ http, corsProxy: 'https://proxy.example' });
    await expect(git.clone({ url: 'https://github.com/x/y.git' })).rejects.toThrow(
      /SENTINEL_NET_BOUNDARY/,
    );
  });

  it('same-origin + no corsProxy → guard passes (sentinel surfaces, not git.cors)', async () => {
    g.location = { origin: 'https://github.com' };
    const sentinel = new Error('SENTINEL_SAME_ORIGIN');
    const http = {
      request: () => Promise.reject(sentinel),
    } as unknown as Parameters<typeof makeGit>[0]['http'];
    const git = await freshGit({ http, corsProxy: '' });
    await expect(git.clone({ url: 'https://github.com/x/y.git' })).rejects.toThrow(
      /SENTINEL_SAME_ORIGIN/,
    );
  });
});

describe('mapGitNetworkError', () => {
  it('a shallow push error rethrows as a directed message (mentions shallow)', () => {
    const shallowErr = { code: 'GitPushError', message: 'shallow push not allowed' };
    expect(() => mapGitNetworkError(shallowErr)).toThrow(/shallow/i);
  });

  it('an error whose message mentions shallow is enriched (mentions push/shallow)', () => {
    const err = new Error('Cannot push from a shallow clone');
    let caught: unknown;
    try {
      mapGitNetworkError(err);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/shallow/i);
    expect((caught as Error).message).toMatch(/push/i);
  });

  it('a generic error rethrows unchanged (same instance, not swallowed)', () => {
    const generic = new Error('ECONNREFUSED 127.0.0.1:443');
    let caught: unknown;
    try {
      mapGitNetworkError(generic);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(generic);
  });

  it('never returns — always throws (never swallows)', () => {
    expect(() => mapGitNetworkError(new Error('anything'))).toThrow();
    expect(() => mapGitNetworkError('plain string')).toThrow();
  });
});

describe('mapGitNetworkError: the login in an address', () => {
  const ADDRESS = 'http://me:s3cret@host/x.git';
  const thrown = (error: unknown, addresses = [ADDRESS]): unknown => {
    try {
      return mapGitNetworkError(error, addresses);
    } catch (e) {
      return e;
    }
  };

  // Their `message` is a getter: an assignment throws.
  it.each(['AbortError', 'NetworkError'])('a %s of the host stays itself', (name) => {
    const plain = new DOMException('The operation was aborted.', name);
    expect(thrown(plain)).toBe(plain);
    expect(plain.message).toBe('The operation was aborted.');

    const naming = new DOMException(`no answer from ${ADDRESS}`, name);
    expect(thrown(naming)).toBe(naming);
    expect(naming).toMatchObject({ name, message: 'no answer from http://host/x.git' });
    expect(naming.stack).not.toContain('s3cret');
  });

  it('leaves a frozen error as it is', () => {
    const frozen = Object.freeze(new Error(`no answer from ${ADDRESS}`));
    expect(thrown(frozen)).toBe(frozen);
  });

  it('is gone from the causes too, and from what isomorphic-git adds', () => {
    const inner = Object.assign(new Error(ADDRESS), { data: { url: ADDRESS, count: 1 } });
    const outer = new Error('fetch failed', { cause: new Error('deeper', { cause: inner }) });
    (inner as Error).cause = outer;
    expect(thrown(outer)).toBe(outer);
    expect(inner.message).toBe('http://host/x.git');
    expect(inner.data).toEqual({ url: 'http://host/x.git', count: 1 });
    expect(inspect(outer, { depth: 9 })).not.toContain('s3cret');
    const text = new Error('fetch failed', { cause: ADDRESS });
    expect(thrown(text)).toMatchObject({ cause: 'http://host/x.git' });
  });

  it('is gone from what an error holds in lists and objects', () => {
    const data = { deep: [{ text: ADDRESS }] };
    const all = new AggregateError([Object.assign(new Error(ADDRESS), { data })], ADDRESS);
    expect(thrown(all)).toBe(all);
    expect(inspect(all, { depth: 9 })).not.toContain('s3cret');
    expect(data.deep).toEqual([{ text: 'http://host/x.git' }]);
  });

  it.each(['data', 'cause', 'stack'])('an error whose `%s` throws stays itself', (key) => {
    const get = () => {
      throw new Error('another');
    };
    const odd = Object.defineProperty(new Error('timeout'), key, { get });
    expect(thrown(odd)).toBe(odd);
  });

  it.each([
    ['a quote', 'http://me:s3"cret@host/x'],
    ['a space', 'http://me:s3 cret@host/x'],
    ['an @', 'http://me:s3@cret@host/x'],
    ['$&', 'http://me:s3$&cret@host/x'],
    ['no password', 'http://s3cret@host/x'],
  ])('goes with %s in it, as written and as `fetch` writes it', (_, address) => {
    const error = new Error(`no answer from ${address}, ${new URL(address).href}.`);
    thrown(error, [address]);
    expect(error.message).toBe('no answer from http://host/x, http://host/x.');
  });

  // Cut at the first `@`, it leaves `ss@host`.
  it('goes from an address alone, up to the last @', () => {
    const address = 'https://user:p@ss@host/repo.git';
    expect(withoutLogins(address, [address])).toBe('https://host/repo.git');
    expect(withoutLogins(`From ${address}`, [address])).toBe('From https://host/repo.git');
  });

  it('goes whole where another one begins it', () => {
    const error = new Error('of http://me@s3cret@host/x');
    thrown(error, ['http://me@other/', 'http://me@s3cret@host/x']);
    expect(error.message).toBe('of http://host/x');
  });

  it('goes in every address of the config, also of one that does not count', async () => {
    const vfs = memoryVfs();
    await vfs.mkdir('/repo', { recursive: true });
    const urls = ['url', 'url', 'pushurl', 'pushurl'].map((key, i) => ({
      key,
      url: `http://me:s3cret${i}@host${i}/x.git`,
    }));
    const text = `asked ${urls.map(({ url }) => url).join(' ')}`;
    const http = { request: () => Promise.reject(new Error(text)) };
    const git = makeGit({ fs: gitFsOf(vfs), dir: '/repo', corsProxy: '', http });
    await git.init();
    const lines = urls.map(({ key, url }) => `\t${key} = ${url}\n`).join('');
    await vfs.writeFile('/repo/.git/config', `[remote "origin"] # mine\n${lines}`);
    const shown =
      'asked http://host0/x.git http://host1/x.git http://host2/x.git http://host3/x.git';
    await expect(git.fetch()).rejects.toMatchObject({ message: shown });
  });

  it('leaves all else of a text', () => {
    const text = 'https://example.org,admin@example.org http://host?x=a@b http://host/a@b me@host';
    const error = new Error(text);
    thrown(error, ['http://host?x=a', 'http://host/a@b', 'https://example.org']);
    expect(error.message).toBe(text);
  });

  // isomorphic-git gets `%5C` and `%25` there, and names the address in the refusal of its scheme.
  it.each(['me:s3\\cret', 'me:s3%=cret'])(
    'goes with %s as isomorphic-git gets it',
    async (login) => {
      const git = await freshGit();
      await git.init();
      await git.addRemote('origin', `HTTP://${login}@host/x.git`);
      await expect(git.fetch()).rejects.toThrow('Git remote "HTTP://host/x.git" uses');
    },
  );

  it.each(['me:s3?cret', 'me:s3#cret', 'me:p@ss#cret', 'u\\v:p?cret', 'to?cret'])(
    'a bare `?` or `#` is refused before a request: %s',
    async (login) => {
      const asked: string[] = [];
      const request = ({ url }: { url: string }) => {
        asked.push(url);
        return Promise.reject(new Error('asked'));
      };
      const url = `http://${login}@host/x.git`;
      const git = await freshGit({ http: { request } });
      const author = { name: 'a', email: 'a', timestamp: 0, timezoneOffset: 0 };
      const failed = [await git.clone({ url }).catch((e: unknown) => e)];
      await git.init();
      await git.commit({ message: 'm', author });
      await git.addRemote('origin', url);
      for (const run of [
        () => git.lsRemote({ url }),
        () => git.fetch({ url }),
        () => git.pull({ url, author }),
        async () => git.push(await git.pushTarget({ repository: url })),
        () => git.fetch(),
        () => git.pull({ author }),
        async () => git.push(await git.pushTarget({ repository: 'origin', specs: ['HEAD'] })),
      ]) {
        failed.push(await run().catch((e: unknown) => e));
      }
      expect(failed.map((error) => (error as Error).message)).toEqual(
        failed.map(
          () => 'a `?` or a `#` in the login of an address must be written `%3F` or `%23`',
        ),
      );
      expect(asked).toEqual([]);
    },
  );

  // What git sends. isomorphic-git takes a bare `\` for `/`, and asks the host before it.
  it.each(
    [
      ['me:s3"cret', 'me:s3"cret'],
      ['me: s3 cret', 'me: s3 cret'],
      ['me:s3%5C%22cret', 'me:s3\\"cret'],
      ['me:s3\\cret', 'me:s3\\cret'],
      ['s3\\cret:x', 's3\\cret:x'],
      ['me:a\\b%zz%41', 'me:a\\b%zzA'],
      ['me:50%=x', 'me:50%=x'],
      ['me:a%;b', 'me:a%;b'],
    ].flatMap(([written = '', sent = '']) =>
      [
        'clone',
        'lsRemote',
        'fetch <url>',
        'pull <url>',
        'push <url>',
        'fetch',
        'pull',
        'push',
        'push to pushurl',
        'push to pushDefault',
        'fetch of a branch',
      ].map((verb) => [verb, written, sent] as [string, string, string]),
    ),
  )('%s asks the host of the address, as %s', async (verb, written, sent) => {
    const asked: unknown[] = [];
    const request = (req: { url: string; headers?: Record<string, string> }) => {
      const login = req.headers?.Authorization;
      asked.push([new URL(req.url).host, login]);
      if (login !== undefined) return Promise.reject(new Error('asked'));
      return Promise.resolve({ statusCode: 401, headers: {}, body: [] });
    };
    const git = await freshGit({ http: { request } });
    const url = `http://${written}@host/x.git`;
    const run = async (): Promise<unknown> => {
      if (verb === 'clone') return git.clone({ url });
      if (verb === 'lsRemote') return git.lsRemote({ url });
      const author = { name: 'a', email: 'a', timestamp: 0, timezoneOffset: 0 };
      await git.init();
      await git.commit({ message: 'm', author });
      if (verb === 'fetch <url>') return git.fetch({ url });
      if (verb === 'pull <url>') return git.pull({ url, author });
      if (verb === 'push <url>')
        return git.push(await git.pushTarget({ repository: url, specs: ['HEAD'] }));
      const other = verb === 'push to pushDefault' || verb === 'fetch of a branch';
      if (verb !== 'push to pushurl') await git.addRemote(other ? 'far' : 'origin', url);
      else {
        await git.addRemote('origin', 'http://other/x.git');
        await git.setConfig('remote.origin.pushurl', url);
      }
      if (other) await git.addRemote('origin', 'http://other/x.git');
      if (verb === 'push to pushDefault') await git.setConfig('remote.pushDefault', 'far');
      if (verb === 'fetch of a branch') {
        await git.setConfig(`branch.${await git.currentBranch()}.remote`, 'far');
      }
      if (verb.startsWith('fetch')) return git.fetch();
      if (verb === 'pull') return git.pull({ author });
      return git.push(await git.pushTarget({ specs: ['HEAD'] }));
    };
    await expect(run()).rejects.toThrow('asked');
    expect(asked).toEqual([
      ['host', undefined],
      ['host', `Basic ${btoa(sent)}`],
    ]);
  });

  // git takes the name before the `:` for a host to reach by ssh.
  it.each(['http:/', 'http:\\\\', 'http:/\\', 'http:'])(
    '%s without its two slashes asks no host',
    async (start) => {
      const asked: string[] = [];
      const request = ({ url }: { url: string }) => {
        asked.push(url);
        return Promise.reject(new Error('asked'));
      };
      const git = await freshGit({ http: { request } });
      const url = `${start}s3\\cret:x@host/x.git`;
      for (const failed of [
        await git.lsRemote({ url }).catch((e: unknown) => e),
        await git.clone({ url }).catch((e: unknown) => e),
      ]) {
        expect(failed).toBeInstanceOf(NotImplementedError);
        expect(inspect(failed)).not.toContain('cret');
      }
      expect(asked).toEqual([]);
    },
  );

  it('an interrupted request comes out of a fetch as the same object', async () => {
    const interrupted = new DOMException('The operation was aborted.', 'AbortError');
    const git = await freshGit({ http: { request: () => Promise.reject(interrupted) } });
    await git.init();
    const failed = await git.fetch({ url: ADDRESS }).catch((e: unknown) => e);
    expect(failed).toBe(interrupted);
  });
});
