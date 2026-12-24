import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import packuments from './packuments.json' with { type: 'json' };

const scenario = new URL('../../../registry-locks/bu-npm-real-project/', import.meta.url);
export const packageJson = readFileSync(new URL('package.json', scenario), 'utf8');

export const program = `import bcrypt from 'bcrypt';
import 'core-js/actual/object/group-by.js';
const hash = await bcrypt.hash('secret', 4);
console.log(hash.slice(0, 7), await bcrypt.compare('secret', hash), bcrypt.compareSync('no', hash));
console.log(JSON.stringify(Object.groupBy([1, 2, 3], (n) => (n % 2 ? 'odd' : 'even'))));
`;
/** What Node 24.16.0 prints for `program` after npm 11.21.3's install. */
export const printed = '$2b$04$ true false\n{"odd":[1,3],"even":[2]}\n';

/** Recorded packuments; tarballs stay the lane route's, which serves the committed locks' only. */
export async function routeRecordedPackuments(page: Page): Promise<void> {
  await page.context().route('**/npm-registry/**', (route) => {
    const { pathname } = new URL(route.request().url());
    const name = decodeURIComponent(pathname.replace(/^.*\/npm-registry\//, ''));
    const packument = (packuments as Record<string, object>)[name];
    return packument === undefined ? route.fallback() : route.fulfill({ json: packument });
  });
}
