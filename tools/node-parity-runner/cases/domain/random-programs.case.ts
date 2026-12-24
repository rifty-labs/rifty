import { domainProgram } from './domain-programs.ts';
import { runPrograms } from './run-programs.ts';

// Seed 8: a domain without a handler, whose error ends the process.
export default runPrograms(
  Object.fromEntries([1, 2, 3, 4, 8].map((seed) => [`seed-${seed}.js`, domainProgram(seed, 60)])),
);
