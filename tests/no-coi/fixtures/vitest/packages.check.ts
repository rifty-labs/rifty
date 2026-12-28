import { nanoid } from 'nanoid';
import semver from 'semver';
import { describe, expect, it, vi } from 'vitest';

describe('packages', () => {
  it('ES module', () => {
    expect(nanoid(5)).toHaveLength(5);
  });
  it('CommonJS', () => {
    const major = vi.fn(semver.major);
    expect(major('3.2.1')).toBe(3);
    expect(major).toHaveBeenCalledOnce();
  });
});
