/**
 * A server's list of refs, whole or refused. isomorphic-git takes one that breaks off, by a read
 * error too, for all the server has: `fetch --prune` then deletes what was in the rest.
 */
import type { GitHttpResponse, HttpClient } from 'isomorphic-git';

const ascii = new TextDecoder('latin1');

/**
 * Whether a list came to its flush-pkt, by gitprotocol-http and gitprotocol-v2: one ends the list, or
 * the capabilities; one more stands after a line `# service=`. Nothing for what is no pkt-lines.
 */
function isWhole(bytes: Uint8Array): boolean | undefined {
  let flushes = 1;
  for (let at = 0; at < bytes.length; ) {
    const digits = ascii.decode(bytes.subarray(at, at + 4));
    if (!/^[0-9a-f]{4}$/i.test(digits)) return at === 0 ? undefined : false;
    const length = Number.parseInt(digits, 16);
    if (length === 0 && --flushes === 0) return true;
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
  return bytes.length === 0 ? undefined : false;
}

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
      const bytes = await collect(response.body);
      const whole = isWhole(bytes);
      // What is no list to begin with isomorphic-git names, but for the answer to `ls-refs`.
      if (whole === false || (whole === undefined && sent !== undefined))
        throw new Error('expected flush after ref listing');
      return {
        ...response,
        body: (async function* () {
          yield bytes;
        })(),
      };
    },
  };
}
