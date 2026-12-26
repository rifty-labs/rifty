/** Throws on ES module syntax and on a text it cannot read. */
export function parse(source: string): { exports: string[]; reexports: string[] };
