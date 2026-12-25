export const types: Readonly<Record<string, number>>;
export const options: readonly (readonly [
  string,
  { readonly helpText: string; readonly type: number; readonly defaultIsTrue: boolean },
])[];
export const aliases: readonly (readonly [string, readonly string[]])[];
