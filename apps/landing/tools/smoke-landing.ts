import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type LandingKind = 'preview' | 'production';

export interface SmokeOptions {
  /** Preview only: how long a fresh alias may take to serve its first 200 (#986: a 500 seconds after deploy). */
  readonly limitMs: number;
  readonly pollMs: number;
}

/** A just-deployed alias may answer 500 before it serves: wait for the first 200, up to `limitMs`. */
async function firstOk(url: string, { limitMs, pollMs }: SmokeOptions): Promise<Response> {
  const deadline = Date.now() + limitMs;
  const red = (last: string) => new Error(`landing ${url} served no 200 in ${limitMs} ms: ${last}`);
  let last = 'no answer';
  for (;;) {
    // A request with no answer at the deadline is aborted; the timer stops at the answer (`finally`):
    // the limit bounds the wait for a 200, not the read of its body.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), Math.max(1, deadline - Date.now()));
    try {
      const response = await fetch(url, { signal: abort.signal });
      if (response.status === 200) return response;
      await response.body?.cancel();
      last = `status=${response.status}`;
    } catch (error) {
      if (abort.signal.aborted) throw red(`${last}, then a request pending at the limit`);
      last = String(error);
    } finally {
      clearTimeout(timer);
    }
    if (Date.now() + pollMs > deadline) throw red(last);
    await new Promise((done) => setTimeout(done, pollMs));
  }
}

/** The landing shell and its og image, as deployed: a preview carries noindex,nofollow, production none. */
export async function smokeLanding(
  url: string,
  kind: LandingKind,
  options: SmokeOptions,
): Promise<void> {
  // Production's site already served before the deploy: no wait, a non-2xx is red (no incident there).
  const shell = kind === 'preview' ? await firstOk(url, options) : await fetch(url);
  const html = await shell.text();
  const robotsHeader = shell.headers.get('x-robots-tag');
  const robots = robotsHeader?.split(',').map((token) => token.trim().toLowerCase()) ?? [];
  const robotsOk =
    kind === 'preview'
      ? robots.includes('noindex') && robots.includes('nofollow')
      : robotsHeader === null;
  if (!shell.ok || !html.includes('data-rifty-static-shell') || !robotsOk) {
    throw new Error(
      `landing ${kind} smoke failed: status=${shell.status} robots=${kind === 'preview' ? robots.join(',') : robotsHeader}`,
    );
  }

  const image = await fetch(new URL('/og-image.png', url));
  const bytes = Buffer.from(await image.arrayBuffer());
  if (
    !image.ok ||
    image.headers.get('content-type')?.split(';')[0] !== 'image/png' ||
    bytes.subarray(1, 4).toString('ascii') !== 'PNG'
  ) {
    throw new Error(`landing ${kind} image smoke failed: ${image.status}`);
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath === fileURLToPath(import.meta.url)) {
  const [url, kind] = process.argv.slice(2);
  if (!url || (kind !== 'preview' && kind !== 'production'))
    throw new Error('usage: smoke-landing.ts <url> preview|production');
  await smokeLanding(url, kind, { limitMs: 120_000, pollMs: 2_000 });
}
