/** The project's cookies in the preview follow Chromium's for a real Node server on `http://localhost`. */
import { isUtf8 } from 'node:buffer';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Page, expect, test } from '@playwright/test';
import { PreviewCookies } from '../../packages/net/src/cross-realm/preview-cookies.ts';

/** `date`: the server's clock. */
type Step = readonly [line: string, path?: string, by?: 'script' | '', date?: string];
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toUTCString();
const z = (length: number) => 'z'.repeat(length);

/** Each is a project of its own; steps go to `/a/b` unless they say where. */
const CASES: Readonly<Record<string, readonly Step[]>> = {
  pairs: [
    ['a=1'],
    ['b = 2 '],
    ['c="3 4"'],
    ['d=5=6'],
    ['e='],
    ['lone'],
    ['=nameless'],
    ['f\t=\t7'],
  ],
  nothing: [['='], [''], [' ; Path=/'], [';a=1']],
  'a tab inside': [
    ['a=1\t2'],
    ['b\tc=1'],
    ['d=1; Path=/a\tb'],
    ['e=1; x\ty'],
    ['f=1; x=1\t2'],
    ['g=1;\tPath\t=\t/\t;\tx\t'],
  ],
  'bytes, UTF-8': [['n=\u00c3\u00a9'], ['\u00c3\u00a9=1']],
  'bytes, not UTF-8': [['n=\u00c3\u00a9'], ['l=\u00e9'], ['\u00e9=1']],
  'the same name': [['a=1'], ['b=2'], ['a=3'], ['a=4; Path=/'], ['a=5; Path=/a/b/']],
  'the same value again': [['a=1'], ['b=2'], ['a=1; Max-Age=100']],
  'order of paths': [['r=1; Path=/'], ['s=2; Path=/a'], ['t=3; Path=/a/b'], ['u=4; Path=/a']],
  paths: [
    ['a=1; Path=/a/'],
    ['b=2; Path=/a/b/c'],
    ['c=3; Path=a'],
    ['d=4; Path='],
    ['e=5; Path'],
    ['f=6; Path="/"'],
    ['g=7; Path=/A'],
    ['h=8; path=/a; PATH=/'],
    ['i=9; Path=/; Path='],
    ['j=10', '/'],
    ['k=11', '/a/'],
    ['l=12; Path=/a%2Fb'],
  ],
  domains: [
    ['a=1; Domain=localhost'],
    ['b=2; Domain=.localhost'],
    ['c=3; Domain=LOCALHOST'],
    ['d=4; Domain='],
    ['e=5; Domain=other.test'],
    ['f=6; Domain=a.localhost'],
    ['g=7; Domain=..localhost'],
    ['h=8; Domain=localhost:80'],
    ['i=9; Domain=other.test; Domain=localhost'],
    ['j=10; Domain=localhost; Domain='],
    ['k=11; Domain=local'],
    ['l=12; Domain'],
    ['m=13; Domain=.'],
    ['n=14; Domain=127.0.0.1'],
  ],
  'domain or not, the same cookie': [['a=1; Path=/'], ['a=2; Path=/; Domain=localhost']],
  'expiry by date': [
    [`a=1; Expires=${day(1)}`],
    [`b=2; Expires=${day(-1)}`],
    ['c=3; Expires=never'],
    ['d=4; Expires=Thu, 01 Jan 1970 00:00:00 GMT'],
    ['e=5; Expires=Wed, 31-Dec-98 23:59:59 GMT'],
    ['f=6; Expires=Wed, 31-Dec-60 23:59:59 GMT'],
    ['g=7; Expires=31 dec 2098 1:2:3'],
    ['h=8; Expires=0'],
    ['i=9; Expires='],
    ['j=10; Expires=Sat Dec 05 2099 10:00:00 GMT+0100'],
    ['k=11; Expires=2099-12-05T10:00:00Z'],
    ['l=12; Expires=Mon, 31 Feb 2000 10:00:00 GMT'],
    ['m=13; Expires=Mon, 32 Jan 2000 10:00:00 GMT'],
    ['n=14; Expires=Mon, 01 Jan 2000 25:00:00 GMT'],
    ['o=15; Expires=Mon, 01 Jan 1600 10:00:00 GMT'],
    ['p=16; Expires=Fri, 01 Jan 2100 10:00:00 GMT'],
    [`q=17; Expires=${day(-1)}; Expires=${day(1)}`],
    [`r=18; Expires=${day(-1)}; Expires=never`],
    ['s=19; Expires=Mon, 01 Jan 2000 10:00 GMT'],
    ['t=20; Expires=Mon, 01 Jan 12000 10:00:00 GMT'],
  ],
  'expiry by age': [
    ['a=1; Max-Age=100'],
    ['b=2; Max-Age=0'],
    ['c=3; Max-Age=-1'],
    ['d=4; Max-Age=x'],
    ['e=5; Max-Age='],
    ['f=6; Max-Age="0"'],
    ['g=7; Max-Age=+0'],
    ['h=8; Max-Age=0.5'],
    ['i=9; Max-Age=99999999999999999999'],
    ['j=10; Max-Age=-99999999999999999999'],
    [`k=11; Max-Age=100; Expires=${day(-1)}`],
    [`l=12; Expires=${day(1)}; Max-Age=0`],
    ['m=13; Max-Age=0; Max-Age=100'],
    ['n=14; Max-Age=0; Max-Age=x'],
    ['o=15; Max-Age=-'],
    ['p=16; Max-Age=00'],
    [`q=17; Max-Age=x; Expires=${day(-1)}`],
    ['r=18; Max-Age=+100'],
    ['s=19; Max-Age= 0 '],
    [`t=20; Max-Age; Expires=${day(-1)}`],
  ],
  'removed by an old date': [['a=1'], ['b=2'], [`a=; Expires=${day(-1)}`], ['c=3'], ['a=4']],
  'removed only at its path': [['a=1; Path=/'], ['a=; Max-Age=0']],
  'secure and same-site': [
    ['a=1; Secure'],
    ['b=2; SameSite=None'],
    ['c=3; SameSite=None; Secure'],
    ['d=4; SameSite=Strict'],
    ['e=5; SameSite=Lax'],
    ['f=6; SameSite=what'],
    ['g=7; SameSite'],
    ['h=8; secure=no; samesite=none'],
    ['i=9; SameSite=None; SameSite=Lax'],
    ['j=10; Partitioned'],
    ['k=11; Partitioned; Secure; Path=/'],
    ['l=12; Partitioned; Secure; SameSite=None; Path=/'],
  ],
  'a plain one over a secure one': [['a=1; Secure'], ['a=2']],
  prefixes: [
    ['__Secure-a=1'],
    ['__Secure-b=2; Secure'],
    ['__Host-c=3; Secure; Path=/'],
    ['__Host-d=4; Secure'],
    ['__Host-e=5; Path=/'],
    ['__Host-f=6; Secure; Path=/; Domain=localhost'],
    ['__host-g=7; Path=/'],
    ['__Host-h=8; Secure; Path=/; Domain='],
    ['__Http-i=9; Secure'],
    ['__Http-j=10; Secure; HttpOnly'],
    ['__Host-Http-k=11; Secure; Path=/'],
    ['__Host-Http-l=12; Secure; Path=/; HttpOnly'],
    ['=__Host-m=13'],
    ['__Secure-n'],
    ['__Hostess=14'],
  ],
  'prefixes at the root': [
    ['__Host-a=1; Secure', '/set'],
    ['__Host-b=2; Secure; Path=x', '/set'],
    ['__Host-c=3; Secure; Path=', '/set'],
    ['__Host-Http-d=4; Secure; HttpOnly', '/set'],
    ['__Host-e=5; Secure; Path=/', '/set'],
    ['__HOST-HTTP-f=6; Secure; Path=/', '/set'],
    ['__Secure-Http-g=7; Secure', '/set'],
    ['__Http-Host-h=8; Secure; HttpOnly', '/set'],
  ],
  'nameless ones that read as another': [
    ['=a=1'],
    ['=a=b=c'],
    ['=__Host-a=1; Secure; Path=/'],
    ['__Secure-a; Secure'],
    ['__Host-a; Secure; Path=/'],
    ['__Http-a; Secure; HttpOnly'],
    ['=__Hosta'],
  ],
  'a tab in an attribute that does not count': [
    ['a=1; Path=/a; X=A\tB; X=C'],
    ['b=1; x\ty=1'],
    ['c=1;\tx\t=\t1\t'],
    ['d=1; x=\t\t'],
  ],
  'dates as Chromium reads them': [
    '01 Jan 2000foo 00:00:00',
    '01 Jan 2000f 00:00:00',
    '01 Jan 2000 00:00:00.000',
    '1st Jan 2000 00:00:00',
    '1s Jan 2000 00:00:00',
    '01/Jan/2000:00:00:00',
    '01-JAN-2000T00:00:00',
    '01-Jan-2000 0:0:0',
    '01 Jan 2000 0:0:00GMT',
    '001 Jan 2000 00:00:00',
    '01 Jan 099 00:00:00',
    '01 Jan 9 00:00:00',
    '01 Jan 0001 00:00:00',
    '2000 01 Jan 00:00:00',
    '01 Jan Feb 2000 00:00:00',
    'Janfoo 1 2000 00:00:00',
    'Ja 1 2000 00:00:00',
    '01 Jan 2000 00:00:60',
    '01 Jan 2000 24:00:00',
    '01 Jan 2000 x 00:00:00 01:01',
    '01 Jan 2000 1:2 00:00:00',
    '00 Jan 2000 00:00:00',
    '01 01 Jan 2000 00:00:00',
    '01 xJan 2000 00:00:00',
  ].map((date, i): Step => [`t${i}=1; Expires=${date}`]),
  'the clock of the server': [
    ['a=1; Expires=Thu, 02 Jan 2020 00:00:00 GMT', '/', '', 'Wed, 01 Jan 2020 00:00:00 GMT'],
    ['b=2; Expires=Thu, 02 Jan 2031 00:00:00 GMT', '/', '', 'Fri, 03 Jan 2031 00:00:00 GMT'],
    ['c=3; Max-Age=10', '/', '', 'Fri, 03 Jan 2031 00:00:00 GMT'],
    [`d=4; Expires=${day(-1)}`, '/', '', 'yesterday'],
  ],
  partitioned: [
    ['a=1; Secure; Path=/'],
    ['a=2; Secure; Path=/; Partitioned'],
    ['b=1; Secure; Path=/'],
    ['b=; Secure; Path=/; Partitioned; Max-Age=0'],
    ['c=1; Secure; Path=/; Partitioned'],
    ['c=2; Secure; Path=/; Partitioned'],
    ['c=; Path=/; Max-Age=0'],
  ],
  'too many beside a partitioned one': [
    ['s=1; Secure; Partitioned'],
    ...Array.from({ length: 180 }, (_, i): Step => [`n${i}=${i}`]),
  ],
  'too many partitioned': [
    ['s=1'],
    ...Array.from({ length: 182 }, (_, i): Step => [`n${i}=${i}; Secure; Partitioned`]),
  ],
  'partitioned, too large': Array.from(
    { length: 5 },
    (_, i): Step => [`n${i}=${z(3000)}; Secure; Partitioned`],
  ),
  'too many, by priority': [
    ['a=1; Priority=High'],
    ['b=1; Secure'],
    ...Array.from({ length: 40 }, (_, i): Step => [`l${i}=1; priority=LOW`]),
    ...Array.from(
      { length: 140 },
      (_, i): Step => [`n${i}=1; Priority=${i % 3 ? 'what' : 'medium'}`],
    ),
  ],
  'too many, all important': [
    ['a=1'],
    ...Array.from(
      { length: 190 },
      (_, i): Step => [`h${i}=1; Priority=High${i % 2 ? '; Secure' : ''}`],
    ),
  ],
  'http only': [
    ['a=1; HttpOnly'],
    ['b=2'],
    ['a=3', '/a/b', 'script'],
    ['b=4; HttpOnly', '/a/b', 'script'],
    ['c=5; HttpOnly', '/a/b', 'script'],
    ['a=; Max-Age=0', '/a/b', 'script'],
    ['b=6', '/a/b', 'script'],
    ['d=7; httponly=false'],
    ['a=8; Path=/', '/a/b', 'script'],
  ],
  'by script': [
    ['a=1', '/a/b', 'script'],
    ['b=2; Path=/', '/a/b', 'script'],
    ['c=3; Secure; SameSite=None', '/a/b', 'script'],
    ['d', '/a/b', 'script'],
    ['é=✓', '/a/b', 'script'],
    ['', '/a/b', 'script'],
    ['e=1; Max-Age=0', '/a/b', 'script'],
    ['f=1; Domain=other.test', '/a/b', 'script'],
    ['g=1\nh=2', '/a/b', 'script'],
    ['i=1\0j', '/a/b', 'script'],
    ['k=1\x01', '/a/b', 'script'],
  ],
  sizes: [
    [`a=${z(4095)}`],
    [`b=${z(4096)}`],
    [`${z(4095)}=1`],
    [`c=1; Path=/${z(1023)}`],
    [`d=2; Path=/${z(1024)}`],
    [`e=3; Domain=${z(1025)}`],
    [`f=${z(4000)}; Path=/; Expires=${day(1)}; Comment=${z(500)}`],
  ],
  'too many': [['first=1; Path=/'], ...Array.from({ length: 179 }, (_, i): Step => [`n${i}=${i}`])],
  'one more than that': [
    ['first=1; Path=/'],
    ...Array.from({ length: 181 }, (_, i): Step => [`n${i}=${i}`]),
  ],
  'too many, one secure': [
    ['first=1; Path=/; Secure'],
    ['second=1; Path=/'],
    ...Array.from({ length: 180 }, (_, i): Step => [`n${i}=${i}`]),
  ],
};
const READ_AT = ['/', '/a', '/a/b', '/a/b/c', '/ab', '/a/bc'];

let server: Server;
test.beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url as string, 'http://localhost');
    const lines = url.searchParams.getAll('set');
    if (lines.length > 0) response.setHeader('set-cookie', lines);
    const date = url.searchParams.get('date');
    if (date) response.setHeader('date', date);
    response.setHeader(
      'x-cookie',
      Buffer.from(request.headers.cookie ?? '', 'latin1').toString('hex'),
    );
    response.setHeader('content-type', 'text/html');
    // Bytes: with a string Node writes the head as UTF-8 too.
    response.end(Buffer.from('<!doctype html>'));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
test.afterAll(() => void server.close());

/** A header's bytes, and what `document.cookie` makes of them: nothing if one byte is not UTF-8. */
const bytes = (text: string) => Buffer.from(text, 'utf8').toString('latin1');
const text = (bytes: string) => {
  const buffer = Buffer.from(bytes, 'latin1');
  return isUtf8(buffer) ? buffer.toString() : '';
};

async function chromium(page: Page, origin: string, steps: readonly Step[]) {
  let at = '';
  for (const [line, path = '/a/b', by, date = ''] of steps) {
    if (by === 'script') {
      if (at !== path) await page.goto(`${origin}${path}`);
      at = path;
      await page.evaluate((line) => {
        document.cookie = line;
      }, line);
    } else {
      if (at === '') await page.goto(`${origin}/start/`);
      at ||= '/start/';
      await page.evaluate(
        ([path, line, date]) => fetch(`${path}?set=${line}&date=${date}`).then((r) => r.text()),
        [path, encodeURIComponent(line), encodeURIComponent(date)] as const,
      );
    }
  }
  const read: Record<string, { header: string; script: string }> = {};
  for (const path of READ_AT) {
    const answer = await page.goto(`${origin}${path}`);
    read[path] = {
      header: Buffer.from(answer?.headers()['x-cookie'] ?? '', 'hex').toString('latin1'),
      script: await page.evaluate(() => document.cookie),
    };
  }
  return read;
}

for (const [name, steps] of Object.entries(CASES))
  test(name, async ({ page }) => {
    const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
    const cookies = new PreviewCookies();
    for (const [line, path = '/a/b', by, date] of steps)
      cookies.set(by === 'script' ? bytes(line) : line, path, by === 'script', date);
    const read = Object.fromEntries(
      READ_AT.map((path) => [
        path,
        { header: cookies.get(path), script: text(cookies.get(path, 'script')) },
      ]),
    );
    expect(read).toEqual(await chromium(page, origin, steps));
  });
