/**
 * The install record's name (ADR-0261): `<root>/node_modules/.rifty-install-stamp.json`. The Workbench
 * guards that place; a copy of a tree leaves a record out there (runtime-js `fs.cp`, the shell's `cp`).
 */
export const INSTALL_RECORD_NAME = '.rifty-install-stamp.json';
/** Its place below a project root. */
export const INSTALL_RECORD_SUFFIX = `/node_modules/${INSTALL_RECORD_NAME}`;

/** A normalized absolute path at a record's place, or below it. */
export function isInstallRecordPath(normalized: string): boolean {
  const at = INSTALL_RECORD_SUFFIX;
  return normalized === at || normalized.endsWith(at) || normalized.includes(`${at}/`);
}

/**
 * What a tree's copy leaves out: a record (`source`: the entry's place on disk, no link on the way)
 * bound for a record's place (`target`: the one the guard refused, or would).
 */
export function isInstallRecordCopy(source: string, target: string): boolean {
  return isInstallRecordPath(source) && isInstallRecordPath(target);
}
