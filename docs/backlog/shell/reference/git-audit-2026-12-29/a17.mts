// A17: GIT_CONFIG_COUNT/KEY/VALUE in the environment with a setting rifty does not take (core.autocrlf=input),
// core.hooksPath=.custom in the repository: what `git config --local core.hooksPath` answers.
// simple-git-hooks is not run here.
import { J, type Run, pair } from './h.mts';

const show = (x: Run) => J({ status: x.status, stdout: x.stdout, stderr: x.stderr });
const r = await pair('a17');
r.write('a', 'a\n');
await r.both(['add', '.']);
await r.both(['commit', '-qm', 'base']);
await r.both(['config', 'core.hooksPath', '.custom']);
const inherited = {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.autocrlf',
  GIT_CONFIG_VALUE_0: 'input',
};
const hooksPath = ['config', '--local', 'core.hooksPath'];
console.log(
  `nothing inherited, config --local core.hooksPath | git ${show(r.oracle(hooksPath, {}))} | rifty ${show(await r.rifty(hooksPath, {}))}`,
);
console.log(
  `core.autocrlf=input, config --local core.hooksPath | git ${show(r.oracle(hooksPath, inherited))} | rifty ${show(await r.rifty(hooksPath, inherited))}`,
);
console.log(
  `core.autocrlf=input, status --short | git ${show(r.oracle(['status', '--short'], inherited))} | rifty ${show(await r.rifty(['status', '--short'], inherited))}`,
);
const ok = {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.autocrlf',
  GIT_CONFIG_VALUE_0: 'false',
};
console.log(
  `core.autocrlf=false, config --local core.hooksPath | rifty ${show(await r.rifty(hooksPath, ok))}`,
);
const other = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'X' };
console.log(
  `user.name=X, config --local core.hooksPath | rifty ${show(await r.rifty(hooksPath, other))}`,
);
