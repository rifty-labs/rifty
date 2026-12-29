import { installProcessGlobals } from '@riftydev/runtime-js/builtins/process';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import '@riftydev/runtime-js';

// This terminal kills the realm. No later invocation can run in this test file.
it('names a declared gap behind a no-listener entry throw, as behind a fatal rejection', async () => {
  const nativeProcess = Object.getOwnPropertyDescriptor(globalThis, 'process');
  const fs = new MemoryFsSync();
  fs.mkdirSync('/project', { recursive: true });
  fs.loadFixture({
    '/project/gap.cjs': "require('node:zlib').zstdDecompressSync(Buffer.from([1]));",
  });
  setSyncMirror(fs);
  installProcessGlobals();
  try {
    let stderr = '';
    const result = await runNoCoiProjectCommand(
      { project: { root: '/project' }, command: 'node gap.cjs', cwd: '/project', env: {} },
      new AbortController().signal,
      {
        fs,
        flush: async () => 'memory',
        effects: () => 'no',
        onOutput(chunk, stream) {
          if (stream === 'stderr') stderr += chunk;
        },
      },
    );
    expect(result).toMatchObject({
      status: 'failed',
      exitCode: null,
      requiresTermination: true,
      retire: true,
      effects: { persistence: 'memory' },
      error: { name: 'NotImplementedError', feature: 'zlib.zstdDecompressSync' },
    });
    expect(stderr).toMatch(/^NotImplementedError: Not implemented: zlib\.zstdDecompressSync /u);
    expect(stderr).toMatch(/\n {4}at \S+ \(\/project\/gap\.cjs:\d+:\d+\) \{\n {2}feature: /u);
  } finally {
    if (nativeProcess) Object.defineProperty(globalThis, 'process', nativeProcess);
  }
});
