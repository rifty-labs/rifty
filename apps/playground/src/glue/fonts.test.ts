import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PRESETS } from '../presets.ts';
import { EXPRESS_SQLITE_TEMPLATE } from '../templates/express-sqlite.ts';
import { MONO_FONT_STACK } from './fonts.ts';

const themeCss = readFileSync(
  fileURLToPath(new URL('../styles/theme.css', import.meta.url)),
  'utf8',
);
const fontsDir = fileURLToPath(new URL('../../public/fonts/', import.meta.url));
const indexHtml = readFileSync(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8');

describe('playground mono font', () => {
  it('leads the shared mono stack with JetBrains Mono', () => {
    expect(MONO_FONT_STACK.startsWith('"JetBrains Mono"')).toBe(true);
  });

  it('keeps system monospace fallbacks after JetBrains Mono', () => {
    expect(MONO_FONT_STACK).toContain('ui-monospace');
    expect(MONO_FONT_STACK.endsWith('monospace')).toBe(true);
  });

  it('declares JetBrains Mono via self-hosted @font-face, not Roboto Mono', () => {
    expect(themeCss).toContain('font-family: "JetBrains Mono"');
    expect(themeCss).toContain('/fonts/jetbrains-mono.woff2');
    expect(themeCss).not.toContain('Roboto Mono');
  });

  it('points the --rf-font-mono token at JetBrains Mono', () => {
    expect(themeCss).toMatch(/--rf-font-mono:\s*"JetBrains Mono"/);
  });

  it('uses local Inter for controls, separate from the code face (ADR-0747)', () => {
    expect(themeCss).toMatch(/--rf-font-sans:\s*"Inter"/);
    expect(themeCss).toContain('font-family: "Inter"');
    for (const file of ['inter.woff2', 'inter-cyr.woff2']) {
      expect(themeCss).toContain(`/fonts/${file}`);
      expect(existsSync(`${fontsDir}${file}`)).toBe(true);
    }
  });

  it('ships the referenced self-hosted woff2 subsets', () => {
    expect(existsSync(`${fontsDir}jetbrains-mono.woff2`)).toBe(true);
    expect(existsSync(`${fontsDir}jetbrains-mono-cyr.woff2`)).toBe(true);
  });

  it('preloads both local workbench families before the entry bundle', () => {
    expect(indexHtml).toContain('/fonts/jetbrains-mono.woff2');
    expect(indexHtml).toContain('/fonts/inter.woff2');
    expect(indexHtml).toContain("'Inter'");
    expect(indexHtml).not.toContain('roboto-mono');
  });

  it('uses JetBrains Mono in seeded sandbox preview sources', () => {
    const seededSources = [
      ...PRESETS.flatMap((preset) => preset.files?.map((file) => file.content) ?? []),
      EXPRESS_SQLITE_TEMPLATE.entry.content,
      ...Object.values(EXPRESS_SQLITE_TEMPLATE.extraFiles),
    ].join('\n');

    expect(seededSources).toContain('JetBrains Mono');
    expect(seededSources).not.toContain('Inter');
    expect(seededSources).not.toContain('Roboto Mono');
    expect(seededSources).not.toContain("fontFamily = 'ui-monospace, monospace'");
    expect(seededSources).not.toMatch(/font:\s*14px\/1\.55 ui-monospace/);
  });

  it('does not inject single-quoted font families into seeded JS string literals', () => {
    const seededSources = [
      ...PRESETS.flatMap((preset) => preset.files?.map((file) => file.content) ?? []),
    ].join('\n');

    expect(seededSources).not.toContain("font-family:'JetBrains Mono'");
    expect(seededSources).not.toContain("font:600 10px/12px 'JetBrains Mono'");
    expect(seededSources).not.toContain("font:400 12px/16px 'JetBrains Mono'");
  });
});
