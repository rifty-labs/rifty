const root = process.cwd().replaceAll('\\', '/');

/**
 * A request URL as the repo path the no-COI dev server serves it from; query dropped. Below the
 * checkout, so the checkout's own path never matches a pattern.
 */
export function repoPath(url: string): string {
  const path = decodeURIComponent(new URL(url).pathname);
  return path.startsWith(`/@fs${root}/`)
    ? path.slice(`/@fs${root}/`.length)
    : `apps/playground${path}`;
}
