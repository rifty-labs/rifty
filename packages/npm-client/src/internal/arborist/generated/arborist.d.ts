import type { ArboristModules } from '../arborist-types.ts';

/** npm's own modules over what the host gives them as `require`. */
declare const load: (require: (name: string) => unknown, process: object) => ArboristModules;
export default load;
