/**
 * A server's list of refs, whole or refused. isomorphic-git takes one that breaks off, by a read
 * error too, for all the server has: `fetch --prune` then deletes what was in the rest.
 */
import type { GitHttpResponse, HttpClient } from 'isomorphic-git';

const ascii = new TextDecoder('latin1');

/**
 * Whether a list came to its flush-pkt, by gitprotocol-http and gitprotocol-v2: one ends the list, or
 * the capabilities; one more stands after a line `# service=`. The other packets without content have
 * no place in either: isomorphic-git ends the list there.
 */
function isWhole(bytes: Uint8Array): boolean {
  let flushes = 1;
  for (let at = 0; at < bytes.length; ) {
    const digits = ascii.decode(bytes.subarray(at, at + 4));
    if (!/^[0-9a-f]{4}$/i.test(digits)) return false;
    const length = Number.parseInt(digits, 16);
    // Only an answer without a ref begins with it, and that is all of it.
    if (length === 0 && at === 0) return bytes.length === 4;
    if (length === 0 && --flushes === 0) return true;
    if (length > 0 && length < 4) return false;
    const end = at + Math.max(length, 4);
    if (end > bytes.length) return false;
    const line = ascii.decode(bytes.subarray(at + 4, Math.min(end, at + 14)));
    if (at === 0 && line === '# service=') flushes = 2;
    if (line.startsWith('ERR ')) {
      const said = new TextDecoder().decode(bytes.subarray(at + 8, end)).trimEnd();
      throw new Error(`remote error: ${said}`);
    }
    at = end;
  }
  return false;
}

/** How the answer to `info/refs` begins. isomorphic-git names what begins otherwise. */
const ADVERTISES = /^[0-9a-f]{4}(# service=|version 2|ERR )|^0000/i;
/** An old server's empty repository, and the line newer ones have there: without it isomorphic-git asks on, by version 2. */
const EMPTY = /^[0-9a-f]{4}# service=[^\n]*\n0000(?=0000$)/i;
const NO_REFS = `003d${'0'.repeat(40)} capabilities^{}\0`;

async function collect(body: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return new Uint8Array(await new Blob(chunks as BlobPart[]).arrayBuffer());
}

export function refusesBrokenLists(http: HttpClient): HttpClient {
  return {
    async request({ body, ...request }): Promise<GitHttpResponse> {
      let listed = request.url.includes('/info/refs?service=');
      let sent = body;
      if (body !== undefined && request.url.endsWith('/git-upload-pack')) {
        const whole = await collect(body);
        listed = ascii.decode(whole.subarray(4, 19)) === 'command=ls-refs';
        // An array, as isomorphic-git itself gives it, whatever the type says.
        sent = [whole] as unknown as typeof body;
      }
      const response = await http.request({ ...request, ...(sent && { body: sent }) });
      if (!listed || response.statusCode !== 200 || !response.body) return response;
      let bytes = await collect(response.body);
      const start = ascii.decode(bytes.subarray(0, 99));
      if ((sent !== undefined || ADVERTISES.test(start)) && !isWhole(bytes))
        throw new Error('expected flush after ref listing');
      const [head] = EMPTY.exec(start) ?? [];
      if (head) bytes = new TextEncoder().encode(`${head}${NO_REFS}0000`);
      return {
        ...response,
        body: (async function* () {
          yield bytes;
        })(),
      };
    },
  };
}

/** Notes the names of the list a fetch reads: isomorphic-git tells of branches, and of tags where asked. */
export function tellsNames(http: HttpClient, names: Set<string>): HttpClient {
  return {
    async request(request): Promise<GitHttpResponse> {
      const response = await http.request(request);
      if (!request.url.includes('/info/refs?service=') || !response.body) return response;
      const bytes = await collect(response.body);
      names.clear();
      for (let at = 0; at < bytes.length; ) {
        const end =
          at + Math.max(Number.parseInt(ascii.decode(bytes.subarray(at, at + 4)), 16) || 0, 4);
        const line = new TextDecoder().decode(bytes.subarray(at + 4, end));
        const [, name] = /^[0-9a-f]{40} ([^\0\n]+)/.exec(line) ?? [];
        // `v1^{}`: what the tag above it leads to.
        if (name && !name.endsWith('^{}')) names.add(name);
        at = end;
      }
      return { ...response, body: [bytes] as unknown as typeof response.body };
    },
  };
}
