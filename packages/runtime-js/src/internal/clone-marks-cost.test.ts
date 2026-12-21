import { Session } from 'node:inspector/promises';
import { expect, it } from 'vitest';

it('clone admission probes the Map once and no view pays a throwing brand check', async () => {
  const session = new Session();
  session.connect();
  try {
    await session.post('Profiler.enable');
    await session.post('Profiler.startPreciseCoverage', { callCount: true });
    const { assertCloneable, markAsUncloneable } = await import('./clone-marks.ts');
    markAsUncloneable({});
    const bytes = new Uint8Array(32);
    const graph = new Map([[bytes, [new DataView(bytes.buffer), new Uint32Array(bytes.buffer)]]]);
    await session.post('Profiler.takePreciseCoverage');
    assertCloneable(graph);
    const { result } = await session.post('Profiler.takePreciseCoverage');
    const probes = result
      .find((script) => script.url.endsWith('/internal/clone-marks.ts'))
      ?.functions.find((fn) => fn.functionName === 'branded');
    expect(probes?.ranges[0]?.count).toBe(1);
  } finally {
    session.disconnect();
  }
});
