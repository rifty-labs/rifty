const n: number = 1;
console.log('typed', n, require.main === module);
import('./typed-common.ts').then((m) => console.log('imported', m.default));
