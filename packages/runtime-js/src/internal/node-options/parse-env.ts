function isDotEnvSpace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n';
}

function trimDotEnvSpaces(input: string): string {
  let start = 0;
  while (start < input.length && isDotEnvSpace(input.charAt(start))) start++;
  let end = input.length;
  while (end > start && isDotEnvSpace(input.charAt(end - 1))) end--;
  return input.slice(start, end);
}

function firstDotEnvSeparator(content: string): number {
  const equals = content.indexOf('=');
  const newline = content.indexOf('\n');
  if (equals === -1) return newline;
  if (newline === -1) return equals;
  return Math.min(equals, newline);
}

function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const sharedLength = Math.min(left.length, right.length);
  for (let i = 0; i < sharedLength; i++) {
    const leftByte = left[i]!;
    const rightByte = right[i]!;
    if (leftByte !== rightByte) return leftByte - rightByte;
  }
  return left.length - right.length;
}

/** Node's `.env` parser, matching `src/node_dotenv.cc` in Node 24. */
export function parseEnv(input: string): Record<string, string> {
  const encoder = new globalThis.TextEncoder();
  const decoder = new globalThis.TextDecoder('utf-8', { ignoreBOM: true });
  let content = trimDotEnvSpaces(decoder.decode(encoder.encode(input)).replaceAll('\r', ''));
  const store = new Map<string, string>();

  while (content.length > 0) {
    if (content[0] === '\n' || content[0] === '#') {
      const newline = content.indexOf('\n');
      content = newline === -1 ? '' : content.slice(newline + 1);
      continue;
    }

    const separator = firstDotEnvSeparator(content);
    if (separator === -1 || content[separator] === '\n') {
      if (separator === -1) break;
      content = trimDotEnvSpaces(content.slice(separator + 1));
      continue;
    }

    let key = trimDotEnvSpaces(content.slice(0, separator));
    content = content.slice(separator + 1);
    if (content.length === 0 || content[0] === '\n') {
      store.set(key, '');
      continue;
    }

    content = trimDotEnvSpaces(content);
    if (key.length === 0) continue;
    if (key.startsWith('export ')) key = trimDotEnvSpaces(key.slice(7));
    if (content.length === 0) {
      store.set(key, '');
      break;
    }

    if (content[0] === '"') {
      const closingQuote = content.indexOf('"', 1);
      if (closingQuote !== -1) {
        const value = content.slice(1, closingQuote).replaceAll('\\n', '\n');
        store.set(key, value);
        const newline = content.indexOf('\n', closingQuote + 1);
        content = newline === -1 ? '' : content.slice(newline + 1);
        continue;
      }
    }

    if (content[0] === "'" || content[0] === '"' || content[0] === '`') {
      const closingQuote = content.indexOf(content[0], 1);
      if (closingQuote === -1) {
        const newline = content.indexOf('\n');
        if (newline === -1) {
          store.set(key, content);
          break;
        }
        store.set(key, content.slice(0, newline));
        content = content.slice(newline + 1);
      } else {
        store.set(key, content.slice(1, closingQuote));
        const newline = content.indexOf('\n', closingQuote + 1);
        content = newline === -1 ? '' : content.slice(newline + 1);
        continue;
      }
    } else {
      const newline = content.indexOf('\n');
      const line = newline === -1 ? content : content.slice(0, newline);
      const hash = line.indexOf('#');
      const value = trimDotEnvSpaces(hash === -1 ? line : line.slice(0, hash));
      store.set(key, value);
      content = newline === -1 ? '' : content.slice(newline + 1);
    }
    content = trimDotEnvSpaces(content);
  }

  const entries = [...store].map(([key, value]) => ({ key, value, bytes: encoder.encode(key) }));
  entries.sort((left, right) => compareBytes(left.bytes, right.bytes));
  const result: Record<string, string> = {};
  for (const { key, value } of entries) result[key] = value;
  return result;
}
