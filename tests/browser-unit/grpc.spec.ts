import { expect, test } from '@playwright/test';
import { projectFiles, runsInWorkbench } from './native-project.ts';

/** rifty has no HTTP/2 (`docs/backlog/net/http2-between-programs.md`): gRPC is refused there, not before. */
test('@grpc/grpc-js loads, makes a server and a client, and stops at HTTP/2 by name', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const files = await projectFiles('grpc', 'bu-otel');
  const [run] = await runsInWorkbench(page, 'grpc', files, ['node main.cjs']);
  expect(run).toMatchObject({
    exit: 0,
    out: 'server Not implemented: http2.createServer 0\nclient 14 Not implemented: http2.connect\n',
  });
});
