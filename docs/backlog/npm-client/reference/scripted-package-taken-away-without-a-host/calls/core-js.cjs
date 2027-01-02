// biome-ignore lint/performance/noDelete: core-js has to find them absent
delete Array.prototype.at;
// biome-ignore lint/performance/noDelete: core-js has to find them absent
delete Object.groupBy;
if ([].at || Object.groupBy) throw new Error('not deleted');
require('core-js/actual/array/at');
require('core-js/actual/object/group-by');
const g = Object.groupBy([1, 2, 3], (n) => (n % 2 ? 'odd' : 'even'));
if ([1, 2, 3].at(-1) !== 3 || g.odd.length !== 2) throw new Error('wrong answer');
console.log('WORKS polyfills applied: at, groupBy');
