import { spawnSync } from 'node:child_process';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const cases = [
  'a=(outer a); (a[0]=inner; a+=(child); unset "a[1]"; echo "${a[*]}"); echo "${a[*]}"',
  'a=([9]=last [2]=first); unset "a[9]"; a+=(tail); echo "${!a[*]}|${a[-1]}"',
  'a=(before); a+=(after "${#a[@]}" "${a[-1]}"); echo "${a[*]}"',
  'a=(before); f(){ local a=(local); ((a[1]++)); a+=(extra); echo "${a[*]}"; }; f; echo "${a[*]}"',
  'a=(0 1); ((a[1]++)); a[1]+=end; a+=([4]=four [1]+=more); echo "${a[*]}"',
  'echo ${#a[@]} ${#a[0]}; echo $((a[1] + 1)); echo $((a[1]=2))',
  'for ((i=a[0]; i<1; i++)); do :; done; for ((i=0; i<0; a[0]++)); do :; done',
  'echo ${x:a[0]:1} ${x:0:a[0]}',
  'a=(2 4); i=1; echo "$((a[0] + a[i]))"; ((a[i]++)); [[ a[0] -eq 2 ]] && echo "${a[*]}"',
  'a=(1 2); echo $((++a[1])) $((a[0]+=9)); ((a[2]=a[0]+a[1])); echo "${a[*]}"',
  'a=(3 5); i=0; echo $((a[i++]++)) $i; (( 0 && a[i++]++ )); echo "$i:${a[*]}"',
  'a=(1 2); b=(1 0); echo $((a[b[1]]+1)) "${a[b[0]]}"',
  'a=(1 2); for ((i=a[0];i<=a[1];i++)); do echo $i; done; x=abcd; echo "${x:a[0]:a[1]}"',
  'set -e; [[ no = yes ]]; echo leaked',
  'set -e; if [[ -f missing ]]; then echo missing; fi; echo kept',
  'set -x; a=(ab cd); a+=(ef); [[ "${a[0]}" == a* && ! -v nope ]] && echo yes',
  'set -x; [[ abc =~ ^(a)(b)c$ ]] && echo "${BASH_REMATCH[*]}"',
  '[[ (foo =~ (f)(oo)) ]] && echo "${BASH_REMATCH[*]}"',
  '[[ -o braceexpand && ! -R x && ! -N missing ]] && echo defaults',
  '[[ abcbcd == a+(b|c)@(d|e) && abc != !(a*) ]] && echo yes',
  '[[ foobar == @(bar|foo)?(x)*(ba|r) ]] && echo yes',
  'a=(a b); a[1 + 1]=c; echo "${a[*]}"',
  'a=(one two three); i=1; unset "a[i]"; echo "${a[@]}"',
  '[[ aaa =~ ^(a|aa)(a?)$ ]] && echo "${BASH_REMATCH[*]}"',
  '[[ abc =~ (b)(z)? ]] && echo "${#BASH_REMATCH[*]}:${BASH_REMATCH[*]}"',
  'echo "$OSTYPE"; [[ "$OSTYPE" == "linux"* && "$OSTYPE" != "darwin"* ]] && echo yes',
  '[[ -n x && ( ! -z "" || -d . ) && ! -f . ]] && echo yes',
  '[[ 12 < 2 && ab > aa && 2+1 -gt 2 && 2 -le 2 ]] && echo yes',
  '[[ -z $(printf "  ") || -n "$(echo two words)" ]] && echo yes',
  '[[ x || $(echo bad >&2) ]] && echo ok; [[ "" && $(echo bad >&2) ]]; echo $?',
  'x="a b"; p="a*"; [[ $x = $p ]] && echo glob; [[ $x != "$p" ]] && echo literal',
  '[[ "foo/bar" =~ ^(foo|bar)/(.*)$ ]] && printf "<%s>" "${BASH_REMATCH[@]}"',
  '[[ abc =~ (a|ab)(c)? ]] && echo "${BASH_REMATCH[0]}|${BASH_REMATCH[1]}|${BASH_REMATCH[2]}"; [[ abc =~ xyz ]]; echo "$?:${#BASH_REMATCH[@]}"',
  're="^([[:alpha:]]+)-([0-9]+)$"; [[ core-123 =~ $re ]] && echo "${BASH_REMATCH[2]}"',
  '[[ x =~ "." ]]; echo $?; [[ 123 =~ ^[0-9]+$ ]] && echo digits',
  'a=(one "two words" "" three); a+=("four" five); printf "<%s>" "$a" "${#a[@]}" "${a[@]}"',
  'a=(a b c d); echo "${a[@]:1:2}" "${a[-1]}" "${#a[0]}"; unset "a[1]"; printf "<%s>" "${!a[@]}" "${a[@]:1:2}"',
  'a=([2]=foo [7]="seven words"); i=3; a[i+1]=four; a[2]+=bar; a+=(last); echo "${!a[*]}"; printf "<%s>" "${a[@]}"',
  'a=(first second); [[ -v a && -v a[1] && ! -v a[2] ]] && echo Y; unset "a[0]"; [[ -v a[@] ]] && echo "${!a[*]}"',
  'a=( $(printf "one two\\n") ); for x in "${a[@]}"; do echo "$x"; done; a=(); echo "${#a[*]}"',
  'set -u; a=(); printf "<%s>" start ${a[@]+"${a[@]}"} end; a+=("a b"); printf "<%s>" ${a[@]+"${a[@]}"}',
  'set -- "ab cd" "" ef; a=("$@"); IFS=:; echo "${a[*]}"; printf "[%s]" "${a[@]}"',
  'a=(top); f(){ local a=(inner two); (a+=(sub); echo "${a[*]}"); echo "${a[*]}"; }; f; echo "${a[*]}"',
  'declare -a a; a+=(one two); declare -a b=("foo bar" baz); echo "${a[*]}|${b[0]}"',
  'IFS=: read -ra parts <<< "one:two words::end"; printf "<%s>" "${parts[@]}"',
  'RANDOM=42; a=(a b c); echo "${a[$RANDOM % ${#a[@]}]}"',
  'x=a:b:c; IFS=: a=($x); printf "<%s>" "${a[@]}"',
  'a=(1 2 3); a[${#a[@]}]=4; a[4]="run ${a[*]}"; a[5]="x[@]"; printf "<%s>" "${a[@]}"',
  'set -u; a=([3]=x); ((a[0]++)); ((a[b[0]=1] += 2)); [[ a[2] -eq 0 ]] && echo "${a[*]}"',
  "a=(1 2 3 4); i=1; unset 'a[${#a[@]}-1]' 'a[$i]'; echo \"${a[*]}\"; [[ -v 'a[$((i+1))]' ]] && echo kept",
  'a=([2 + 1]="PPID x" $(echo 7) [4 + 1]=y); a[1 + 1]=z; echo "${!a[*]}|${a[*]}"; echo $(b[0 + 1]=q; echo ${b[1]}) a[1 + 2]=x',
  'echo a[1 && echo b]=foo; for i in 1 2; do echo a[i | cat; echo x]=1; done',
  'a=(); for ((k=0;k<20000;k++)); do a[k]=$k; done; for ((i=0;i<${#a[@]};i++)); do :; done; echo $i',
];
function shell() {
  const fileSystem = new MemoryFsSync();
  fileSystem.loadFixture({ '/work/file': '' });
  return {
    fileSystem,
    sh: new Shell({ cwd: '/work', fileSystem, env: { PATH: '/bin:/usr/bin' } }),
  };
}
it.runIf(process.platform === 'linux').each(cases)('bash 5: %s', async (line) => {
  const r = spawnSync('/bin/bash', ['-c', line], {
    encoding: 'utf8',
    env: { PATH: '/bin:/usr/bin' },
  });
  for (const cmd of [line, `bash -c '${line.replaceAll("'", "'\\''")}'`]) {
    const { sh } = shell();
    const { stdout, stderr, exitCode } = await sh.run(cmd);
    expect({ stdout, stderr, exitCode }).toEqual({
      stdout: r.stdout,
      stderr: r.stderr,
      exitCode: r.status,
    });
  }
});
it.each(['declare -A index', 'mapfile -t names', 'a=( <(echo unsafe) )'])(
  'checks %s before any action',
  async (text) => {
    const { sh, fileSystem } = shell();
    const result = await sh.run(`bash -c 'echo bad > made; if false; then ${text}; fi'`);
    expect(result.stderr).toContain('Not implemented: shell.');
    expect(fileSystem.existsSync('/work/made')).toBe(false);
  },
);
it
  .runIf(process.platform === 'linux')
  .each([
    'set -u; a=(); echo $((a[3])); declare -a b; echo $((b[0])); echo never',
    'set -u; a=(1 2); unset "a[i]"; echo never',
  ])('bash 5, an error that ends the program: %s', async (line) => {
  const env = { PATH: '/bin:/usr/bin' };
  const r = spawnSync('/bin/bash', ['-c', line], { argv0: 'bash', encoding: 'utf8', env });
  const { stdout, stderr, exitCode } = await shell().sh.run(`bash -c '${line}'`);
  expect([exitCode, stdout, stderr]).toEqual([r.status, r.stdout, r.stderr]);
});
// bash 5.3.9's answers, written out: 5.2 says it without `arithmetic`.
it.each([
  ['x y', 'x y: arithmetic syntax error in expression (error token is "y")'],
  // bash names the token too.
  ['1)) x ((2', '1)) x ((2: arithmetic syntax error in expression'],
])('unset "a[%s]" ends the program', async (subscript, words) => {
  const line = `a=(1 2); unset "a[${subscript}]"; echo never`;
  const { stdout, stderr, exitCode } = await shell().sh.run(`bash -c '${line}'`);
  expect([exitCode, stdout, stderr]).toEqual([1, '', `bash: line 1: ${words}\n`]);
});
it.runIf(process.platform === 'linux')('sh: `declare` is a name like any other', async () => {
  const line = `declare() { printf '<%s>' "$@"; }; x='a b'; declare v=$x v=~`;
  const real = spawnSync('/bin/dash', ['-c', line], { encoding: 'utf8', env: { HOME: '/h' } });
  const sh = new Shell({ fileSystem: new MemoryFsSync(), env: { HOME: '/h' }, shName: 'sh' });
  expect(real.stdout).toBe('<v=a><b><v=~>');
  expect((await sh.run(line)).stdout).toBe(real.stdout);
});
it.each(['a[PPID]=x', 'a["PPID"]=x', 'a=([PPID]=x)'])(
  '%s is refused before any action',
  async (text) => {
    const { sh, fileSystem } = shell();
    const { stderr } = await sh.run(`bash -c 'echo bad > made; ${text}'`);
    expect(stderr).toContain('Not implemented: shell.special-parameter');
    expect(fileSystem.existsSync('/work/made')).toBe(false);
  },
);
it('[[ -N ]] refuses by name: a read leaves no time here', async () => {
  const { stderr } = await shell().sh.run("bash -c '[[ -N file ]] && echo unread'");
  expect(stderr).toContain('Not implemented: shell.test (-N');
});
