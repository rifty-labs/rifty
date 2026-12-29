/** What `nyc.spec.ts` of both tiers run. A process id names nothing here, and the lines of one test are in order. */
export const NYC = 'npx nyc --reporter=text --reporter=lcovonly';
const TOTALS = 'cat coverage/lcov.info';
export const ASYNC_LINES = [
  `${NYC} node async.cjs`,
  TOTALS,
  `${NYC} npm test`,
  TOTALS,
  'node npm.cjs',
  'npx nyc --check-coverage --functions 100 node async.cjs',
];
export const SYNC_LINES = [`${NYC} node sync.cjs`, TOTALS];
