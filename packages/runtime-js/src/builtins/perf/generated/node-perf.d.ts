export default function createNodePerf(
  primordials: Readonly<Record<string, unknown>>,
  internalBinding: (id: string) => never,
  bind: (id: string) => unknown,
  process: object,
): (id: string) => Record<string, unknown>;
