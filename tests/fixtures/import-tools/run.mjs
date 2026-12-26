import { register, tsImport } from 'tsx/esm/api';
const tool = await tsImport('./tool.mts', import.meta.url);
console.log('tsImport', tool.default);
await import('./app.ts').catch((error) => console.log('before', error.code));
const unregister = register();
const app = await import('./app.ts?with');
console.log('register', app.said, JSON.stringify(app.read));
await unregister();
await import('./app.ts?after').catch((error) => console.log('after', error.code));
