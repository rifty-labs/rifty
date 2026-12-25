/** `--format` of the git commands that list refs. A field no caller has needed is refused by name. */
import { NotImplementedError } from '@riftydev/io';

export interface FormattedRef {
  /** `refs/…`; anything else, as `(no branch)`, is printed whole by each form of `refname`. */
  readonly ref: string;
  readonly short: string;
  /** The ref a branch follows. */
  readonly follows?: string;
}
type Part = (ref: FormattedRef) => string;

/** Without the first `count` parts of its path, or with the last `-count` alone. */
function withoutLeft(ref: string, count: number): string {
  if (!ref.startsWith('refs/')) return ref;
  return ref.split('/').slice(count).join('/');
}

const FIELDS: readonly [RegExp, (count: number) => Part][] = [
  [/^refname:?$/, () => (at) => at.ref],
  [/^refname:short$/, () => (at) => at.short],
  [/^refname:l?strip=([-+]?\d+)$/, (count) => (at) => withoutLeft(at.ref, count)],
  [/^upstream:?$/, () => (at) => at.follows ?? ''],
];

/** The line a ref makes of `format`; `feature` names the option in a refusal. */
export function refFormat(format: string, feature: string): Part {
  const parts = format.split(/(%%|%\([^)]*\)?|%[\da-f]{2})/i).map((text, i): Part => {
    if (i % 2 === 0) return () => text;
    if (text === '%%') return () => '%';
    if (text.startsWith('%(')) {
      const name = text.slice(2, -1);
      for (const [form, part] of text.endsWith(')') ? FIELDS : []) {
        const found = form.exec(name);
        if (found) return part(Number(found[1]));
      }
      throw new NotImplementedError(feature, text);
    }
    const code = Number.parseInt(text.slice(1), 16);
    // One byte of a character.
    if (code > 0x7f) throw new NotImplementedError(feature, text);
    return () => String.fromCharCode(code);
  });
  return (ref) => parts.map((part) => part(ref)).join('');
}
