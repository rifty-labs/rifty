import { type UserConfig, version } from 'vite';

const config: UserConfig = { define: { __BUILT__: JSON.stringify(version) } };
export default config;
