import type { ParityCase } from '../../src/types.ts';

export default {
  stdin: [new TextEncoder().encode('hey')],
  code: `
    process.stdin.pause();
    (async () => {
      let text = '';
      for await (const chunk of process.stdin) text += chunk;
      console.log('end', text);
    })();
  `,
  expected: 'end hey',
} satisfies ParityCase;
