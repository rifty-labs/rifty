export default function createNodeWebStreams(
  primordials: object,
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: object,
): (id: string) => Record<string, unknown>;
