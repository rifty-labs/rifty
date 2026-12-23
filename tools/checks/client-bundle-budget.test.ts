import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CLIENT_BUNDLE_BOOT_BUDGETS,
  CLIENT_BUNDLE_BUDGETS,
  assertClientBundleBudgets,
} from './client-bundle-budget.mjs';

const evidence = JSON.parse(
  readFileSync(
    new URL(
      '../../docs/backlog/toolchain-build/reference/client-bundle-budget-evidence.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  leaked: Snapshot;
  cleaned: Snapshot;
};
interface Snapshot {
  report: {
    rows: Array<{
      name: string;
      min: number;
      gzip: number;
      eager: string[];
      compiler: string[];
      runner?: { min: number; gzip: number; eager: string[] };
    }>;
  };
  boot: { rows: Array<{ name: string; requests: string[] }> };
}

describe('CI client bundle budgets against real packed reports', () => {
  it('admits cleaned artifacts; the page and the service worker with at least 50% headroom', () => {
    expect(Object.keys(CLIENT_BUNDLE_BUDGETS)).toEqual(['main', 'sw', 'generic', 'toolchain']);
    const { report, boot } = evidence.cleaned;
    expect(() => assertClientBundleBudgets(report, boot)).not.toThrow();
    // The Workers' bundles are held near their size instead (2026-12-23, `client-bundle-budget.mjs`).
    for (const name of ['main', 'sw'] as const) {
      const limits = CLIENT_BUNDLE_BUDGETS[name];
      const row = report.rows.find((row) => row.name === name);
      expect(row).toBeDefined();
      expect(limits.min).toBeGreaterThanOrEqual((row?.min ?? Number.POSITIVE_INFINITY) * 1.5);
      expect(limits.gzip).toBeGreaterThanOrEqual((row?.gzip ?? Number.POSITIVE_INFINITY) * 1.5);
    }
  });

  it('rejects every remeasured io/TypeScript leak on both byte metrics and preserves compiler guard', () => {
    const { report, boot } = evidence.leaked;
    for (const name of Object.keys(CLIENT_BUNDLE_BUDGETS)) {
      for (const metric of ['min', 'gzip']) {
        expect(() => assertClientBundleBudgets(report, boot)).toThrow(`${name}: ${metric} `);
      }
    }
    for (const name of ['generic', 'toolchain']) {
      expect(() => assertClientBundleBudgets(report, boot)).toThrow(`${name}: TypeScript compiler`);
    }
  });

  it('rejects missing artifacts, provenance and boot observations', () => {
    for (const name of Object.keys(CLIENT_BUNDLE_BUDGETS)) {
      const { report, boot } = structuredClone(evidence.cleaned);
      report.rows = report.rows.filter((row) => row.name !== name);
      expect(() => assertClientBundleBudgets(report, boot)).toThrow(
        `${name}: expected one artifact`,
      );
    }
    for (const name of ['generic', 'toolchain']) {
      const { report, boot } = structuredClone(evidence.cleaned);
      for (const row of report.rows) if (row.name === name) row.compiler = [];
      expect(() => assertClientBundleBudgets(report, boot)).toThrow(
        `${name}: missing compiler provenance`,
      );
      expect(() =>
        assertClientBundleBudgets(evidence.cleaned.report, {
          rows: boot.rows.filter((row) => row.name !== name),
        }),
      ).toThrow(`${name}: missing browser boot observation`);
    }
  });

  it('rejects undercounting an actually requested QuickJS bootstrap JS output', () => {
    const { report, boot } = structuredClone(evidence.cleaned);
    const generic = report.rows.find((row) => row.name === 'generic');
    const dynamic = generic?.eager.find((path) => path.includes('emscripten-module.browser'));
    expect(dynamic).toBeDefined();
    if (!generic || !dynamic) throw new Error('Recorded QuickJS JS bootstrap missing');
    generic.eager = generic.eager.filter((path) => path !== dynamic);
    expect(() => assertClientBundleBudgets(report, boot)).toThrow(`unaccounted boot JS ${dynamic}`);
  });

  // ADR-0620: the no-COI owner asks for what runs a program beside opening, before ready.
  it('admits the runner asked for before ready outside the start set, never the compiler in it', () => {
    const toolchain = (snapshot: Snapshot) => {
      const row = snapshot.report.rows.find((row) => row.name === 'toolchain');
      if (row?.runner === undefined) throw new Error('Recorded toolchain runner missing');
      return { row, runner: row.runner };
    };
    const { row, runner } = toolchain(evidence.cleaned);
    const asked = evidence.cleaned.boot.rows
      .filter((observation) => observation.name === 'toolchain')
      .flatMap((observation) => observation.requests)
      .filter((path) => runner.eager.includes(path));
    expect(asked.length).toBeGreaterThan(0);
    expect(row.min + runner.min).toBeGreaterThan(CLIENT_BUNDLE_BUDGETS.toolchain.min);
    expect(asked.filter((path) => row.eager.includes(path))).toEqual([]);

    const unreported = structuredClone(evidence.cleaned);
    toolchain(unreported).runner.eager = [];
    expect(() => assertClientBundleBudgets(unreported.report, unreported.boot)).toThrow(
      `toolchain: unaccounted boot JS ${asked[0]}`,
    );
    const { min, gzip } = CLIENT_BUNDLE_BOOT_BUDGETS.toolchain;
    expect(row.min + runner.min).toBeLessThanOrEqual(min);
    expect(row.gzip + runner.gzip).toBeLessThanOrEqual(gzip);
    for (const metric of ['min', 'gzip'] as const) {
      const grown = structuredClone(evidence.cleaned);
      const grownRunner = toolchain(grown).runner;
      grownRunner[metric] = CLIENT_BUNDLE_BOOT_BUDGETS.toolchain[metric] - row[metric] + 1;
      expect(() => assertClientBundleBudgets(grown.report, grown.boot)).toThrow(
        `toolchain: start set + runner ${metric} ${CLIENT_BUNDLE_BOOT_BUDGETS.toolchain[metric] + 1} B exceeds`,
      );
    }
    const unmeasured = structuredClone(evidence.cleaned);
    (toolchain(unmeasured).row as { runner?: unknown }).runner = undefined;
    expect(() => assertClientBundleBudgets(unmeasured.report, unmeasured.boot)).toThrow(
      'toolchain: missing runner',
    );
    const compiled = structuredClone(evidence.cleaned);
    const leaked = toolchain(compiled);
    leaked.runner.eager.push(leaked.row.compiler[0] as string);
    expect(() => assertClientBundleBudgets(compiled.report, compiled.boot)).toThrow(
      'toolchain: TypeScript compiler in what runs a program',
    );
  });
});
