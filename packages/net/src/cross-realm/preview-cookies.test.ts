/** What a browser test cannot wait for; the rest is compared with Chromium (`preview-cookie-rules.spec.ts`). */
import { afterEach, expect, it, vi } from 'vitest';
import { PreviewCookies, cookiesOf } from './preview-cookies.ts';

afterEach(() => void vi.useRealTimers());

// Chromium's `kLaxAllowUnsafeMaxAge`; setting the same value again does not make it younger.
it('a cookie without SameSite goes with a POST of another site for its first two minutes', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const cookies = new PreviewCookies();
  for (const line of ['new=1', 'lax=1; SameSite=Lax', 'none=1; SameSite=None; Secure'])
    cookies.set(line, '/');
  vi.advanceTimersByTime(119_000);
  cookies.set('new=1', '/');
  expect(cookies.get('/', 'cross-write')).toBe('new=1; none=1');
  vi.advanceTimersByTime(1_000);
  expect(cookies.get('/', 'cross-write')).toBe('none=1');
  expect(cookies.get('/', 'cross')).toBe('new=1; lax=1; none=1');
  cookies.set('new=2', '/');
  expect(cookies.get('/', 'cross-write')).toBe('none=1; new=2');
});

it('a project has one store', () => {
  const [one, other] = [{}, {}];
  cookiesOf(one).set('a=1', '/');
  expect([cookiesOf(one).get('/'), cookiesOf(other).get('/')]).toEqual(['a=1', '']);
});
