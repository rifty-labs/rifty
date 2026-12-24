/**
 * The login of an address goes to a server once it asks for one, as from git: the first request is
 * sent without it, and again with it after a 401. So a public repository is read with an outdated
 * login, and a server that needs none never sees it.
 *
 * isomorphic-git puts the login into the headers of every request. Before a 401 the address is the
 * only place it can be from: `onAuth` is not asked earlier.
 *
 * To the page's own origin (a CORS proxy often stands there) the login goes at once: a browser
 * answers a 401 from there with a login window of its own, and the command waits for it.
 */
import type { GitHttp, GitHttpRequest } from './http-plugin.ts';

/** None in Node, which has no `location`. A worker made of a blob has its maker's. */
const ownOrigin = () => (globalThis as { location?: { origin?: string } }).location?.origin;

/** `http` for one command: what one address asked for is not another's. */
export function loginWhenAsked(http: GitHttp): GitHttp {
  let asked: string | undefined;
  return {
    async request(req: GitHttpRequest) {
      const { Authorization, ...headers } = req.headers ?? {};
      // Of the repository: two behind one proxy are two.
      const address = req.url.replace(/\/(info\/refs\?service=)?git-(upload|receive)-pack$/, '');
      if (address === asked || URL.parse(req.url)?.origin === ownOrigin()) return http.request(req);
      const answer = await http.request({ ...req, headers });
      // 203 is how Azure DevOps refuses, to isomorphic-git too.
      if (answer.statusCode !== 401 && answer.statusCode !== 203) return answer;
      asked = address;
      if (Authorization === undefined) return answer;
      // Read to its end: the connection is free again.
      for await (const _ of answer.body);
      // isomorphic-git gives the body as an array: it can be sent twice.
      return http.request(req);
    },
  };
}
