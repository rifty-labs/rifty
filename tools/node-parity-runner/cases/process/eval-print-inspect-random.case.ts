import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';
import { RANDOM_INSPECT_PROGRAM } from '../util/inspect-random.ts';

/** `node -p` prints random values as Node. */
const sequential: readonly NodeCliEvalInvocation[] = [1, 2, 3].map((seed) => ({
  label: `seed ${seed}`,
  nodeArgv: [
    '-p',
    `${RANDOM_INSPECT_PROGRAM} const random = randomOf(${seed}); Array.from({ length: 90 }, () => random.value())`,
  ],
}));

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: sequential.length,
  nodeCliEval: { sequential },
};

export default c;
