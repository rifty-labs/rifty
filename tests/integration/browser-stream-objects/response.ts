import { readFileSync } from 'node:fs';

export function responseProgram(): string {
  const archive = new URL(
    '../../../tools/node-parity-runner/fixtures/npm/agent-clients/packages/axios-1.13.2.tgz',
    import.meta.url,
  );
  return readFileSync(new URL('./response.cjs', import.meta.url), 'utf8').replace(
    'TARBALL_BASE64',
    readFileSync(archive, 'base64'),
  );
}

export function responseRows(output: string): string[] {
  return output
    .replaceAll('\r', '')
    .split('\n')
    .filter((line) => /^(FLOW|DROP) /.test(line));
}

// The message may hold one oversized chunk, the web queue one more.
export function heldWrites(output: string): string[] {
  return output
    .replaceAll('\r', '')
    .split('\n')
    .filter((line) => line.startsWith('HELD '));
}
