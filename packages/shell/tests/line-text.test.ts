import { execFileSync } from 'node:child_process';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { decodeText, encodeText, encoder } from '../src/commands/_line-text.ts';
import { Shell } from '../src/index.ts';

it('encodes each span of text once, even around a run of stray bytes', () => {
  // U+10080 and U+100FF end in code units that, alone, stand for stray bytes.
  const span = Buffer.from('\ufeffaccount é 東 \u{10080}\u{100ff}�'.repeat(256));
  const input = Buffer.concat([span, Buffer.alloc(4096, 0xff), span]);
  const text = decodeText(input);
  const encode = vi.spyOn(encoder, 'encode');
  const into = vi.spyOn(encoder, 'encodeInto');
  try {
    expect(encodeText(text)).toEqual(new Uint8Array(input));
    expect(encode.mock.calls.length + into.mock.calls.length).toBeLessThanOrEqual(2);
  } finally {
    encode.mockRestore();
    into.mockRestore();
  }
});

it('keeps plain text as a string, including pairs that end in DC80–DCFF', () => {
  const text = '\ufeff\u{10080}\u{100ff}�';
  expect(encodeText(text)).toBe(text);
});

it('round trips stray bytes at either end, NUL, overlong encodings and truncated tails', () => {
  for (const bytes of [
    [0x80],
    [0xff, 0, 0xc0, 0x80, 0xe2, 0x82],
    [0xed, 0xa0, 0x80, 0xf0, 0x90, 0x80],
  ]) {
    const input = Uint8Array.from(bytes);
    expect(encodeText(decodeText(input))).toEqual(input);
  }
});

it.runIf(process.platform === 'linux').each(['grep -a account', 'sed s/account/user/'])(
  '%s redirects long mixed lines byte for byte like GNU',
  async (line) => {
    const input = Buffer.concat([
      Buffer.from('\ufeffaccount 東京 🌻'.repeat(16_384)),
      Buffer.from([0xff, 0x80]),
      Buffer.from('\ufeff\u{10080}\nother\naccount'),
      Buffer.from([0xf0, 0x9f]),
    ]);
    const [command, ...args] = line.split(' ');
    const expected = execFileSync(command!, args, { input, env: { LC_ALL: 'C.UTF-8' } });
    const fs = new MemoryFsSync();
    fs.writeFileSync('/accounts', input);
    const shell = new Shell({ cwd: '/', fileSystem: fs });
    const result = await shell.run(`${line} /accounts > /selected`);
    expect(result).toMatchObject({ exitCode: 0, stdout: '', stderr: '' });
    expect(expected.equals(fs.readFileBytesSync('/selected'))).toBe(true);
  },
);
