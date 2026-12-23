#!/usr/bin/env node
/**
 * Captures `command-lines-bash-5.json`: live GNU bash 5 over the corpus of command lines
 * (ADR-0093 frozen tier). `program-*` rows run real `node` and `npm` from this process's PATH.
 *
 * Re-capture is a reviewed act: `node packages/shell/fixtures/bash/capture-command-lines.mjs`
 * on Linux with bash 5 and the reference Node.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASH = '/bin/bash';
const ENV = { PATH: '/usr/bin:/bin', HOME: '/home/web', LC_ALL: 'C', LANG: 'C' };
const PACKAGE = JSON.stringify({
  name: 'app',
  version: '1.0.0',
  scripts: { test: 'node test.js' },
});
const TEST = "for (let i = 1; i <= 30; i++) (i % 2 ? console.log : console.error)('line', i);\n";
const MIX = "console.log('out 1');\nconsole.error('err 1');\nconsole.log('out 2');\n";
const READ =
  "let s = '';\nprocess.stdin.on('data', (c) => (s += c)).on('end', () => console.log(JSON.stringify(s)));\n";
const TREE = {
  'index.ts': '',
  'src/index.ts': 'src\n',
  'src/a.ts': '',
  'src/lib/index.ts': '',
  'docs/index.ts': 'docs\n',
  'docs/.hidden': '',
  '.git/config': '',
};

/** [id, command, setup files] — setup paths are relative to the case cwd. */
const CASES = [
  ['newline-separates', 'echo a\necho b'],
  ['newline-redirects', 'echo hi > a.txt\necho bye > b.txt'],
  ['newline-after-and', 'true &&\necho b'],
  ['newline-after-or', 'false ||\necho b'],
  ['newline-after-pipe', 'echo a |\ncat'],
  ['newline-after-semicolon', 'echo a;\necho b'],
  ['newline-blank-lines', '\n\necho a\n\n'],
  ['newline-blank-after-and', 'true &&\n\necho b'],
  ['newline-keeps-exit', 'false\n'],
  ['newline-no-short-circuit', 'false\necho ran'],
  ['newline-and-chain', 'false &&\necho skipped\necho next'],
  ['newline-crlf', 'echo a\r\necho b'],
  ['assign-newline-expand', 'X=1\necho $X'],
  ['assign-semicolon-expand', 'X=1; echo $X'],
  ['assign-and-expand', 'X=1 && echo $X'],
  ['assign-prefix-not-expanded', 'X=outer; X=inner echo $X'],
  ['assign-pipeline-subshell', 'X=1 | cat\necho [$X]'],
  ['assign-path-later-line', 'D=out\nmkdir $D\necho hi > $D/f.txt'],
  ['continuation-between-words', 'echo a \\\necho b'],
  ['continuation-in-word', 'ec\\\nho a'],
  ['continuation-before-space', 'echo a\\\n b'],
  ['continuation-at-start', '\\\necho a'],
  ['continuation-then-space', '\\\n echo a'],
  ['continuation-joins-operators', 'echo a >\\\n> f.txt\ntrue &\\\n& echo b'],
  ['continuation-joins-expansion', 'X=v; echo $\\\nX'],
  ['continuation-escaped-backslash', 'echo a\\\\\necho b'],
  ['continuation-after-mid-word-hash', 'echo a#b \\\nc'],
  ['literal-escaped-parens', 'echo \\( a \\)'],
  ['double-quoted-newline', 'echo "a\nb"'],
  ['single-quoted-newline', "echo 'a\nb'"],
  ['double-quoted-continuation', 'echo "a\\\nb"'],
  ['single-quoted-continuation', "echo 'a\\\nb'"],
  ['comment-trailing', 'echo a # c'],
  ['comment-only', '# only'],
  ['comment-lines', '# c1\necho a # c2\necho b'],
  ['comment-mid-word', 'echo a#b'],
  ['comment-quoted-escaped', 'echo \'#x\' "#y" \\#z'],
  ['comment-after-semicolon', 'echo a;#c'],
  ['comment-after-and', 'echo a && # c\necho b'],
  ['comment-hides-syntax', "echo a # it's $(x) <<EOF & if `"],
  ['comment-backslash-not-continuation', 'echo a #c \\\necho b'],
  ['comment-after-escaped-space', 'echo a\\ #b'],
  ['comment-keeps-exit', 'false # c'],
  ['comment-after-continuation', "echo \\\n# it's a comment"],
  ['reserved-words-as-arguments', 'echo if then fi do done { } ! [[ ]] in'],
  ['reserved-word-quoted', "'if' true"],
  ['reserved-word-redirect-target', 'echo hi > done; cat < done'],
  ['reserved-word-escaped', '\\if'],
  ['reserved-word-empty-quotes', "i''f"],
  ['reserved-word-expanded', 'CMD=if; $CMD'],
  ['reserved-word-after-expansion', '${X}if'],
  ['heredoc-quoted', "cat <<'EOF'\ntouch heredoc-body-ran\nEOF"],
  ['heredoc-unquoted', 'X=v; cat <<EOF\nhello $X\nEOF'],
  ['heredoc-strip-tabs', 'cat <<-EOF\n\thello\n\tEOF'],
  ['heredoc-no-space', 'cat<<EOF\nx\nEOF'],
  ['heredoc-literal-body', "cat > f.js <<'JS'\nconst s = `t` & 1;\nJS"],
  ['heredoc-after-side-effect', 'echo pre > pre.txt; cat <<EOF\nx\nEOF'],
  ['heredoc-continued-operator', 'echo pre > pre.txt; cat <\\\n<EOF\ntouch body-ran\nEOF'],
  ['here-string', 'cat <<< hi'],
  ['here-string-after-side-effect', 'touch t; cat <<< hi'],
  ['here-string-continued-operator', 'echo pre > pre.txt; cat <\\\n<\\\n< hi'],
  ['heredoc-operator-quoted', 'echo \'<<\' "<<<" a\\<\\<b'],
  ['compound-if-multiline', 'if [ -f nope ]\nthen\nrm -rf dist\nfi', { 'dist/keep.txt': 'k\n' }],
  ['compound-if-one-line', 'echo a; if true; then echo b; fi'],
  ['compound-for', 'for f in a b\ndo\necho $f\ndone'],
  ['compound-while', 'while false\ndo\necho x\ndone'],
  ['compound-until', 'until true\ndo\necho x\ndone'],
  ['compound-case', 'case a in\na) echo A;;\nesac'],
  ['compound-group', '{ echo a\necho b\n}'],
  ['compound-group-close-later', 'echo a\n}'],
  ['compound-subshell', '( echo a )'],
  ['compound-subshell-word', '(cd . && echo a)'],
  ['compound-arithmetic', '(( 1 ))'],
  ['compound-function-keyword', 'function f {\necho a\n}\nf'],
  ['compound-function-definition', 'f() { echo in; }; f'],
  ['compound-function-subshell-body', 'f() ( echo in ); f'],
  [
    'compound-function-spaced-subshell',
    'echo pre > pre.txt; f () (echo body\ntouch body-ran\ntrue)',
  ],
  ['compound-after-and', 'true && ! false'],
  ['compound-after-or', 'false || ! false'],
  ['compound-after-pipe', 'echo x | ! cat'],
  ['compound-paren-argument', 'echo (a)'],
  ['compound-bang', '! false && echo neg'],
  ['compound-double-bracket', '[[ -d . ]] && echo d'],
  ['reserved-then', 'echo a; then'],
  ['reserved-elif', 'echo a; elif'],
  ['reserved-else', 'echo a; else'],
  ['reserved-fi', 'echo a; fi'],
  ['reserved-do', 'echo a; do'],
  ['reserved-done', 'echo a; done'],
  ['reserved-esac', 'echo a; esac'],
  ['reserved-in', 'echo a; in'],
  ['reserved-close-brace', 'echo a; }'],
  ['reserved-close-bracket', 'echo a\n]]'],
  ['syntax-leading-and', 'echo a\n&& echo b'],
  ['syntax-leading-pipe', 'echo a\n| cat'],
  ['syntax-dangling-redirect-newline', 'echo hi >\ntouch x'],
  ['syntax-spaced-heredoc', 'cat < <EOF\ntouch x\nEOF'],
  ['syntax-redirect-before-comment', 'echo a >#b'],
  ['syntax-trailing-redirect', 'echo a >'],
  ['syntax-dropped-newline-semicolon', 'echo a;\n;'],
  ['fd-dup-stderr', 'echo x 2>&1'],
  ['fd-dup-to-stderr', 'echo x >&2'],
  ['fd-dup-input', 'cat <&0'],
  ['fd-read-write', 'echo x <>f'],
  ['fd-clobber', 'echo a >| b'],
  ['fd-both', 'echo x &>f'],
  ['fd-io-number-stderr', 'echo x 2>err.txt'],
  ['fd-io-number-devnull', 'echo x 2>/dev/null'],
  ['fd-io-number-high', 'echo x 10>f'],
  ['fd-io-number-input', 'echo IN > in.txt; cat 3<in.txt'],
  ['io-number-stdout', 'echo x 1>out.txt'],
  ['io-number-append', 'echo a 1>o.txt; echo b 1>>o.txt'],
  ['io-number-stdin', 'echo IN > in.txt; cat 0<in.txt'],
  ['io-number-quoted-is-argument', "echo '2'>f; echo \\3>g"],
  ['op-append', 'echo a > f; echo b >> f'],
  ['op-input', 'echo IN > in.txt; cat < in.txt'],
  ['op-pipe', 'echo a | cat'],
  ['background-prohibited', 'true &'],
  ['process-substitution-input', 'cat < <(echo hi)'],
  ['process-substitution-output', 'echo a > >(cat)'],
  ['process-substitution-append', 'echo a >> >(cat)'],
  ['process-substitution-io-number', 'cat 0< <(echo hi)'],
  ['process-substitution-argument', 'cat <(echo x)'],
  ['compound-dsemi', 'echo a;; echo b'],
  ['compound-close-paren', 'echo a\n)'],
  ['compound-select', 'select x in a; do echo $x; done'],
  ['compound-time', 'time true'],
  ['fd-file-then-dup', 'ls nope > o.txt 2>&1; echo $?'],
  ['fd-dup-then-file', 'ls nope 2>&1 > o.txt'],
  ['fd-swap', '{ echo out; echo err >&2; } 3>&1 1>&2 2>&3 | cat > p.txt'],
  ['fd-stderr-null', 'ls nope 2>/dev/null || echo "exit $?"'],
  ['fd-stderr-append', 'ls no1 2>e.txt; ls no2 2>>e.txt'],
  ['fd-both-append', 'echo a &>f; ls nope &>>f'],
  ['fd-both-word', 'echo hi >&word.txt'],
  ['fd-pipe-both', 'ls nope |& cat'],
  ['fd-pipe-stderr', 'ls nope 2>&1 | tail -n 20'],
  ['fd-bad', 'echo x >&5; echo $?'],
  ['fd-close-stderr', 'echo a 2>&-'],
  ['fd-every-target-opened', 'echo a > b.txt > c.txt'],
  ['fd-target-expanded', 'D=out; mkdir $D; echo x > "$D/f.txt" 2> $D/e.txt'],
  ['fd-opened-before-miss', 'echo old > f; nosuchcmd > f; echo $?; cat f'],
  ['fd-failed-open-runs-nothing', 'echo k > f; mkdir d; mv f d > nodir/x; echo $?; ls'],
  ['fd-failed-open-list', 'echo x > nodir/y || echo "status $?"'],
  ['fd-missing-input', 'cat < nope; echo $?'],
  ['fd-read-own-output', 'echo a > f; cat < f > f; cat f; echo done'],
  ['fd-no-command', '> empty; echo $?'],
  ['fd-ambiguous', 'X="a b"; echo hi > $X; echo $?'],
  ['fd-target-glob', 'echo x > one.txt; echo y > *.txt; cat one.txt'],
  ['fd-dev-stderr', '{ echo x > /dev/stderr; } 2> f; cat f'],
  ['fd-dev-null-input', 'cat < /dev/null; echo $?'],
  ['fd-group', '{ echo a; ls nope; echo b; } > all.txt 2>&1'],
  ['fd-group-pipe', '{ echo a; echo b >&2; } 2>&1 | cat'],
  ['fd-group-failed', '{ echo a; } > nodir/x; echo $?'],
  ['fd-subshell', '(echo a; ls nope) 2> e.txt'],
  ['fd-if', 'if true; then echo a; ls nope; fi &> all.txt'],
  ['fd-stderr-of-redirect-error', '2>/dev/null cat < nope; echo $?'],
  ['heredoc-to-file-then-run', "cat > a.txt <<'EOF' && cat a.txt\nconst a = `b$c`;\nEOF"],
  ['heredoc-append', "echo a > f\ncat >> f <<'EOF'\n$X\nEOF"],
  ['heredoc-pipe', 'cat <<EOF | tail -n 1\na\nb\nEOF'],
  ['heredoc-two', 'cat <<A; cat <<B\n1\nA\n2\nB'],
  [
    'heredoc-expansion',
    'X=v; cat <<EOF\n$X ${X}s $(echo "sub  x") `echo tick` \\$X \\\\ "q" \\" \'$X\'\nEOF',
  ],
  ['heredoc-continuation', 'cat <<EOF\na\\\nb\nEOF'],
  ['heredoc-strip-continuation', 'cat <<-EOF\n\tdocker run \\\n\t\t-p 80\n\tEOF'],
  ['heredoc-before-substitution-lines', 'cat <<EOF | grep "$(\necho a\n)"\na\nb\nEOF'],
  ['heredoc-closed-by-substitution', 'echo "$(cat <<\'EOF\'\nmsg\nEOF)"; echo after'],
  [
    'fd-merge-then-redirect',
    'cat nope 2>&1>o; X=$(cat nope 2>&1>>o); echo "[$X]"; cat <&0<o >&2>o; echo c >&$(echo 1 2>o)>o; cat o',
  ],
  ['cd-double-dash', 'cd -- a && echo ok; cd -- a b || echo stayed', { 'a/x': '' }],
  ['cd-two-operands', 'cd a b || echo stayed; cd */ || echo stayed', { 'a/x': '', 'b/x': '' }],
  ['heredoc-in-substitution', 'X=$(cat <<EOF\nin\nEOF\n); echo "[$X]"'],
  ['heredoc-in-if', 'if true; then cat <<EOF\nx\nEOF\nfi; echo after'],
  ['heredoc-empty', 'cat <<EOF\nEOF\necho after'],
  ['heredoc-unterminated', 'cat <<EOF\nx'],
  ['heredoc-fd', 'cat 3<<EOF <&3\nthree\nEOF'],
  ['here-string-expansion', 'X="a   b"; cat <<< $X; cat <<< "[$X]"'],
  ['status', 'false; echo $?; echo $?'],
  ['status-miss', 'nosuchcmd; echo $?'],
  ['status-in-list', 'true && false; echo "exit $?"'],
  ['status-substitution', 'echo $(false) $?'],
  ['status-assignment', 'X=$(false); echo $?; X=1; echo $?'],
  ['status-pipeline', 'false | true; echo $?; true | false; echo $?'],
  ['special-parameters', 'echo "$#" "$0" "[$@]" "[$*]" "[$1]" ${#}'],
  ['substitution', 'echo $(echo a b) "$(echo "a  b")" `echo c`'],
  ['substitution-nested', 'echo $(echo $(echo deep)) `echo \\`echo tick\\``'],
  ['substitution-splits', 'mkdir $(echo a b); ls'],
  ['substitution-newlines', 'X=$(printf "a\\nb\\n\\n"); echo "[$X]"; echo $X'],
  ['substitution-file', 'echo hi > f; echo "$(< f)"'],
  ['substitution-file-fd', 'echo hi > f; { echo "[$(3< f)]"; cat; } < f'],
  ['substitution-stderr', 'X=$(ls nope 2>&1); echo "got: $X"'],
  ['substitution-assigns-nothing', 'X=1; Y=$(X=2; echo $X); echo $X $Y'],
  ['splitting', 'X="a  b"; echo $X "$X" [$X]'],
  ['splitting-command', 'CMD="echo hi"; $CMD there'],
  ['splitting-empty', 'X=; echo [$X] ["$X"] a $X b'],
  ['splitting-glob', 'echo 1 > a.txt; echo 2 > b.txt; X="*.txt"; echo $X "$X"'],
  ['glob', 'echo 1 > a.txt; echo 2 > b.txt; cat *.txt; echo *.md'],
  ['glob-directories', 'echo */index.ts */*.ts src/*/index.ts */nope', TREE],
  ['glob-directories-only', 'echo */*/ s*/*/index.ts/', TREE],
  ['glob-dotfiles', 'echo */* .*/* */.*', TREE],
  ['glob-star-star', 'echo ** src/** **/index.ts', TREE],
  ['glob-quoted-directory', 'echo "*"/index.ts "src"/*/i*.ts */"*"', TREE],
  ['glob-parent', 'echo src/*/../*.ts ./s*//*.ts', TREE],
  ['glob-variable-directories', 'P="*/index.ts"; cat $P; echo "$P"', TREE],
  ['brace-list', 'mkdir -p x/{a,b}; ls x; echo {a,b}{1,2} pre{a,}post {,} "{a,b}" \\{a,b}'],
  ['brace-nested', 'echo {a,{b,c}d,e}f {{a,b},c} {a,b}{ {a,b}} {a}b,c}'],
  ['brace-malformed', 'echo {} {a} {a,b a,b} {a,b}} {{a,b} {,'],
  ['brace-text', 'echo 3{}{a,b}c,d} 3{}{a,b}c {a,{}b,c}d'],
  ['brace-range', 'echo {1..5} {5..1..2} {01..10..3} {-2..1} {a..e} {e..a..2} {1..3..0} {4..4}'],
  ['brace-range-not', 'echo {1..} {1..a} {1.5..2} {aa..b} {1..$X} {"1"..3}'],
  ['brace-range-case', 'echo {Y..b}'],
  ['brace-expansions', 'X=1 Y={a,b}; echo $X{a,b} "$X y"{a,b} {$X,$(echo s t)} $Y ${X},{a,b}'],
  ['brace-tilde', 'echo {~,a}/x ~/{a,b} X={~,a}'],
  ['brace-glob', 'echo src/{*.ts,lib/*} {src,docs}/*.ts', TREE],
  [
    'brace-in-flag',
    'echo grep -r x . --exclude-dir={node_modules,dist} --include=*.{ts,tsx} --x=src/*.{ts,js}',
    TREE,
  ],
  ['brace-command', '{echo,a,b}; X={a,b} echo c'],
  ['brace-redirect', 'echo a > {a,b}; echo b > c{,}; echo d > {e}; cat <<< {a,b}'],
  ['brace-copy', 'echo 1 > a.txt; cp a.txt{,.bak}; cat a.txt.bak'],
  ['assign-append', 'X=a; X+=b; echo $X'],
  ['tilde', 'echo ~ ~/x "~" a~ X=~/b:~/c; Y=~/d:~; echo $Y'],
  ['subshell-cwd', 'mkdir sub; echo 1 > sub/in; (cd sub && ls); ls'],
  ['subshell-variables', 'X=1; (X=2; echo $X); echo $X'],
  ['pipeline-stage-cwd', 'mkdir sub; echo 1 > sub/in; cd sub | cat; ls'],
  ['group-cwd', 'mkdir sub; echo 1 > sub/in; { cd sub; }; ls'],
  ['group-status', 'false || { echo a; false; }; echo $?'],
  ['group-nested', '{ { echo a; } }; ( (echo b) )'],
  ['negation-status', '! true; echo $?; ! false; echo $?; ! ! true; echo $?'],
  ['negation-pipeline', '! true | false; echo $?'],
  ['negation-alone', '!; echo $?'],
  ['if-else', 'if false; then echo a; elif ! true; then echo b; else echo c; fi'],
  ['if-no-branch', 'false; if false; then echo a; fi; echo $?'],
  ['if-pipeline', 'if echo abc | grep b > /dev/null; then echo yes; fi | cat'],
  ['if-nested', 'if true; then if false; then echo a; else echo b; fi; fi'],
  ['syntax-eof-and', 'true &&'],
  ['syntax-eof-pipe', 'echo a |'],
  ['syntax-eof-quote', 'echo "abc'],
  ['syntax-eof-if', 'if true; then echo a'],
  ['syntax-eof-group', '{ echo a;'],
  ['syntax-eof-substitution', 'echo $(echo a'],
  ['syntax-paren-after-words', 'echo a (b)'],
  ['syntax-word-after-fi', 'if true; then echo a; fi echo b'],
  ['syntax-empty-subshell', '( )'],
  ['syntax-count-short', 'echo a; for ((i = 0; i < 2)); do :; done'],
  ['syntax-count-long', 'echo a; for ((;;;)); do :; done'],
  ['gap-parameter-indirect', 'echo pre > pre.txt; echo ${!X}'],
  ['gap-parameter-quote', 'echo pre > pre.txt; echo ${X@Q}'],
  ['gap-ansi-c', "echo $'a\\tb'"],
  ['gap-array', 'a=(1 2); echo ${a[1]}'],
  ['gap-array-element', 'a[0]=1; echo ${a[0]}'],
  ['gap-source', 'echo X=1 > env.sh; . ./env.sh; echo $X'],
  ['gap-command-builtin', 'echo pre > pre.txt; command eval echo a'],
  ['gap-xtrace', 'echo pre > pre.txt; set -ex; echo a'],
  ['gap-export-list', 'echo pre > pre.txt; export > /dev/null'],
  ['gap-read-keys', 'echo pre > pre.txt; read -n 1 x'],
  ['gap-shopt', 'shopt -s globstar; echo **/*'],
  ['gap-pushd', 'pushd sub > /dev/null; rm -rf dist; popd > /dev/null; ls', { 'sub/in': '' }],
  ['gap-move-fd', 'ls nope 3>&2-'],
  ['parameter-default', 'echo ${X:-d}'],
  ['parameter-length', 'X=abc; echo ${#X}'],
  ['parameter-trim', 'f=src/app.test.ts; echo "${f##*/} ${f%.test.ts} ${f%%/*}" ${f/app/lib}'],
  ['parameter-required', ': ${X:?set X}; echo no'],
  ['parameter-bad', 'echo ${X.y}; echo no'],
  ['arithmetic', 'echo $((1 + 2))'],
  ['arithmetic-count', 'for ((i = 0; i < 3; i++)); do ((i == 1)) && continue; echo $i; done'],
  ['arithmetic-error', 'echo $((1 / 0)); echo no'],
  [
    'case-ends',
    'for x in a b c; do case $x in a) echo 1 ;& b) echo 2 ;;& [bc]) echo 3 ;; *) echo 4 ;; esac; done',
  ],
  ['glob-class', 'echo [[:upper:]]* [z-a]*', { 'README.md': '', src: '' }],
  ['for-words', 'X="a b"; for f in $X "$X" {1..2} *.none; do echo "<$f>"; done; echo $f', {}],
  ['for-glob', 'for f in src/*.ts; do [ -s "$f" ] && echo "$f"; done; echo $?', TREE],
  ['for-lines', 'for x\nin a \\\n b\ndo\necho $x\ndone | cat; for x in; do echo no; done; echo $?'],
  ['for-parameters', 'set -- a "b c"; for x; do echo "$x"; done; for x do echo "$x"; done'],
  ['for-redirect', 'for i in a b; do echo $i; ls nope; done > out.txt 2>&1; cat out.txt'],
  ['for-subshell', 'for d in a b; do mkdir $d; (cd $d && echo $d > name); done; cat */name'],
  [
    'for-nested',
    'for i in 1 2; do for j in a b c; do [ $j = b ] && continue 2; echo $i$j; done; done',
  ],
  [
    'for-break',
    'for i in 1 2 3; do for j in a b; do [ $i = 2 ] && break 2; echo $i$j; done; done; echo $i',
  ],
  [
    'for-exit-status',
    'for i in 1 2; do false; done; echo $?; for i in 1; do false; break; done; echo $?',
  ],
  ['for-exit', 'for i in 1 2; do echo $i; exit 4; done; echo no'],
  ['for-syntax', 'for x in a b do echo $x; done'],
  ['for-eof', 'for x in a b; do echo $x'],
  ['while-counter', 'n=; while [ "$n" != xxx ]; do n=x$n; echo $n; done'],
  [
    'while-read-file',
    'printf \'a 1\\nb 2\\n\' > f; while read -r k v; do echo "$v:$k"; done < f; echo $?',
  ],
  [
    'while-read-pipe',
    'printf "1\\n2\\n3" | while read n || [ -n "$n" ]; do [ $n = 2 ] && continue; echo "<$n>"; done',
  ],
  [
    'while-read-heredoc',
    'while IFS= read -r line; do echo "[$line]"; done <<EOF\n  a \\b\n\nc\nEOF',
  ],
  ['while-read-nul', "printf 'a b\\0c\\0' | while IFS= read -r -d '' f; do echo \"<$f>\"; done"],
  ['while-true-break', 'while true; do echo a; break; done; while :; do exit 3; done; echo no'],
  ['while-pipeline-variables', 'n=0; echo x | while read v; do n=1; done; echo $n'],
  ['until-loop', 'until [ -f f ]; do echo wait; touch f; done; echo $?'],
  ['loop-control-outside', 'break; echo $?; (continue; echo $?)'],
  [
    'loop-control-operands',
    'for i in 1 2; do break 0; done; echo $?; for i in 1 2; do echo $i; continue 9; done',
  ],
  [
    'loop-control-subshell',
    'for i in 1 2; do x=$(echo a; break; echo b); echo "$x"; (break; echo in) 2>/dev/null; done',
  ],
  [
    'test-files',
    '[ -d . ] && [ ! -e nope ] && test -f f -a -s f && echo ok; [ -f nope ]; echo $?',
    { f: 'x' },
  ],
  [
    'test-strings',
    'X=; [ -z "$X" ] && [ a = a ] && [ a == a ] && [ a != b ] && [ "$X" ] || echo empty',
  ],
  ['test-numbers', '[ 2 -gt 1 ] && [ 010 -eq 10 ] && [ -1 -le 0 ] && [ " 3 " -ne 4 ]; echo $?'],
  ['test-errors', '[ a b ]; echo $?; [ $X = a ]; echo $?; [ a = a; echo $?; test a b c; echo $?'],
  ['test-unquoted', 'X="a b"; [ -n $X ]; echo $?; [ -n ]; echo $?; [ ]; echo $?'],
  [
    'test-options',
    'set -o pipefail; [ -o pipefail ] && [ ! -o errexit ] && [ -v HOME ] && echo ok',
  ],
  ['test-terminal', '[ -t 1 ] || echo no; [ -t 0 ] || echo no'],
  ['export', 'export X=1 Y; Y=2; Z=3; for n in X Y Z; do env | grep ^$n=; done'],
  [
    'export-value',
    'A="a  b"; export B=$A C=~/x:~ D+=d; echo "$B" $C $D; export -n B; env | grep ^B=; echo $?',
  ],
  ['export-bad-name', 'export 1a=2 B=3; echo $? $B'],
  ['export-option', 'export -q; echo $?'],
  [
    'export-substitution',
    'echo "A=1 B=2" > .env; export $(cat .env); env | grep "^[AB]=" | wc -l; export X=$(false); echo $?',
  ],
  ['export-subshell', '(export X=1; env | grep ^X=); env | grep ^X=; echo $?'],
  ['assign-not-exported', 'X=1; env | grep ^X=; echo $?; HOME=/h; env | grep ^HOME='],
  ['unset', 'export X=1; Y=2; unset X Y nope; echo "[$X$Y]" $?; env | grep ^X='],
  ['exit', 'echo a; exit 3; echo b'],
  ['exit-last-status', 'false; exit'],
  ['exit-in-subshell', '(exit 3); echo $?; echo a | exit 4; echo $?; x=$(exit 5); echo $?'],
  ['exit-operands', '(exit 256); echo $?; (exit -1); echo $?; exit 1 2; echo no'],
  ['exit-or', 'cd nodir || exit 1; rm -rf x'],
  ['set-e', 'set -e; false; echo no'],
  ['set-e-status', 'set -e; nosuch 2>/dev/null; echo no'],
  [
    'set-e-tested',
    'set -e; false || true; ! true; if false; then :; fi; false && true; until true; do :; done; echo ok',
  ],
  ['set-e-group', 'set -e; { false && true; }; echo a; (false && true); echo no'],
  ['set-e-pipeline', 'set -e; false | true; echo a; true | false; echo no'],
  [
    'set-e-inner-list',
    'set -e; { false; echo in; } || echo no; if (false; echo in); then echo y; fi',
  ],
  ['set-e-loop', 'set -e; for f in a b; do echo $f; [ $f = b ]; done; echo no'],
  ['set-e-assignment', 'set -e; X=$(echo a; false; echo b); echo "$X"; X=$(false); echo no'],
  ['set-e-redirect', 'set -e; { echo a; } > nodir/x; echo no'],
  ['set-e-off', 'set -e; set +e; false; set -o errexit; set +o errexit; false; echo ok'],
  ['set-u', 'X=; set -u; echo "[$X]" $# "$@"; echo a; echo "$NOPE"; echo no'],
  [
    'set-u-subshell',
    'set -u; (echo $X; echo no); echo $?; Y=$(echo $X); echo $?; set +u; echo "[$X]"',
  ],
  ['set-u-positional', 'set -u; echo $1; echo no'],
  [
    'set-pipefail',
    'set -o pipefail; false | (exit 3) | true; echo $?; false | true || echo failed; ! false | true; echo $?',
  ],
  ['set-euo-pipefail', 'set -euo pipefail; echo a; false | cat; echo no'],
  ['set-a', 'set -a; X=1; set +a; Y=1; env | grep "^[XY]="'],
  ['set-f', 'set -f; echo *; set +f; echo *', { f: '' }],
  [
    'set-parameters',
    'set -- a "b c"; echo $# "$2"; set x; echo $1; set -- ; echo $#; set -e -- -z; echo $1',
  ],
  ['set-wrong', 'set -z; echo $?; set -o nope; echo $?'],
  ['read-rest', 'printf \'a b  c \\nnext\\n\' | { read x y; echo "[$x][$y]"; cat; }'],
  ['read-backslash', 'printf \'a\\\\ b\\\\\\nc d\\n\' | { read x y; echo "[$x][$y]"; }'],
  ['read-ifs', "echo 'a:b::c:' | { IFS=: read x y z; echo \"$x|$y|$z\"; X='q r'; echo $X; }"],
  ['read-reply', 'echo \'  a b \' | { read; echo "[$REPLY]"; }'],
  ['read-end', 'read x < /dev/null; echo "$? [$x]"; echo x | read y; echo "$? [$y]"'],
  ['read-errors', 'echo a | read 1x; echo $?'],
  [
    'ifs',
    'IFS=,; X=a,,b,; for x in $X; do echo "<$x>"; done; set -- a b; echo "$*"; IFS=; echo $X',
  ],
  [
    'command',
    'command echo a; command -v nosuch; echo $?; command -v cd >/dev/null && echo yes; command nosuch 2>/dev/null; echo $?',
  ],
  [
    'program-heredoc',
    "cat > build.js <<'EOF' && node build.js\nconsole.log(`built ${1 + 1}`);\nEOF",
  ],
  ['program-missing', 'node missing.js 2>/dev/null || echo "exit $?"'],
  ['program-npm-test', 'npm test 2>&1 | tail -n 20', { 'package.json': PACKAGE, 'test.js': TEST }],
  [
    'program-brace-glob',
    `mkdir -p out/{a,b} && node -p "process.argv.slice(1).join(' ')" src/*/index.js {1..3} out/*`,
    { 'src/a/index.js': '', 'src/b/index.js': '' },
  ],
  ['program-both', 'node mix.js 2>&1 | cat', { 'mix.js': MIX }],
  ['program-log', 'node mix.js > out.log 2>&1; cat out.log', { 'mix.js': MIX }],
  ['program-stderr-file', 'node mix.js 2> err.txt; cat err.txt', { 'mix.js': MIX }],
  ['program-stdout-null', 'node mix.js > /dev/null', { 'mix.js': MIX }],
  ['program-substitution', 'V=$(node -p "1 + 1"); echo "v=$V"'],
  ['program-status', 'node fail.js; echo "exit $?"', { 'fail.js': 'process.exit(3);\n' }],
  [
    'program-if',
    'if node ok.js > /dev/null 2>&1; then echo passes; else echo fails; fi',
    { 'ok.js': MIX },
  ],
  [
    'program-or-group',
    'node fail.js || { echo "failed $?"; echo cleanup; }',
    { 'fail.js': 'process.exit(3);\n' },
  ],
  ['program-stdin-heredoc', 'node read.js <<EOF\nline "one"\nEOF', { 'read.js': READ }],
  ['program-stdin-here-string', 'node read.js <<< "x  y"', { 'read.js': READ }],
  ['program-env', 'X=1 node -p "process.env.X" | cat'],
  [
    'program-for',
    'for f in src/*.js; do node "$f" || { echo "bad $f"; exit 2; }; done; echo done',
    { 'src/a.js': 'console.log(1);\n', 'src/b.js': 'process.exit(5);\n', 'src/c.js': '' },
  ],
  [
    'program-while-read',
    'node list.js | while IFS=, read -r name n; do [ "$n" -gt 1 ] && echo "$name=$n"; done',
    { 'list.js': "console.log('a,1\\nb,2\\nc d,3');\n" },
  ],
  [
    'program-retry',
    'for i in 1 2 3; do node try.js && break; echo "retry $i"; done; [ $i = 3 ] && echo ok',
    {
      'try.js':
        "const fs = require('fs');\nfs.appendFileSync('n', 'x');\nprocess.exit(fs.readFileSync('n').length < 3 ? 1 : 0);\n",
    },
  ],
  [
    'program-set-e',
    'set -euo pipefail; node fail.js | cat; echo no',
    { 'fail.js': 'process.exit(3);\n' },
  ],
  [
    'program-export',
    `export A=1; B=2; node -p "process.env.A + '|' + process.env.B"; unset A; node -p "process.env.A"`,
  ],
  [
    'program-npm-script',
    '(set -o pipefail; npm run build 2> /dev/null | tail -n 3; echo "exit $?")',
    {
      'package.json': JSON.stringify({
        name: 'app',
        version: '1.0.0',
        scripts: {
          build:
            'set -e; [ -d dist ] || mkdir dist; for f in a b; do export NAME=$f; node -p process.env.NAME; done; [ -d dist ] && echo made; exit 3',
        },
      }),
    },
  ],
  [
    'program-expansions',
    'for f in src/*.test.js; do n=$((n + 1)); node -p "process.argv[1]" "$n-$(basename "${f%.test.js}")"; done; echo "${n:-none}"',
    { 'src/a.test.js': '', 'src/b.test.js': '' },
  ],
  [
    'program-npm-expansions',
    'MODE=ci npm run start 2> /dev/null | tail -n 2',
    {
      'package.json': JSON.stringify({
        name: 'app',
        version: '1.0.0',
        scripts: {
          start:
            'case "${MODE:-dev}" in ci|prod) export PORT="${PORT:-3000}";; *) exit 9;; esac; node -p "process.env.PORT"; echo "next $((PORT + 1))"',
        },
      }),
    },
  ],
  ['program-subshell-cwd', '(cd sub && node -p "2 + 2") && ls', { 'sub/in': '' }],
  // `differs-*`: rifty answers otherwise, declared: backlog/shell/bash-line-differences.
  ['differs-write-to-closed', 'echo ok >&- && echo success'],
  ['differs-moved-while-open', '{ echo a; mv out old; echo b; } > out; cat old'],
  ['differs-redirect-word-stderr', 'cat 2>err <<< "$(echo warn >&2; echo hi)"; cat err'],
  ['differs-redirect-word-status', '> $(echo f; false); echo $?'],
  ['differs-delimiter-dollar', 'cat <<"$E"\nhello\n$E'],
  ['differs-spaced-subscript', 'a[1 + 2]=x; echo $?'],
  ['differs-job-stdin', 'echo hi | { cat & } | cat'],
  ['differs-shell-variables', 'echo "[$LINENO]"'],
  ['differs-bang-compound-redirect', '! { :; } > nodir/x; echo $?'],
  ['differs-glob-after-substitution', 'echo *.js $(echo x > out.js)'],
  ['differs-dev-stdout-reopens', '{ echo x; echo y > /dev/stdout; } > f; cat f'],
  ['differs-legacy-arithmetic', 'echo $[1+2]'],
  ['differs-empty-substitution', 'false; a=$( ); echo $?'],
  ['differs-exported-pwd', 'cd sub; env | grep -c PWD', { 'sub/in': '' }],
  ['differs-cd-dash', 'cd sub; cd - > /dev/null; echo $?', { 'sub/in': '' }],
];

function snapshot(root, rel = '') {
  const out = {};
  for (const name of readdirSync(join(root, rel)).sort()) {
    const path = rel ? `${rel}/${name}` : name;
    if (statSync(join(root, path)).isDirectory()) {
      out[`${path}/`] = '';
      Object.assign(out, snapshot(root, path));
    } else out[path] = readFileSync(join(root, path), 'utf8');
  }
  return out;
}

const version = spawnSync(BASH, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0];
if (!version.startsWith('GNU bash, version 5.')) {
  throw new Error(`refusing to capture: ${BASH} is ${version}`);
}

const npmCache = mkdtempSync(join(tmpdir(), 'rifty-bash-npm-'));
const cases = CASES.map(([id, command, setup = {}]) => {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-bash-lines-'));
  try {
    for (const [path, body] of Object.entries(setup)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), body);
      if (body.startsWith('#!')) chmodSync(join(cwd, path), 0o755);
    }
    const program = id.startsWith('program-');
    const run = spawnSync(BASH, ['--noprofile', '--norc', '-c', command], {
      argv0: 'bash',
      cwd,
      env: program
        ? {
            ...ENV,
            PATH: `${dirname(process.execPath)}:${ENV.PATH}`,
            HOME: cwd,
            npm_config_cache: npmCache,
            // A new npm's notice would land in a row's stderr.
            npm_config_update_notifier: 'false',
          }
        : ENV,
      input: '',
      encoding: 'utf8',
    });
    return {
      id,
      command,
      setup,
      bash: {
        stdout: run.stdout,
        // Normalized: the line number of `bash -c` (a typed line has none) and `time` durations.
        stderr: run.stderr
          .replace(/^bash: (?:-c: )?line \d+: /gm, 'bash: ')
          .replace(/\d+m\d+\.\d+s/g, '<duration>'),
        exit: run.status,
        files: snapshot(cwd),
      },
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

const keywords = spawnSync(BASH, ['-c', 'compgen -k'], { encoding: 'utf8' }).stdout;
rmSync(npmCache, { recursive: true, force: true });

const npm = spawnSync(join(dirname(process.execPath), 'npm'), ['--version'], { encoding: 'utf8' });
const fixture = {
  reference: 'frozen shell-conformance capture (ADR-0093), not a live oracle',
  capture: {
    shell: version,
    invocation: `${BASH} --noprofile --norc -c <command>, argv[0] bash, stdin empty`,
    env: ENV,
    node: process.version,
    npm: npm.stdout.trim(),
    script: 'packages/shell/fixtures/bash/capture-command-lines.mjs',
  },
  // `compgen -k`: what bash reserves at a command's start.
  reservedWords: keywords.trim().split('\n'),
  cases,
};
const out = fileURLToPath(new URL('./command-lines-bash-5.json', import.meta.url));
writeFileSync(out, `${JSON.stringify(fixture, null, 2)}\n`);
console.log(`${cases.length} cases → ${out}`);
