import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell, validateShellInput } from '../src/index.ts';

/** Bash's own readings: fixtures/bash/command-lines-bash-5.json. */
describe('Shell — multi-line input', () => {
  it('reserves only literal words: escaped, quoted or expanded `if` is a command name', async () => {
    const shell = new Shell({ env: { CMD: 'if' } });
    shell.registerCommand('if', async (_args, ctx) => {
      ctx.stdout.write('custom-if\n');
      return 0;
    });
    for (const line of ['\\if', "i''f", '$CMD']) {
      expect((await shell.run(line)).stdout).toBe('custom-if\n');
    }
    await expect(shell.run('if')).rejects.toThrow('unexpected end of file');
  });

  it("an `&` in a heredoc's body is no background job", async () => {
    const shell = new Shell({ allowBackground: false });
    expect((await shell.run("cat <<'JS'\na & b\nJS")).stdout).toBe('a & b\n');
  });

  it('expands a later line with the variable an earlier line assigned', async () => {
    const fileSystem = new MemoryFsSync();
    fileSystem.mkdirSync('/p/dist', { recursive: true });
    fileSystem.writeFileSync('/p/keep.txt', new Uint8Array([107]));
    fileSystem.writeFileSync('/p/dist/old.js', new Uint8Array([111]));
    const shell = new Shell({ cwd: '/p', fileSystem });

    const result = await shell.run('DIR=dist\nrm -rf $DIR/*');

    expect(result.exitCode).toBe(0);
    expect(fileSystem.existsSync('/p/keep.txt')).toBe(true);
    expect(fileSystem.existsSync('/p/dist/old.js')).toBe(false);
  });

  it('starts a trailing background command followed by a newline', async () => {
    const shell = new Shell();
    let finish: () => void = () => {};
    shell.registerCommand(
      'slow',
      async () =>
        new Promise<number>((resolve) => {
          finish = () => resolve(0);
        }),
    );

    const run = await shell.run('# start\nslow &\n', {
      terminalInput: { raw: false, setRaw: () => {} },
    });

    expect(run.stderr).toMatch(/^\[1\] \d+\n$/u);
    finish();
  });

  it('expands a background command after its foreground prefix ran', async () => {
    const shell = new Shell();
    const seen: string[] = [];
    let done: () => void = () => {};
    const ran = new Promise<void>((resolve) => {
      done = resolve;
    });
    shell.registerCommand('show', async (args) => {
      seen.push(args.join(' '));
      done();
      return 0;
    });

    await shell.run('X=v; show $X &');
    await ran;

    expect(seen).toEqual(['v']);
  });

  it.each([
    ['cat <<EOF\n${PORT:-3000}', 'incomplete'],
    ['cat <<A <<B\n${X:-1}\nA\nb', 'incomplete'],
    ['cat <<EOF\n${PORT:-3000}\nEOF', 'complete'],
    ['cat <<EOF\n$(echo', 'incomplete'],
    ['cat <<EOF\n$(echo\nEOF', 'complete'],
  ])('a heredoc typed line by line is whole at its delimiter: %j', (line, state) => {
    expect(validateShellInput(line)).toBe(state);
  });

  it.each(['echo $((1 + (2 * 3))', '((1 + (2 * 3))', 'echo $((1 + 1)', "echo $((echo ')'"])(
    'Enter before the last `)` asks for more: %s',
    (line) => {
      expect(validateShellInput(line)).toBe('incomplete');
    },
  );

  it.each([
    ['echo ${#a[@]}', 'shell.array'],
    ['echo ${#a[0]}', 'shell.array'],
    ['echo $((a[1] + 1))', 'shell.array'],
    ['echo $((a[1]=2))', 'shell.array'],
    ['for ((i=a[0]; i<1; i++)); do :; done', 'shell.array'],
    ['for ((i=0; i<0; a[0]++)); do :; done', 'shell.array'],
    ['echo ${x:a[0]:1}', 'shell.array'],
    ['echo ${x:0:a[0]}', 'shell.array'],
    ['echo ${ echo hi; }', 'shell.parameter-expansion'],
    ['echo "${x:-$\'\\t\'}"', 'shell.ansi-c-quoting'],
  ])('refused before anything runs: %s', async (command, feature) => {
    const fileSystem = new MemoryFsSync();
    const shell = new Shell({ cwd: '/', fileSystem });
    await expect(shell.run(`echo a > ran; ${command}`)).rejects.toThrow(feature);
    expect(fileSystem.existsSync('/ran')).toBe(false);
  });

  it.each([
    'echo $((SRANDOM % 6 + 1))',
    'echo $(( $LINENO % 6 ))',
    's=$EPOCHREALTIME; echo $((EPOCHREALTIME - s))',
    'if (( BASH_SUBSHELL != 0 )); then echo no; fi',
    'if (( ${PPID:-0} == 0 )); then echo root; fi',
    'SRANDOM=7; echo $((SRANDOM % 6))',
    'x=abc; echo ${x:LINENO%2}',
    // The host names no account.
    'if (( EUID != 0 )); then echo no; fi',
  ])('a number bash keeps is refused, not 0: %s', async (line) => {
    const shell = new Shell({ cwd: '/', fileSystem: new MemoryFsSync() });
    await expect(shell.run(line)).rejects.toThrow('shell.special-parameter');
    const own = 'COLUMNS=80; seconds=70; echo $((COLUMNS / 2)) $((seconds / 60))';
    await expect(shell.run(own)).resolves.toMatchObject({ stdout: '40 1\n' });
  });

  it.each(['echo "${x:-don\'t}"', 'echo "${x:-\'}"'])(
    'a `\'` in `"${x-…}"` stays open: %s',
    (line) => {
      expect(validateShellInput(line)).toBe('incomplete');
    },
  );
});
