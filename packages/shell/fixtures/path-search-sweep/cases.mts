/**
 * Rows of the PATH-search sweep (B39): a first `pick` of each kind and mode, a second of each kind,
 * each caller and line. No import: the real side needs node alone. `README.md`.
 */
export type E = readonly [string, number] | { link: string };
export type Files = Record<string, E>;
const t = (interp: string, who: string) => `#!${interp}\necho ${who} $*\n`;
export const KIND: Record<string, (who: string) => string> = {
  bash: (w) => t('/bin/bash', w),
  sh: (w) => t('/bin/sh', w),
  'no #!': (w) => `echo ${w} $*\n`,
  node: (w) => `#!/usr/bin/env node\nconsole.log("${w}")\n`,
  'env bash': (w) => t('/usr/bin/env bash', w),
  'env missing': (w) => t('/usr/bin/env no-such', w),
  'env bash CR': (w) => t('/usr/bin/env bash\r', w),
  'bash CR': (w) => t('/bin/bash\r', w),
  'sh CR': (w) => t('/bin/sh\r', w),
  'abs absent': (w) => t('/no/such', w),
  'abs absent+arg': (w) => t('/no/such -x', w),
  'abs dir': (w) => t('/work/idir', w),
  'abs no x': (w) => t('/work/plain', w),
  'abs script ok': (w) => t('/work/iok', w),
  'abs script broken': (w) => t('/work/ibad', w),
  'abs script CR': (w) => t('/work/icr', w),
  'abs script no x': (w) => t('/work/inox', w),
  'chain ok': (w) => t('/work/c1ok', w),
  'chain broken': (w) => t('/work/c1bad', w),
  'dangling link': (w) => t('/work/dangling', w),
  'link to script': (w) => t('/work/lok', w),
  './ absent': (w) => t('./none', w),
  './ dir': (w) => t('./idir', w),
  './ no x': (w) => t('./plain', w),
  './ script ok': (w) => t('./iok', w),
  './ script broken': (w) => t('./ibad', w),
  'bare node': (w) => t('node', w),
  'bare script broken': (w) => t('ibad', w),
  empty: (w) => t('', w),
  blank: (w) => t('  ', w),
  BOM: (w) => `\ufeff${t('/bin/bash', w)}`,
};
/** kind, mode; `none`: no second. */
export const SECOND: Record<string, readonly [string, number] | { link: string } | undefined> = {
  'link to itself': { link: 'pick' },
  none: undefined,
  ok: ['bash', 0o755],
  broken: ['bash CR', 0o755],
  'dir-interp': ['abs dir', 0o755],
  'ok no x': ['bash', 0o644],
  'node no x': ['node', 0o644],
  'sh no x': ['sh', 0o644],
};
const LINE: Record<string, string> = {
  run: 'pick a',
  exec: 'exec pick a',
  env: 'env pick a',
  xargs: 'echo a | xargs pick',
  'command -v': 'command -v pick',
  which: 'which pick',
  status: 'pick; echo "after $?"',
  direct: './first/pick a',
  'set -e': 'set -e; pick; echo no',
  pipe: 'pick | cat; echo $?',
  subshell: 'x=$(pick a); echo "$? $x"',
};
export interface Row {
  key: string;
  tree: Files;
  cwd: string;
  argv: string[];
  env: Record<string, string>;
  via: 'child' | 'binSh' | 'terminal' | 'npm run' | 'npx' | 'hook';
  line: string;
}
const around = (d: string): Files => ({
  [`${d}idir/.k`]: ['', 0o644],
  [`${d}plain`]: ['echo plain\n', 0o644],
  [`${d}iok`]: ['#!/bin/sh\necho "interp $*"\n', 0o755],
  [`${d}ibad`]: ['#!/no/such2\n', 0o755],
  [`${d}icr`]: ['#!/bin/sh\r\n', 0o755],
  [`${d}inox`]: ['#!/bin/sh\n', 0o644],
});
export function* rows(): Generator<Row> {
  for (const [kind, text] of Object.entries(KIND))
    for (const mode of [0o755, 0o644])
      for (const [second, two] of Object.entries(SECOND)) {
        const label = `${kind}|${mode === 0o755 ? 'x' : 'no x'}|${second}`;
        const common: Files = {
          ...around(''),
          c1ok: ['#!/work/iok\n', 0o755],
          c1bad: ['#!/work/ibad\n', 0o755],
          dangling: { link: '/work/gone' },
          lok: { link: '/work/iok' },
        };
        const tree: Files = { ...common, 'first/pick': [text('FIRST'), mode] };
        if (two) tree['second/pick'] = 'link' in two ? two : [KIND[two[0]]!('SECOND'), two[1]];
        for (const [i, l] of Object.values(LINE).entries()) {
          tree[`b${i}.sh`] = [`#!/bin/bash\n${l}\n`, 0o755];
          tree[`s${i}.sh`] = [`#!/bin/sh\n${l}\n`, 0o755];
        }
        const env = { PATH: 'first:second:@NODE@:/usr/bin:/bin', HOME: '/home/u' };
        for (const [i, [q, line]] of Object.entries(LINE).entries()) {
          for (const [who, argv] of [
            ['bash -c', ['bash', '-c', line]],
            ['bash file', [`./b${i}.sh`]],
            ['sh -c', ['sh', '-c', line]],
            ['sh file', [`./s${i}.sh`]],
          ] as const)
            yield {
              key: `${label}|${who}|${q}`,
              tree,
              cwd: '/work',
              argv: [...argv],
              env,
              via: 'child',
              line,
            };
          if (q !== 'exec')
            yield {
              key: `${label}|terminal|${q}`,
              tree,
              cwd: '/work',
              argv: ['bash', '-c', line],
              env,
              via: 'terminal',
              line,
            };
        }
        yield {
          key: `${label}|spawn|run`,
          tree,
          cwd: '/work',
          argv: ['pick', 'a'],
          env,
          via: 'child',
          line: '',
        };
        const bin: Files = {
          ...common,
          ...around('w/'),
          'w/package.json': ['{"name":"w","version":"1.0.0","scripts":{"go":"pick a"}}', 0o644],
          'w/node_modules/.bin/pick': [text('FIRST'), mode],
        };
        if (two)
          bin['node_modules/.bin/pick'] = 'link' in two ? two : [KIND[two[0]]!('SECOND'), two[1]];
        const npm = {
          PATH: '@NODE@:/usr/bin:/bin',
          HOME: '/work/home',
          npm_config_offline: 'true',
          npm_config_update_notifier: 'false',
        };
        if (second !== 'dir-interp') {
          yield {
            key: `${label}|npm run|run`,
            tree: bin,
            cwd: '/work/w',
            argv: ['npm', '--silent', 'run', 'go'],
            env: npm,
            via: 'npm run',
            line: 'pick a',
          };
          yield {
            key: `${label}|npx|run`,
            tree: bin,
            cwd: '/work/w',
            argv: ['npx', '--no-install', 'pick', 'a'],
            env: npm,
            via: 'npx',
            line: 'npx --no-install pick a',
          };
          // The terminal's upward .bin: PATH's entries after PATH's.
          for (const q of ['run', 'command -v', 'which'])
            yield {
              key: `${label}|terminal .bin|${q}`,
              tree: bin,
              cwd: '/work/w',
              argv: ['bash', '-c', LINE[q]!],
              env: {
                ...env,
                PATH: '@NODE@:/usr/bin:/bin:/work/w/node_modules/.bin:/work/node_modules/.bin',
              },
              via: 'terminal',
              line: LINE[q]!,
            };
        }
        // Callers inside callers, and the cwd changed on the line.
        const more: Files = {
          ...tree,
          lib: ['pick a\n', 0o644],
          'sub/first/pick': tree['first/pick']!,
          ...around('sub/'),
        };
        if (tree['second/pick']) more['sub/second/pick'] = tree['second/pick'];
        for (const [who, argv] of [
          ['bash source', ['bash', '-c', '. ./lib']],
          ['bash>sh', ['bash', '-c', "sh -c 'pick a'"]],
          ['sh>bash', ['sh', '-c', "bash -c 'pick a'"]],
          ['bash cd', ['bash', '-c', 'cd sub; pick a']],
          ['sh cd', ['sh', '-c', 'cd sub; pick a']],
          ['bash PATH=', ['bash', '-c', 'PATH=second:first:/bin pick a']],
          ['sh PATH=', ['sh', '-c', 'PATH=second:first:/bin pick a']],
          ['bash>env -i', ['bash', '-c', 'env -i PATH=first:second:/bin pick a']],
          ['bash>timeout', ['bash', '-c', 'timeout 5 pick a']],
          ['spawn which', ['which', 'pick']],
          ['bash function', ['bash', '-c', 'f() { pick a; }; f']],
        ] as const)
          yield {
            key: `${label}|${who}|run`,
            tree: more,
            cwd: '/work',
            argv: [...argv],
            env,
            via: 'child',
            line: '',
          };
        for (const q of ['run', 'exec', 'command -v', 'which', 'env', 'status'])
          if (q !== 'exec')
            yield {
              key: `${label}|binSh, no shName|${q}`,
              tree,
              cwd: '/work',
              argv: ['sh', '-c', LINE[q]!],
              env,
              via: 'binSh',
              line: LINE[q]!,
            };
        if (second === 'ok')
          for (const [who, go, extra] of [
            ['npm run cd', 'cd sub; pick a', {}],
            [
              'npm run PATH=',
              'PATH=first:/usr/bin:/bin pick a',
              { 'w/first/pick': [text('FIRST'), mode] },
            ],
            ['npm run script-shell', 'pick a', { 'w/.npmrc': ['script-shell=/bin/bash\n', 0o644] }],
            ['npm run > bash', "bash -c 'pick a'", {}],
          ] as [string, string, Files][]) {
            const t2: Files = {
              ...bin,
              'w/package.json': [
                JSON.stringify({ name: 'w', version: '1.0.0', scripts: { go } }),
                0o644,
              ],
              'w/sub/node_modules/.bin/pick': [KIND.bash!('SUB'), 0o755],
              ...extra,
            };
            yield {
              key: `${label}|${who}|run`,
              tree: t2,
              cwd: '/work/w',
              argv: ['npm', '--silent', 'run', 'go'],
              env: npm,
              via: 'npm run',
              line: go,
            };
          }
        if (second === 'none')
          yield {
            key: `${label}|git hook|run`,
            tree: { ...common, 'hooks/pre-commit': [text('FIRST'), mode] },
            cwd: '/work',
            argv: ['git'],
            env,
            via: 'hook',
            line: '',
          };
      }
}
