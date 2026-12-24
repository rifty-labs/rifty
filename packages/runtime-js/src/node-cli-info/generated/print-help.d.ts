export default function printHelp(
  primordials: Readonly<Record<string, unknown>>,
  internalBinding: (id: string) => unknown,
  require: (id: string) => unknown,
  process: object,
): void;
