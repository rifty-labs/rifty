/** runtime-js reads `client-upgrade-file.ts` from `node-sockets.js`; the package's own tests take it from here. */
import { type NetAddresses, registerNetAddresses } from '@riftydev/io';
import { clientUpgrades } from './client-upgrade-file.ts';

/** The package alone has no list a value could be (`address-classes.ts`). */
const checkBlockList = (): void => {};

registerNetAddresses(() => ({ clientUpgrades, checkBlockList }) as unknown as NetAddresses);
