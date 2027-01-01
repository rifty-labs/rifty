/**
 * What real tools answer, recorded beside (`<name>.json`) with their versions: those the project
 * names (git 2.53, bash 5.3, node, npm), for coreutils CI's. With these very versions installed the
 * tool is asked live and must say what is recorded; with others the record answers, and the run
 * tells it. Never a skip. Taken by `node tests/fixtures/real-tools/capture.ts <name>`: again when a
 * program or a line of the rows changes. `sh` tells no version: it was dash 0.5.12.
 */
import { deepStrictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const TOOLS = {
  git: [['git'], /^git version (\S+)/],
  // A hook of `#!/bin/bash` runs the first, one of `#!/usr/bin/env bash` the second.
  bash: [['/bin/bash', 'bash'], /^GNU bash, version ([\d.]+)/],
  node: [['node'], /^v(\S+)/],
  npm: [['npm'], /^(\d\S*)/],
  coreutils: [['timeout'], /^timeout \(GNU coreutils\) (\S+)/],
} as const;
type Tool = keyof typeof TOOLS;

export interface Recording<T> {
  readonly versions: Readonly<Partial<Record<Tool, string>>>;
  readonly answers: Readonly<Record<string, T>>;
}
export type Rows<T> = Readonly<Record<string, () => Promise<T>>>;

export const fileOf = (name: string): URL => new URL(`./${name}.json`, import.meta.url);
export const recording = <T>(name: string): Recording<T> =>
  JSON.parse(readFileSync(fileOf(name), 'utf8'));

/** The first tool that is not of its recorded version here, and what it is. */
export function otherTool(versions: Recording<unknown>['versions']): string | undefined {
  for (const [tool, version] of Object.entries(versions)) {
    const [commands, number] = TOOLS[tool as Tool];
    for (const command of commands) {
      const said = spawnSync(command, ['--version'], { encoding: 'utf8' }).stdout?.split('\n')[0];
      const here = number.exec(said ?? '')?.[1];
      if (here !== version) return `${tool} ${version} is not here: ${here ?? (said || 'none')}`;
    }
  }
  return undefined;
}

/** The answer of a row: its record, which the live tool has to repeat where it is of that version. */
export function reference<T>(name: string, rows: Rows<T>): (row: string) => Promise<T> {
  const { versions, answers } = recording<T>(name);
  const other = otherTool(versions);
  console.info(`${name}: ${other ? `by the record, ${other}` : 'live'}`);
  return async (row) => {
    const ask = rows[row];
    const recorded = answers[row];
    if (!ask || recorded === undefined) throw new Error(`${name} has no record of: ${row}`);
    if (other) return recorded;
    const live = await ask();
    deepStrictEqual(
      live,
      recorded,
      `${name}, ${row}: live ${JSON.stringify(live)}, recorded ${JSON.stringify(recorded)}`,
    );
    return recorded;
  };
}
