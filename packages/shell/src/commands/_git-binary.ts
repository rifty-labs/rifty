import { NotImplementedError } from '@riftydev/io';

// Git emits zlib data in lines of up to 52 bytes. A..Z and a..z name their lengths.
const digits =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~';
const length = ' ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const invalid = (): never => {
  throw new NotImplementedError('git.apply.binary-format');
};

async function literal(bytes: Uint8Array) {
  const stream = new Blob([Uint8Array.from(bytes)])
    .stream()
    .pipeThrough(new CompressionStream('deflate'));
  const encoded = new Uint8Array(await new Response(stream).arrayBuffer());
  const lines = [`literal ${bytes.length}`];
  for (let i = 0; i < encoded.length; i += 52) {
    const n = Math.min(encoded.length - i, 52);
    let line = length[n]!;
    for (let at = i; at < i + n; at += 4) {
      let value = 0;
      for (let b = 0; b < 4; b++) value = value * 256 + (encoded[at + b] ?? 0);
      let group = '';
      for (let k = 0; k < 5; k++) {
        group = digits[value % 85] + group;
        value = Math.floor(value / 85);
      }
      line += group;
    }
    lines.push(line);
  }
  return `${lines.join('\n')}\n\n`;
}

export async function binaryPatch(
  before: Uint8Array = new Uint8Array(),
  after: Uint8Array = new Uint8Array(),
) {
  return `GIT binary patch\n${await literal(after)}${await literal(before)}`;
}

interface Block {
  size: number;
  compressed: Uint8Array;
}
export function binaryBlocks(lines: string[], start: number) {
  let next = start;
  const read = (): Block => {
    const header = /^(literal|delta) (\d+)\r?$/.exec(lines[next++] ?? '');
    if (!header) return invalid();
    if (header[1] === 'delta') throw new NotImplementedError('git.apply.binary-delta');
    const parts = [];
    let total = 0;
    while (next < lines.length) {
      const line = lines[next++]!.replace(/\r$/, '');
      if (!line) break;
      const n = length.indexOf(line[0]!);
      if (n <= 0 || line.length !== 1 + 5 * Math.ceil(n / 4)) return invalid();
      const part = new Uint8Array(n);
      let offset = 0;
      for (let i = 1; i < line.length; i += 5) {
        let value = 0;
        for (let j = 0; j < 5; j++) {
          const digit = digits.indexOf(line[i + j]!);
          if (digit < 0) return invalid();
          value = value * 85 + digit;
        }
        if (value > 0xffffffff) return invalid();
        for (let shift = 24; shift >= 0 && offset < n; shift -= 8) part[offset++] = value >>> shift;
      }
      parts.push(part);
      total += n;
    }
    const compressed = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
      compressed.set(part, at);
      at += part.length;
    }
    return { size: Number(header[2]), compressed };
  };
  const forward = read();
  if (/^(literal|delta) /.test(lines[next] ?? '')) read();
  return { forward, next };
}

export async function inflatePatch(block: Block) {
  const stream = new Blob([Uint8Array.from(block.compressed)])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > block.size) {
      await reader.cancel();
      return invalid();
    }
    chunks.push(value);
  }
  if (total !== block.size) return invalid();
  const data = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    data.set(chunk, at);
    at += chunk.length;
  }
  return data;
}
