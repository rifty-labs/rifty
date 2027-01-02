import { execFile, execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NODE_CLI_EVAL_ORACLE_VERSION } from '../node-parity-runner/src/node-cli-eval.ts';
import {
  browserProof,
  candidateHead,
  changedPathsBetween,
  headProof,
  isDocumentationOnlyPath,
  isProcessPath,
  processOnly,
  queueProof,
  requiresHeavyCi,
} from './ci-change-scope.mjs';
// @ts-expect-error plain .mjs module without type declarations
import { QUEUE_PROOF_JOBS } from './ci-gate.mjs';
// @ts-expect-error plain .mjs module without type declarations
import { STAGES } from './pr-check.mjs';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function commit(cwd: string, message: string): string {
  git(cwd, 'add', '.');
  git(cwd, '-c', 'user.name=Rifty', '-c', 'user.email=rifty@example.test', 'commit', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
}

function jobBlock(workflow: string, job: string): string {
  const marker = `  ${job}:\n`;
  const start = workflow.indexOf(marker);
  expect(start, `${job} job`).toBeGreaterThanOrEqual(0);
  const rest = workflow.slice(start + marker.length);
  const nextJob = rest.search(/^ {2}[a-z][a-z0-9-]*:\n/mu);
  return nextJob === -1 ? rest : rest.slice(0, nextJob);
}

function nodeVersions(job: string): string[] {
  return Array.from(
    job.matchAll(/^\s+node-version:\s+([^#\s]+)(?:\s+#.*)?$/gmu),
    (match) => match[1] ?? '',
  );
}

describe('CI change scope', () => {
  it('allows only explicit documentation paths to skip heavy tests', () => {
    for (const path of [
      'docs/backlog/net/server-address-full-shape.md',
      'docs/landing/handoff/Rifty.dc.html',
      'README.md',
      'packages/runtime-js/CHANGELOG.md',
      'packages/runtime-js/changes/vm-offsets.md',
      'tools/shadow-registry/changes/vm-offsets.md',
      'examples/vite-like-dev/changes/vm-offsets.md',
      'changes/vm-offsets.md',
      'packages/vfs/LICENSE',
      'AGENTS.md',
      'CLAUDE.md',
      '.agents/skills/rifty-refine/SKILL.md',
      '.agents/skills/rifty-to-backlog/SKILL.md',
    ]) {
      expect(isDocumentationOnlyPath(path), path).toBe(true);
    }

    for (const path of [
      '.github/workflows/ci.yml',
      'pnpm-lock.yaml',
      'packages/runtime-js/src/index.ts',
      'packages/runtime-js/src/content.md',
      'packages/runtime-js/src/changes/notes.md',
      'packages/runtime-js/changes/vm-offsets.ts',
      'packages/runtime-js/changes/nested/x.md',
      'changes/codex/foo.md',
      'tests/changes/x.md',
      'tests/e2e/m0-boot.spec.ts',
    ]) {
      expect(isDocumentationOnlyPath(path), path).toBe(false);
    }

    expect(requiresHeavyCi(['docs/ROADMAP.md', 'packages/vfs/README.md'])).toBe(false);
    expect(requiresHeavyCi(['docs/ROADMAP.md', 'packages/vfs/changes/x.md', 'changes/x.md'])).toBe(
      false,
    );
    expect(requiresHeavyCi(['docs/ROADMAP.md', 'packages/vfs/src/index.ts'])).toBe(true);
    expect(requiresHeavyCi([])).toBe(true);
  });

  it('takes the process fast lane only for process files: Markdown of skills, process, backlog, ADRs, fragments', () => {
    for (const path of [
      'AGENTS.md',
      'CLAUDE.md',
      '.agents/skills/rifty-manager/SKILL.md',
      '.agents/skills/rifty-manager/agents/openai.yaml',
      '.claude/skills/rifty-manager',
      '.claude/skills/x/SKILL.md',
      'docs/process/traps.md',
      'docs/process/rules/merge-queue.md',
      'docs/adr/README.md',
      'docs/adr/toolchain-build/0588-native-merge-queue-browser-lanes-once-per-merge-candidate.md',
      'docs/backlog/README.md',
      'docs/backlog/toolchain-build/ci-scope-doc-inputs-skip-tests.md',
      'docs/backlog/epics/ci-throughput-5x/goal.md',
      'docs/backlog/x/reference.md',
      'changes/process-pr-fast-lane.md',
      'packages/runtime-js/changes/vm-offsets.md',
    ]) {
      expect(isProcessPath(path), path).toBe(true);
      expect(isDocumentationOnlyPath(path), `${path} is documentation too`).toBe(true);
    }
    for (const path of [
      // docs, not process: read by tests and product checks
      'README.md',
      'packages/isolate-host/README.md',
      'CHANGELOG.md',
      'docs/ROADMAP.md',
      'docs/public/compat/esbuild-js-api.md',
      'docs/landing/handoff/Rifty.dc.html',
      'docs/backlog/npm-client/reference/npm-11-package-bin-normalization-probe-output.json',
      'docs/backlog/kernel/reference/notes.md',
      'docs/backlog/reference/x.md',
      'docs/backlog/x/data.json',
      'docs/adr/x/fixture.ts',
      'docs/process/run.sh',
      // other types in process dirs: biome lints json/js, a lock basename is a lock carrier
      '.agents/skills/x/scripts/run.mjs',
      '.agents/skills/x/config.json',
      '.agents/skills/x/pnpm-lock.yaml',
      '.agents/skills/x/agents/pnpm-lock.yaml',
      '.claude/settings.json',
      '.claude/skills/x.json',
      'AGENTS.MD',
      'packages/runtime-js/AGENTS.md',
      // code
      '.github/workflows/ci.yml',
      'tools/checks/ci-change-scope.mjs',
      'pnpm-lock.yaml',
      'package.json',
      'packages/runtime-js/src/index.ts',
      'packages/runtime-js/changes/nested/x.md',
    ]) {
      expect(isProcessPath(path), path).toBe(false);
    }
    expect(processOnly(['docs/adr/README.md', '.agents/skills/a/SKILL.md', 'changes/a.md'])).toBe(
      true,
    );
    // mixed with docs or code, or empty: the full gate
    expect(processOnly(['docs/adr/README.md', 'README.md'])).toBe(false);
    expect(processOnly(['docs/adr/README.md', 'tools/checks/pr-check.mjs'])).toBe(false);
    expect(processOnly([])).toBe(false);
  });

  it('classifies process-only, mixed, renamed, deleted and empty diffs (script output)', () => {
    const root = mkdtempSync(join(tmpdir(), 'rifty-ci-scope-'));
    try {
      git(root, 'init', '-b', 'main');
      for (const dir of ['docs/adr', 'docs/process', 'packages/vfs/src', '.agents/skills/a'])
        mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, 'docs/adr/README.md'), 'adr\n');
      writeFileSync(join(root, 'docs/process/traps.md'), 'traps\n');
      writeFileSync(join(root, 'README.md'), 'readme\n');
      writeFileSync(join(root, 'packages/vfs/src/index.ts'), 'export {};\n');
      const base = commit(root, 'base');
      const step = (message: string, change: () => void) => {
        change();
        return commit(root, message);
      };
      const out = (from: string, to: string) => scope(root, ['pull_request', from, to]);
      const process = step('process', () => {
        writeFileSync(join(root, 'docs/adr/README.md'), 'adr 2\n');
        writeFileSync(join(root, '.agents/skills/a/SKILL.md'), 'skill\n');
      });
      expect(out(base, process)).toBe('code=false\nproof=\nprocess=true\nbrowser_proof=\n');
      const deleted = step('delete a process file', () =>
        rmSync(join(root, 'docs/process/traps.md')),
      );
      expect(out(process, deleted)).toBe('code=false\nproof=\nprocess=true\nbrowser_proof=\n');
      const docs = step('process + README', () => {
        writeFileSync(join(root, 'docs/adr/README.md'), 'adr 3\n');
        writeFileSync(join(root, 'README.md'), 'readme 2\n');
      });
      expect(out(deleted, docs)).toBe('code=false\nproof=\nprocess=false\nbrowser_proof=\n');
      const mixed = step('process + code', () => {
        writeFileSync(join(root, 'docs/adr/README.md'), 'adr 4\n');
        writeFileSync(join(root, 'packages/vfs/src/index.ts'), 'export const x = 1;\n');
      });
      expect(out(docs, mixed)).toBe('code=true\nproof=\nprocess=false\nbrowser_proof=\n');
      const unknown = step('unknown path', () => writeFileSync(join(root, 'notes.txt'), 'n\n'));
      expect(out(mixed, unknown)).toBe('code=true\nproof=\nprocess=false\nbrowser_proof=\n');
      const deletedCode = step('delete code', () =>
        rmSync(join(root, 'packages/vfs/src/index.ts')),
      );
      expect(out(unknown, deletedCode)).toBe('code=true\nproof=\nprocess=false\nbrowser_proof=\n');
      // --no-renames: both sides of a move count
      const intoProcess = step('code into a process dir', () =>
        renameSync(join(root, 'notes.txt'), join(root, 'docs/process/notes.md')),
      );
      expect(changedPathsBetween(deletedCode, intoProcess, root)).toEqual([
        'docs/process/notes.md',
        'notes.txt',
      ]);
      expect(out(deletedCode, intoProcess)).toBe(
        'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
      );
      const outOfProcess = step('process file out to code', () =>
        renameSync(join(root, 'docs/process/notes.md'), join(root, 'packages/vfs/src/notes.md')),
      );
      expect(out(intoProcess, outOfProcess)).toBe(
        'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
      );
      // empty diff, an unreadable base, a candidate without a base: the full gate
      expect(out(outOfProcess, outOfProcess)).toBe(
        'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
      );
      expect(out('f'.repeat(40), process)).toBe(
        'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
      );
      expect(scope(root, ['merge_group', base, process])).toBe(
        'code=false\nproof=\nprocess=true\nbrowser_proof=\n',
      );
      expect(scope(root, ['merge_group', '', process])).toBe(
        'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
      );
      // a push is never process-scoped: its full gate or the queue's proof
      expect(scope(root, ['push', '', process])).toBe(
        'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('treats a source-to-docs rename as code-affecting', () => {
    const root = mkdtempSync(join(tmpdir(), 'rifty-ci-scope-'));
    try {
      git(root, 'init', '-b', 'main');
      mkdirSync(join(root, 'packages/runtime-js/src'), { recursive: true });
      mkdirSync(join(root, 'docs/reference'), { recursive: true });
      writeFileSync(join(root, 'packages/runtime-js/src/old.ts'), 'export {};\n');
      const base = commit(root, 'base');

      renameSync(join(root, 'packages/runtime-js/src/old.ts'), join(root, 'docs/reference/old.md'));
      const head = commit(root, 'move source into docs');

      const paths = changedPathsBetween(base, head, root);
      expect(paths).toEqual(['docs/reference/old.md', 'packages/runtime-js/src/old.ts']);
      expect(requiresHeavyCi(paths)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses the merge base so unrelated base-branch code does not taint a docs PR', () => {
    const root = mkdtempSync(join(tmpdir(), 'rifty-ci-scope-'));
    try {
      git(root, 'init', '-b', 'main');
      mkdirSync(join(root, 'docs'), { recursive: true });
      mkdirSync(join(root, 'packages/vfs/src'), { recursive: true });
      writeFileSync(join(root, 'docs/README.md'), 'base\n');
      writeFileSync(join(root, 'packages/vfs/src/index.ts'), 'export {};\n');
      commit(root, 'base');

      git(root, 'switch', '--quiet', '-c', 'docs-pr');
      writeFileSync(join(root, 'docs/README.md'), 'docs change\n');
      const docsHead = commit(root, 'docs');

      git(root, 'switch', '--quiet', 'main');
      writeFileSync(join(root, 'packages/vfs/src/index.ts'), 'export const changed = true;\n');
      const mainHead = commit(root, 'unrelated code on main');

      const paths = changedPathsBetween(mainHead, docsHead, root);
      expect(paths).toEqual(['docs/README.md']);
      expect(requiresHeavyCi(paths)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('gates every heavy matrix behind the classifier and reduces to one stable check', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(workflow).toContain('merge_group:');
    expect(workflow).not.toContain('paths-ignore:');
    expect(workflow).toContain('permissions:\n  contents: read');

    const scope = jobBlock(workflow, 'change-scope');
    expect(scope).toContain('fetch-depth: 0');
    expect(scope).toContain('node tools/checks/ci-change-scope.mjs');

    const lint = jobBlock(workflow, 'lint-and-typecheck');
    // The job runs the pr:check stages: its lanes are STAGES (pr-check.test.ts pins the steps).
    expect(lint).toContain("'--stage static'");
    expect(lint).not.toContain('pnpm pr:check --stage build');
    // One of the pair runs the static stage on every event, docs-only too (PR #443's lock leak
    // still meets the lockfile guard): the PR/push job, or on a merge_group candidate its sibling
    // with the same steps by anchor (ADR-0323 correction 2026-12-07).
    expect(lint).toContain(
      "    if: github.event_name != 'merge_group' && github.event_name != 'workflow_dispatch'\n",
    );
    expect(lint).toContain('    steps: &static-steps\n');
    // A process-only diff runs `pr:check --process`, classified in the job itself (no wait on
    // change-scope); its class is an output the gate compares with change-scope's.
    expect(lint).not.toMatch(/^ {4}needs:/mu);
    expect(lint).toContain('      process: ${{ steps.scope.outputs.process }}');
    expect(lint).toContain("      - id: scope\n        if: github.event_name != 'push'\n");
    expect(lint).toContain(
      'run: node tools/checks/ci-change-scope.mjs "$EVENT_NAME" "$BASE_SHA" "$HEAD_SHA" >> "$GITHUB_OUTPUT"',
    );
    expect(lint).toContain(
      'BASE_SHA: ${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}',
    );
    expect(lint).toContain(
      'HEAD_SHA: ${{ github.event.pull_request.head.sha || github.event.merge_group.head_sha }}',
    );
    expect(lint).toContain(
      "- run: pnpm pr:check ${{ steps.scope.outputs.process == 'true' && '--process' || '--stage static' }}",
    );
    const queueStatic = jobBlock(workflow, 'static-queue');
    expect(queueStatic.trimEnd().split('\n')).toEqual([
      "    if: github.event_name == 'merge_group'",
      '    runs-on: ubuntu-24.04',
      '    timeout-minutes: 90 # as change-scope',
      '    outputs:',
      '      process: ${{ steps.scope.outputs.process }}',
      '    steps: *static-steps',
    ]);
    const build = jobBlock(workflow, 'build');
    expect(build).toContain('pnpm pr:check --stage build');
    // skips on a process-only diff only; a dead change-scope runs it (fail open)
    expect(build).toContain('    needs: change-scope\n');
    expect(build).toContain(
      "    if: ${{ !cancelled() && needs.change-scope.outputs.process != 'true' }}\n",
    );
    for (const lane of [
      'check:compat-drift',
      'check:lockfile-registry',
      'check:internal-hosts',
      'test:docs-contract',
    ]) {
      expect(STAGES.static, lane).toContain(lane);
    }
    expect(STAGES.build).toContain('check:es-floor');
    for (const contract of [
      'apps/playground/src/App.test.ts',
      'packages/service-worker/tests/preview-routing-docs.test.ts',
      'packages/ts-language-service/src/hard-ceil-source.test.ts',
      'tools/checks/esbuild-compat-matrix.test.ts',
      'tests/integration/landing-static.test.ts',
      'tests/integration/prod-npm-registry-proxy.test.ts',
    ]) {
      expect(packageJson.scripts['test:docs-contract'], contract).toContain(contract);
    }

    // the ready mark is the one PR event that runs every lane (ADR-0588 correction 2026-12-28b)
    expect(workflow).toContain(
      'pull_request:\n    types: [opened, synchronize, reopened, ready_for_review]\n',
    );
    expect(workflow).toContain('merge_group:\n    types: [checks_requested]');
    expect(workflow).toContain('push:\n    branches: [main]');
    // the browser probe: no inputs, the ref is the head it runs on
    expect(workflow).toMatch(/\n {2}workflow_dispatch:\n\npermissions:/u);
    expect(scope).toContain('permissions:\n      contents: read\n      actions: read');
    expect(scope).toContain('proof: ${{ steps.classify.outputs.proof }}');
    expect(scope).toContain('browser_proof: ${{ steps.classify.outputs.browser_proof }}');
    expect(scope).toContain(
      'BASE_SHA: ${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}',
    );
    expect(scope).toContain(
      'HEAD_SHA: ${{ github.event.pull_request.head.sha || github.event.merge_group.head_sha || github.sha }}',
    );
    // A bare `needs.*` condition implies success() and silently skips the heavy suite when
    // change-scope dies; !cancelled() + != 'false' fails open to the full gate (ADR-0323 §2,
    // fault class false-fallback); a dead change-scope's empty `proof` runs them too. A
    // non-green static stage withholds them (correction 2026-12-06): the gate reads red.
    // Lanes by event (ADR-0588): node on every PR run and candidate; browser and packed on a PR's
    // ready mark, never on a draft's push; both skip on a push the queue proved.
    // merge_group: the static stage runs beside them, the skipped PR job is a go (2026-12-07).
    // A probe (`workflow_dispatch`, correction 2026-12-19) runs no static stage: its skipped
    // job is a go for the browser lanes only, so the node lane stays off there.
    const waited =
      "(needs.lint-and-typecheck.result == 'success' || github.event_name == 'merge_group' && needs.lint-and-typecheck.result == 'skipped')";
    const waitedOrProbe =
      "(needs.lint-and-typecheck.result == 'success' || (github.event_name == 'merge_group' || github.event_name == 'workflow_dispatch') && needs.lint-and-typecheck.result == 'skipped')";
    const common = `if: \${{ !cancelled() && ${waited} && needs.change-scope.outputs.code != 'false'`;
    const commonBrowser = `if: \${{ !cancelled() && ${waitedOrProbe} && needs.change-scope.outputs.code != 'false'`;
    const notDraft =
      "(github.event_name != 'pull_request' || github.event.action == 'ready_for_review')";
    const browser = `${notDraft} && needs.change-scope.outputs.browser_proof == '' }}`;
    // the packed size and consumer proofs: as the browser lanes, but a probe never stands in for
    // them — a queue candidate always runs them (size is what two green PRs break together)
    expect(jobBlock(workflow, 'packed-consumer')).toContain(
      'needs: [change-scope, lint-and-typecheck]',
    );
    expect(jobBlock(workflow, 'packed-consumer')).toContain(
      `${commonBrowser} && ${notDraft} && needs.change-scope.outputs.proof == '' }}`,
    );
    expect(jobBlock(workflow, 'packed-consumer')).toContain(
      'run: node tests/integration/workbench-packed-consumer.mjs --with-budgets',
    );
    expect(jobBlock(workflow, 'e2e-chromium')).not.toContain('lane: packed');
    expect(jobBlock(workflow, 'unit-and-conformance')).toContain(
      `${common} && needs.change-scope.outputs.proof == '' }}`,
    );
    for (const job of [
      'e2e-chromium',
      'browser-unit-chromium',
      'no-coi-chromium',
      'browser-floor-chromium',
    ]) {
      const block = jobBlock(workflow, job);
      expect(block, job).toContain('needs: [change-scope, lint-and-typecheck]');
      expect(block, job).toContain(`${commonBrowser} && ${browser}`);
    }
    // main's runs go one at a time: a hung job may not hold the next one for GitHub's 6 h
    const jobs = [
      ...workflow.slice(workflow.indexOf('\njobs:\n')).matchAll(/^ {2}([a-z][a-z0-9-]*):$/gmu),
    ].map((m) => m[1] ?? '');
    expect(jobs).toHaveLength(12);
    for (const job of jobs)
      expect(jobBlock(workflow, job), job).toMatch(/^ {4}timeout-minutes: 90\b/mu);
    // a red job is red; one matrix element outside the gate until #2381 (its job still reds)
    expect([...workflow.matchAll(/^ *continue-on-error:.*$/gmu)].map((m) => m[0])).toEqual([
      "    continue-on-error: ${{ matrix.suite == 'parity-facets' }}",
    ]);
    expect(jobBlock(workflow, 'unit-and-conformance')).toContain(
      "continue-on-error: ${{ matrix.suite == 'parity-facets' }}",
    );
    expect(jobBlock(workflow, 'unit-and-conformance')).toContain(
      'needs: [change-scope, lint-and-typecheck]',
    );
    // the event decides, not the draft state: a push to a ready PR reads ready until its bounce
    expect(workflow).not.toMatch(/pull_request\.draft|bounce/u);
    // ready-push.yml: a push after the ready mark returns the PR to draft, so an unreviewed
    // head cannot be enqueued (a draft cannot be).
    const readyPush = readFileSync('.github/workflows/ready-push.yml', 'utf8');
    expect(readyPush).toContain('  pull_request:\n    types: [opened, synchronize]');
    expect(readyPush).toContain('if: ${{ !github.event.pull_request.draft }}');
    expect(readyPush).toContain('contents: write\n  pull-requests: write'); // conversion needs both
    expect(readyPush).not.toMatch(/uses:|checkout/); // the write token never meets PR code
    expect(readyPush).toContain('gh pr ready --undo');
    // The playground-dist consumer also waits on a green build (correction 2026-12-06b);
    // only a run with browser lanes uploads it.
    const deploy = jobBlock(workflow, 'e2e-deploy');
    expect(deploy).toContain('needs: [change-scope, lint-and-typecheck, build]');
    expect(deploy).toContain(
      `if: \${{ !cancelled() && ${waitedOrProbe} && needs.build.result == 'success' && needs.change-scope.outputs.code != 'false' && ${browser}`,
    );
    expect(jobBlock(workflow, 'build')).toContain(
      `- if: \${{ ${notDraft} }}\n        uses: actions/upload-artifact@v4`,
    );

    const gate = jobBlock(workflow, 'ci-gate');
    // The required check's name is held by the run of every lane alone: a draft's gate and a
    // probe's carry others, so neither admits a PR to the queue.
    const name = /^ {4}name: \$\{\{ (.+) \}\}$/mu.exec(gate)?.[1] ?? '';
    const named = (event_name: string, action?: string) =>
      new Function('github', `return ${name}`)({ event_name, event: { action } });
    for (const action of ['opened', 'synchronize', 'reopened'])
      expect(named('pull_request', action), action).toBe('CI draft gate');
    expect(named('pull_request', 'ready_for_review')).toBe('CI gate');
    expect(named('merge_group', 'checks_requested')).toBe('CI gate');
    expect(named('push')).toBe('CI gate');
    expect(named('workflow_dispatch')).toBe('CI probe gate');
    expect(gate).toContain('ACTION: ${{ github.event.action }}');
    expect(gate).toContain('if: ${{ !cancelled() }}');
    // A PR's newer push and a branch's newer probe cancel the older run; a candidate has its own
    // group; pushes to main share one, never cancelled mid-run: one runs, the newest waits.
    expect(workflow).toContain(
      "group: ci-${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || github.event_name == 'workflow_dispatch' && format('probe-{0}', github.ref) || github.event_name == 'push' && 'main' || format('run-{0}', github.run_id) }}\n  cancel-in-progress: ${{ github.event_name != 'push' }}\n",
    );
    expect(gate).toContain('node tools/checks/ci-gate.mjs');
    expect(gate).toContain('EVENT: ${{ github.event_name }}');
    expect(gate).toContain('PROOF: ${{ needs.change-scope.outputs.proof }}');
    expect(gate).toContain('BROWSER_PROOF: ${{ needs.change-scope.outputs.browser_proof }}');
    expect(gate).toContain('PACKED_RESULT: ${{ needs.packed-consumer.result }}');
    expect(jobBlock(workflow, 'change-scope')).not.toMatch(/^ {4}(if|needs):/mu);
    expect(scope).toContain('process: ${{ steps.classify.outputs.process }}');
    expect(gate).toContain('PROCESS: ${{ needs.change-scope.outputs.process }}');
    expect(gate).toContain(
      'STATIC_PROCESS: ${{ needs.lint-and-typecheck.outputs.process || needs.static-queue.outputs.process }}',
    );
    for (const dependency of [
      'change-scope',
      'lint-and-typecheck',
      'static-queue',
      'build',
      'unit-and-conformance',
      'packed-consumer',
      'e2e-chromium',
      'e2e-deploy',
      'browser-unit-chromium',
      'no-coi-chromium',
      'browser-floor-chromium',
    ]) {
      expect(gate, dependency).toContain(`- ${dependency}`);
    }
    // a push's queue proof reads exactly the gate's dependencies (a lane added to one is in both)
    const needs = [...gate.matchAll(/^ {6}- ([a-z0-9-]+)$/gmu)].map((m) => m[1]);
    expect(
      [
        ...QUEUE_PROOF_JOBS.light,
        ...QUEUE_PROOF_JOBS.build,
        ...QUEUE_PROOF_JOBS.skipped,
        ...QUEUE_PROOF_JOBS.always,
        ...QUEUE_PROOF_JOBS.browser,
      ].sort(),
    ).toEqual([...needs.filter((n) => n !== 'change-scope'), 'CI gate'].sort());
  });
});

const SCRIPT = join(process.cwd(), 'tools/checks/ci-change-scope.mjs');
function scope(cwd: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync('node', [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', ...env },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

describe('CI change scope: merge queue (ADR-0588)', () => {
  it('classifies a candidate by its diff against the queue base; fails closed without one', () => {
    const root = mkdtempSync(join(tmpdir(), 'rifty-ci-scope-'));
    try {
      git(root, 'init', '-b', 'main');
      mkdirSync(join(root, 'docs'), { recursive: true });
      mkdirSync(join(root, 'packages/vfs/src'), { recursive: true });
      writeFileSync(join(root, 'docs/README.md'), 'base\n');
      writeFileSync(join(root, 'packages/vfs/src/index.ts'), 'export {};\n');
      const base = commit(root, 'base');
      writeFileSync(join(root, 'docs/README.md'), 'docs candidate\n');
      const docs = commit(root, 'docs candidate');
      writeFileSync(join(root, 'packages/vfs/src/index.ts'), 'export const x = 1;\n');
      const code = commit(root, 'code candidate');

      expect(scope(root, ['merge_group', base, docs])).toBe(
        'code=false\nproof=\nprocess=false\nbrowser_proof=\n',
      );
      expect(scope(root, ['merge_group', docs, code])).toBe(
        'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
      );
      expect(scope(root, ['merge_group', '', code])).toBe(
        'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
      );
      expect(scope(root, ['merge_group', 'f'.repeat(40), docs])).toBe(
        'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('gives a push the full gate when its proof cannot be read', () => {
    const sha = 'a'.repeat(40);
    expect(scope(process.cwd(), ['push', '', sha])).toBe(
      'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
    );
    // an API that answers nothing (closed port): unreadable, full gate
    expect(
      scope(process.cwd(), ['push', '', sha], {
        GITHUB_API_URL: 'http://127.0.0.1:9',
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_TOKEN: 't',
        GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/ci.yml@refs/heads/main',
      }),
    ).toBe('code=true\nproof=\nprocess=false\nbrowser_proof=\n');
  });

  const SHA = 'c'.repeat(40);
  const PATH = '.github/workflows/ci.yml';
  type Job = { name: string; conclusion: string | null };
  const green: Job[] = [
    { name: 'Change scope', conclusion: 'success' },
    { name: 'lint-and-typecheck', conclusion: 'skipped' },
    { name: 'static-queue', conclusion: 'success' },
    { name: 'build', conclusion: 'success' },
    { name: 'unit-and-conformance (run, 1, 2)', conclusion: 'success' },
    { name: 'unit-and-conformance (parity)', conclusion: 'success' },
    { name: 'e2e-chromium (heavy, 1, 2)', conclusion: 'success' },
    { name: 'e2e-chromium (light, 1, 4)', conclusion: 'success' },
    { name: 'packed-consumer', conclusion: 'success' },
    { name: 'e2e-deploy', conclusion: 'success' },
    { name: 'browser-unit-chromium (1)', conclusion: 'success' },
    { name: 'no-coi-chromium (1)', conclusion: 'success' },
    { name: 'browser-floor-chromium', conclusion: 'success' },
    { name: 'CI gate', conclusion: 'success' },
  ];
  const isBrowser = (j: Job) =>
    (QUEUE_PROOF_JOBS.browser as string[]).some((h) => j.name.startsWith(h));
  const heavy = (j: Job) =>
    isBrowser(j) || (QUEUE_PROOF_JOBS.always as string[]).some((h) => j.name.startsWith(h));
  const probed = green.map((j) => (isBrowser(j) ? { ...j, conclusion: 'skipped' } : j));
  const run = { id: 7, event: 'merge_group', head_sha: SHA, path: PATH, run_attempt: 1 };
  const prove = (runs: unknown[], jobs: Job[]) =>
    queueProof(runs, async () => jobs, SHA, PATH) as Promise<{ run: number | null; why: string[] }>;

  it('proves a push by a green merge_group run at the same SHA, every lane green', async () => {
    expect((await prove([run], green)).run).toBe(7);
  });

  it('proves a push by a green docs-only candidate: every node and browser lane skipped', async () => {
    const docs = green.map((j) => (heavy(j) ? { ...j, conclusion: 'skipped' } : j));
    expect((await prove([run], docs)).run).toBe(7);
  });

  it('proves a push by a green candidate that rested on a probe: its browser lanes skipped', async () => {
    expect((await prove([run], probed)).run).toBe(7);
    // the lanes a probe never stands in for, skipped beside it: no proof
    for (const name of ['packed-consumer', 'unit-and-conformance (run, 1, 2)']) {
      const jobs = probed.map((j) => (j.name === name ? { ...j, conclusion: 'skipped' } : j));
      expect((await prove([run], jobs)).run, name).toBeNull();
    }
  });

  it('proves a push by a green process-only candidate: build skipped beside skipped lanes only', async () => {
    const skip = (j: Job) => (heavy(j) || j.name === 'build' ? { ...j, conclusion: 'skipped' } : j);
    expect((await prove([run], green.map(skip))).run).toBe(7);
    // build skipped while the lanes ran: no proof
    const noBuild = green.map((j) => (j.name === 'build' ? { ...j, conclusion: 'skipped' } : j));
    expect((await prove([run], noBuild)).why).toEqual(['merge_group run 7: build']);
  });

  it('finds no proof in another event, SHA or workflow, or a run with a lane not green', async () => {
    for (const other of [
      { ...run, event: 'pull_request' },
      { ...run, event: 'push' },
      { ...run, head_sha: 'd'.repeat(40) },
      { ...run, path: '.github/workflows/nightly.yml' },
    ])
      expect((await prove([other], green)).run, JSON.stringify(other)).toBeNull();
    expect((await prove([], green)).why).toEqual([`no merge_group run of ${PATH} at ${SHA}`]);
    // every proof job: failed, cancelled, skipped, missing → no proof; one matrix child is enough;
    // the PR-run static job on a candidate: any conclusion but skipped → no proof
    for (const [i, j] of green.entries()) {
      if (j.name === 'Change scope') continue;
      const off = (QUEUE_PROOF_JOBS.skipped as string[]).includes(j.name) ? 'success' : 'skipped';
      for (const conclusion of ['failure', 'cancelled', off, null]) {
        const jobs = green.map((x, k) => (k === i ? { ...x, conclusion } : x));
        expect((await prove([run], jobs)).run, `${j.name} ${conclusion}`).toBeNull();
      }
      expect(
        (
          await prove(
            [run],
            green.filter((_, k) => k !== i),
          )
        ).run,
        `${j.name} missing`,
      ).toBe(
        // a lane with two matrix children keeps one
        green.filter((x) => x.name.split(' (')[0] === j.name.split(' (')[0]).length > 1 ? 7 : null,
      );
    }
    // lanes half skipped: neither the full gate nor a docs-only candidate
    const half = green.map((j) =>
      j.name.startsWith('e2e-') ? { ...j, conclusion: 'skipped' } : j,
    );
    expect((await prove([run], half)).run).toBeNull();
  });

  // The live path: `main` reads the runs API (a local HTTP server stands in for GitHub, the
  // external boundary) and prints the proof the gate rests on.
  async function liveScope(
    args: string[],
    api: (path: string) => unknown,
    cwd = process.cwd(),
  ): Promise<string> {
    const server = createServer((req, res) => {
      const body = api(req.url ?? '');
      res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body ?? {}));
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    try {
      const { port } = server.address() as AddressInfo;
      return await new Promise((ok, fail) =>
        execFile(
          'node',
          [SCRIPT, ...args],
          {
            cwd,
            encoding: 'utf8',
            env: {
              PATH: process.env.PATH ?? '',
              GITHUB_API_URL: `http://127.0.0.1:${port}`,
              GITHUB_REPOSITORY: 'o/r',
              GITHUB_TOKEN: 't',
              GITHUB_WORKFLOW_REF: `o/r/${PATH}@refs/heads/main`,
            },
          },
          (error, stdout) => (error ? fail(error) : ok(stdout)),
        ),
      );
    } finally {
      server.close();
    }
  }
  const pushScope = (api: (path: string) => unknown) => liveScope(['push', '', SHA], api);
  type Run = { id: number; event: string; head_sha: string; path: string; run_attempt?: number };
  /** GitHub's answers: a workflow's runs by head SHA, a run's jobs by its id; else 404. */
  const github =
    (runs: Run[], jobsOf: Record<number, Job[]>, total?: number) =>
    (url: string): unknown => {
      const sha =
        /^\/repos\/o\/r\/actions\/workflows\/ci\.yml\/runs\?head_sha=(\w+)&per_page=100$/u.exec(
          url,
        )?.[1];
      if (sha) {
        const at = runs.filter((r) => r.head_sha === sha);
        return { total_count: total ?? at.length, workflow_runs: at };
      }
      const id = /^\/repos\/o\/r\/actions\/runs\/(\d+)\/jobs\?per_page=100$/u.exec(url)?.[1];
      const jobs = id === undefined ? undefined : jobsOf[Number(id)];
      return jobs && { total_count: jobs.length, jobs };
    };
  const runsApi = (runs: Run[], jobs: Job[], total?: number) => github(runs, { 7: jobs }, total);

  it('prints the proving run id on a push the queue proved (live API path)', async () => {
    expect(await pushScope(runsApi([run], green))).toBe(
      'code=true\nproof=7\nprocess=false\nbrowser_proof=7\n',
    );
  });

  it('prints no proof when the live API shows none, a red gate or a short page', async () => {
    expect(await pushScope(runsApi([], green))).toBe(
      'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
    );
    const red = green.map((j) => (j.name === 'CI gate' ? { ...j, conclusion: 'failure' } : j));
    expect(await pushScope(runsApi([run], red))).toBe(
      'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
    );
    expect(await pushScope(runsApi([{ ...run, path: `${PATH}@refs/heads/main` }], green))).toBe(
      'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
    );
    // more runs than one page served: unreadable, full gate
    expect(await pushScope(runsApi([run], green, 101))).toBe(
      'code=true\nproof=\nprocess=false\nbrowser_proof=\n',
    );
  });

  it('takes the first proving run among several (a red attempt beside a green one)', async () => {
    const red = { ...run, id: 6 };
    const jobsOf = async (id: number) =>
      id === 6
        ? green.map((j) => (j.name === 'CI gate' ? { ...j, conclusion: 'failure' } : j))
        : green;
    const out = await queueProof([red, run], jobsOf, SHA, PATH);
    expect(out.run).toBe(7);
    expect(out.why).toEqual(['merge_group run 6: CI gate']);
  });

  // A candidate whose PR head has a green browser probe does not repeat the browser lanes
  // (ADR-0588 correction 2026-12-28); main's push runs them.
  const probe = { id: 5, event: 'workflow_dispatch', head_sha: SHA, path: PATH, run_attempt: 1 };
  const probeJobs: Job[] = green.map((j) =>
    j.name === 'CI gate'
      ? { name: 'CI probe gate', conclusion: 'success' }
      : j.name === 'static-queue' || j.name.startsWith('unit-')
        ? { ...j, conclusion: 'skipped' }
        : j,
  );
  const probing = (runs: unknown[], jobsOf: Record<number, Job[]> = { 5: probeJobs }) =>
    headProof(runs, async (id: number) => jobsOf[id] ?? [], SHA, PATH) as Promise<{
      run: number | null;
      why: string[];
    }>;
  const but = (jobs: Job[], name: string, conclusion: string | null) =>
    jobs.map((j) => (j.name === name ? { ...j, conclusion } : j));

  // The ready mark's run is the check the queue admitted the PR on: whatever attempt, whatever a
  // probe says. A run from before 2026-12-28b has a green `CI gate` over skipped browser lanes.
  const readyRun = { ...probe, id: 9, event: 'pull_request', run_attempt: 2 };
  const readyJobs = green.map((j) =>
    j.name === 'lint-and-typecheck'
      ? { ...j, conclusion: 'success' }
      : j.name === 'static-queue'
        ? { ...j, conclusion: 'skipped' }
        : j,
  );
  it("takes the head's green full PR run; a light one with a green `CI gate`, or a red one, never", async () => {
    expect((await probing([readyRun], { 9: readyJobs })).run).toBe(9);
    const red = but(probeJobs, 'CI probe gate', 'failure');
    expect((await probing([probe, readyRun], { 5: red, 9: readyJobs })).run).toBe(9);
    const light = readyJobs.map((j) => (isBrowser(j) ? { ...j, conclusion: 'skipped' } : j));
    expect((await probing([readyRun], { 9: light })).run).toBeNull();
    for (const j of readyJobs)
      if (isBrowser(j) || j.name === 'CI gate')
        for (const conclusion of ['failure', 'cancelled', 'skipped', null])
          expect(
            (await probing([readyRun], { 9: but(readyJobs, j.name, conclusion) })).run,
            `${j.name} ${conclusion}`,
          ).toBeNull();
    // the light run beside a green probe: the probe stands, as before
    expect((await probing([readyRun, probe], { 5: probeJobs, 9: light })).run).toBe(5);
  });

  it("takes a green probe of the PR's own head", async () => {
    expect(await probing([probe])).toEqual({ run: 5, why: [] });
    // a branch cut before `packed-consumer` was a job of its own ran it as an e2e-chromium lane
    const old = probeJobs.map((j) =>
      j.name === 'packed-consumer' ? { ...j, name: 'e2e-chromium (packed)' } : j,
    );
    expect((await probing([probe], { 5: old })).run).toBe(5);
  });

  it('takes no probe of another head, workflow or event, no red, cancelled, unfinished or re-run one', async () => {
    expect((await probing([])).why).toEqual([`no browser run of ${SHA}`]);
    for (const other of [
      { ...probe, head_sha: 'd'.repeat(40) },
      { ...probe, path: '.github/workflows/nightly.yml' },
      { ...probe, event: 'push' },
    ])
      expect((await probing([other])).why, JSON.stringify(other)).toEqual([
        `no browser run of ${SHA}`,
      ]);
    // the verdict, and every browser job: not a success → no proof
    for (const j of probeJobs) {
      if (!isBrowser(j) && j.name !== 'CI probe gate') continue;
      for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out', null])
        expect(
          (await probing([probe], { 5: but(probeJobs, j.name, conclusion) })).run,
          `${j.name} ${conclusion}`,
        ).toBeNull();
    }
    for (const lane of QUEUE_PROOF_JOBS.browser as string[])
      expect(
        (await probing([probe], { 5: probeJobs.filter((j) => !j.name.startsWith(lane)) })).run,
        `${lane} missing`,
      ).toBeNull();
    // cancelled before its gate started: listed under the name's raw expression
    expect(
      (await probing([probe], { 5: probeJobs.filter((j) => j.name !== 'CI probe gate') })).run,
    ).toBeNull();
    for (const run_attempt of [2, 3])
      expect((await probing([{ ...probe, run_attempt }])).run).toBeNull();
  });

  it('a red probe of the head is not outvoted by a green one; a cancelled one has no vote', async () => {
    const second = { ...probe, id: 6 };
    const red = but(probeJobs, 'CI probe gate', 'failure');
    for (const runs of [
      [probe, second],
      [second, probe],
    ])
      expect((await probing(runs, { 5: red, 6: probeJobs })).run).toBeNull();
    const cut = probeJobs.filter((j) => j.name !== 'CI probe gate');
    expect((await probing([probe, second], { 5: cut, 6: probeJobs })).run).toBe(6);
    // cancelled (a second probe cancels the branch's first) once a lane was red: red all the same
    for (const conclusion of ['failure', 'timed_out'])
      expect(
        (
          await probing([probe, second], {
            5: but(cut, 'no-coi-chromium (1)', conclusion),
            6: probeJobs,
          })
        ).run,
        conclusion,
      ).toBeNull();
    expect(
      (
        await probing([probe, second], {
          5: but(cut, 'no-coi-chromium (1)', 'cancelled'),
          6: probeJobs,
        })
      ).run,
    ).toBe(6);
  });

  /**
   * main M; a PR branch cut from it (H = its head); `candidate` = the queue's merge of H on M.
   * `land` merges a branch of one commit into main as the queue does.
   */
  async function queueRepo(use: (r: ReturnType<typeof build>) => Promise<void>) {
    const root = mkdtempSync(join(tmpdir(), 'rifty-ci-queue-'));
    try {
      await use(build(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  function build(root: string) {
    git(root, 'init', '-b', 'main');
    git(root, 'config', 'user.name', 'Rifty');
    git(root, 'config', 'user.email', 'rifty@example.test');
    writeFileSync(join(root, 'code.ts'), 'export {};\n');
    const main = commit(root, 'base');
    let n = 0;
    const land = (path: string) => {
      const base = git(root, 'rev-parse', 'main');
      git(root, 'switch', '--quiet', '-c', `pr-${++n}`, main);
      writeFileSync(join(root, path), `${n}\n`);
      const head = commit(root, `change ${n}`);
      git(root, 'switch', '--quiet', 'main');
      git(root, 'merge', '--quiet', '--no-ff', '-m', `Merge pull request #${n}`, head);
      return { base, head, candidate: git(root, 'rev-parse', 'HEAD') };
    };
    return { root, main, land };
  }

  it("reads the PR's head off the candidate: the second parent of a merge on the queue's base", () =>
    queueRepo(async ({ root, main, land }) => {
      const a = land('a.ts');
      expect(candidateHead(a.base, a.candidate, root)).toBe(a.head);
      const b = land('b.ts');
      expect(candidateHead(b.base, b.candidate, root)).toBe(b.head);
      // two PRs in one group, a squash or rebase merge, an unknown commit: no head, no guess
      expect(candidateHead(a.base, b.candidate, root)).toBeNull();
      expect(candidateHead(main, a.head, root)).toBeNull();
      expect(candidateHead(a.base, 'f'.repeat(40), root)).toBeNull();
      const octopus = git(
        root,
        'commit-tree',
        `${a.candidate}^{tree}`,
        ...['-m', 'octopus'],
        ...[a.base, a.head, b.head].flatMap((p) => ['-p', p]),
      );
      expect(candidateHead(a.base, octopus, root)).toBeNull();
    }));

  it('candidate, live: a green probe of its PR head skips the browser lanes; anything else runs them', () =>
    queueRepo(async ({ root, land }) => {
      const { base, head, candidate } = land('a.ts');
      const args = ['merge_group', base, candidate];
      const at = { ...probe, head_sha: head };
      const full = 'code=true\nproof=\nprocess=false\nbrowser_proof=\n';
      expect(await liveScope(args, github([at], { 5: probeJobs }), root)).toBe(
        'code=true\nproof=\nprocess=false\nbrowser_proof=5\n',
      );
      for (const [name, api] of [
        ['none', github([], {})],
        ['red', github([at], { 5: but(probeJobs, 'CI probe gate', 'failure') })],
        ['another head', github([{ ...at, head_sha: base }], { 5: probeJobs })],
        ['the candidate itself', github([{ ...at, head_sha: candidate }], { 5: probeJobs })],
        ['a server that ignores the filter', () => ({ total_count: 1, workflow_runs: [probe] })],
        ['a short page', github([at], { 5: probeJobs }, 101)],
        ['jobs unreadable', github([at], {})],
        [
          'a short page of jobs',
          (url: string) =>
            url.includes('/jobs?') ? { total_count: 101, jobs: probeJobs } : github([at], {})(url),
        ],
        ['API down', () => undefined],
      ] as const)
        expect(await liveScope(args, api, root), name).toBe(full);
      // no token (the static job classifies too): no lookup
      expect(scope(root, args)).toBe(full);
    }));

  it('candidate, live: a documentation-only one reads no probe', () =>
    queueRepo(async ({ root, land }) => {
      const { base, candidate } = land('README.md');
      const asked: string[] = [];
      const out = await liveScope(
        ['merge_group', base, candidate],
        (u) => void asked.push(u),
        root,
      );
      expect(out).toBe('code=false\nproof=\nprocess=false\nbrowser_proof=\n');
      expect(asked).toEqual([]);
    }));

  // Main's runs replace one another while waiting: a documentation push may stand for a code push
  // whose run was replaced. It owes the browser lanes unless main's code at it already passed them.
  it('push, live: the browser lanes run unless they passed on this tree or one only documentation away', () =>
    queueRepo(async ({ root, land }) => {
      const code = land('a.ts').candidate;
      const docs = land('README.md').candidate;
      const more = land('CHANGELOG.md').candidate;
      const mg = (id: number, sha: string) => ({ ...run, id, head_sha: sha });
      const push = (id: number, sha: string) => ({ ...mg(id, sha), event: 'push' });
      const docsJobs = green.map((j) => (heavy(j) ? { ...j, conclusion: 'skipped' } : j));
      const pushJobs = green.map((j) =>
        heavy(j) && !isBrowser(j) ? { ...j, conclusion: 'skipped' } : j,
      );
      const queue = [mg(11, code), mg(12, docs), mg(13, more)];
      const queueJobs = { 11: probed, 12: docsJobs, 13: docsJobs };
      const at = (sha: string, runs: Run[], jobs: Record<number, Job[]>) =>
        liveScope(['push', '', sha], github([...queue, ...runs], { ...queueJobs, ...jobs }), root);
      const out = (proof: number, browser: number | '') =>
        `code=true\nproof=${proof}\nprocess=false\nbrowser_proof=${browser}\n`;

      // the candidate rested on a probe: main owes the browser lanes, node and packed are proven
      expect(await at(code, [], {})).toBe(out(11, ''));
      // the candidate ran them itself: nothing owed, also by the documentation pushes after it
      expect(await at(code, [], { 11: green })).toBe(out(11, 11));
      expect(await at(more, [], { 11: green })).toBe(out(13, 11));
      // the code push's own run passed them
      const passed = [push(21, code)];
      expect(await at(docs, passed, { 21: pushJobs })).toBe(out(12, 21));
      expect(await at(more, passed, { 21: pushJobs })).toBe(out(13, 21));
      // that run was replaced while waiting (no job), failed, or is a probe of main: still owed
      expect(await at(docs, passed, { 21: [] })).toBe(out(12, ''));
      expect(await at(docs, passed, { 21: but(pushJobs, 'no-coi-chromium (1)', 'failure') })).toBe(
        out(12, ''),
      );
      expect(await at(docs, passed, { 21: but(pushJobs, 'CI gate', 'failure') })).toBe(out(12, ''));
      expect(
        await at(docs, [{ ...push(21, code), event: 'workflow_dispatch' }], { 21: pushJobs }),
      ).toBe(out(12, ''));
      // a run re-run into green is no reading of main; another workflow's or commit's is not one either
      for (const other of [
        { ...push(21, code), run_attempt: 2 },
        { ...push(21, code), path: '.github/workflows/nightly.yml' },
      ])
        expect(await at(docs, [other], { 21: pushJobs }), JSON.stringify(other)).toBe(out(12, ''));
      expect(
        await liveScope(
          ['push', '', docs],
          (url) =>
            url.includes('/runs?') && url.includes(code)
              ? { total_count: 1, workflow_runs: [push(21, 'e'.repeat(40))] }
              : github(queue, { ...queueJobs, 21: pushJobs })(url),
          root,
        ),
      ).toBe(out(12, ''));
      // code landed on a tree whose lanes passed: a new tree, owed
      const next = land('b.ts').candidate;
      expect(
        await liveScope(
          ['push', '', next],
          github([mg(14, next), ...queue, ...passed], { ...queueJobs, 14: probed, 21: pushJobs }),
          root,
        ),
      ).toBe(out(14, ''));
      // unreadable further back: the queue's proof stands, the browser lanes run
      expect(await at(docs, passed, {})).toBe(out(12, ''));
    }));

  it('push: the look-back ends at a code change and at a bound', async () => {
    const none = async () => [];
    const walk = (parentOf: (sha: string) => string | null) => {
      const seen: string[] = [];
      return browserProof(
        SHA,
        async (sha: string) => {
          seen.push(sha);
          return [];
        },
        none,
        PATH,
        parentOf,
      ).then((found: number | null) => ({ found, seen: seen.length }));
    };
    expect(await walk(() => null)).toEqual({ found: null, seen: 1 });
    expect(await walk((sha) => `${sha}0`)).toEqual({ found: null, seen: 20 });
  });
});

describe('CI Node CLI eval oracle', () => {
  it('pins every workflow Node to the frozen oracle patch: one Node everywhere', () => {
    const version = NODE_CLI_EVAL_ORACLE_VERSION.replace(/^v/u, '');
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    const crossBrowser = readFileSync('.github/workflows/ci-cross-browser.yml', 'utf8');

    for (const job of [
      'unit-and-conformance',
      'packed-consumer',
      'e2e-chromium',
      'e2e-deploy',
      'build',
    ]) {
      expect(nodeVersions(jobBlock(ci, job)), job).toEqual([version]);
    }
    expect(nodeVersions(jobBlock(crossBrowser, 'e2e'))).toEqual([version]);
    for (const file of readdirSync('.github/workflows')) {
      const text = readFileSync(join('.github/workflows', file), 'utf8');
      const pins = nodeVersions(text);
      // a workflow without Node (ready-push.yml: gh only) pins none
      if (pins.length === 0) expect(text, file).not.toMatch(/setup-node|\bnode |\bpnpm /u);
      else expect(new Set(pins), file).toEqual(new Set([version]));
    }
    expect(readFileSync('netlify.toml', 'utf8')).toContain(`NODE_VERSION = "${version}"`);
  });
});

describe('artifact downloads (issue #1432)', () => {
  it('the gate and the deploy lane retry through the repo action, whose last attempt is the verdict', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    for (const [job, what] of [
      ['ci-gate', 'pattern: test-ids-*'],
      ['e2e-deploy', 'name: playground-dist'],
    ] as const) {
      const steps = jobBlock(workflow, job).split(/\n {6}- /u);
      const downloads = steps.filter((step) => step.includes('/download-artifact'));
      expect(downloads, job).toHaveLength(1);
      expect(downloads[0], job).toContain('uses: ./.github/actions/download-artifact');
      expect(downloads[0], job).toContain(what);
      expect(downloads[0], job).not.toContain('continue-on-error');
    }
    expect(jobBlock(workflow, 'ci-gate')).not.toContain('continue-on-error');
    const action = readFileSync('.github/actions/download-artifact/action.yml', 'utf8');
    const steps = action.split(/\n {4}- /u).slice(2);
    const shape = steps.map((step) => [
      /^id: (\w+)$/mu.exec(step.replace(/^ +/gmu, ''))?.[1],
      /if: steps\.(\w+)\.outcome == 'failure'/u.exec(step)?.[1],
      /(?:uses|run): (.+)/u.exec(step)?.[1],
      step.includes('continue-on-error: true') ? 'forgiven' : 'verdict',
    ]);
    const download = 'actions/download-artifact@v4';
    expect(shape).toEqual([
      ['first', undefined, download, 'forgiven'],
      [undefined, 'first', 'rm -rf -- "$DEST" && sleep 10', 'verdict'],
      ['second', 'first', download, 'forgiven'],
      [undefined, 'second', 'rm -rf -- "$DEST" && sleep 30', 'verdict'],
      [undefined, 'second', download, 'verdict'],
    ]);
  });
});

describe('Netlify previews', () => {
  it('build only for a ready, code-affecting PR; push deploys always', () => {
    const netlify = readFileSync('.github/workflows/netlify.yml', 'utf8');
    const scope = jobBlock(netlify, 'change-scope');
    expect(scope).toContain('!github.event.pull_request.draft');
    expect(scope).toContain('fetch-depth: 0');
    expect(scope).toContain('node tools/checks/ci-change-scope.mjs pull_request');
    for (const job of ['deploy-playground', 'deploy-landing']) {
      const block = jobBlock(netlify, job);
      expect(block, job).toContain('needs: change-scope');
      expect(block, job).toContain(
        "if: ${{ !cancelled() && (github.event_name == 'push' || needs.change-scope.outputs.code == 'true') }}",
      );
    }
  });
});
