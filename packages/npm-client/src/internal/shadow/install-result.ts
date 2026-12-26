import type { InstallResult } from '../../installer.ts';
import type { ShadowSubstitutionPlan } from './planner.ts';

const facts = new WeakMap<
  InstallResult,
  {
    readonly plan: ShadowSubstitutionPlan;
    readonly ownPaths: readonly string[];
  }
>();

export function recordShadowSubstitutionPlanForInstallResult(
  result: InstallResult,
  plan: ShadowSubstitutionPlan,
  ownPaths: readonly string[],
): void {
  if (!Object.isFrozen(plan) || !Object.isFrozen(plan.substitutions)) {
    throw new TypeError('trusted InstallResult shadow plan invariant failed');
  }
  facts.set(result, { plan, ownPaths: Object.freeze([...ownPaths]) });
}

export function shadowSubstitutionPlanForInstallResult(
  result: InstallResult,
): ShadowSubstitutionPlan {
  const installed = facts.get(result);
  if (!installed) {
    throw new TypeError('InstallResult was not produced by the shadow-aware installer boundary');
  }
  return installed.plan;
}

/** Lock paths only rifty asked for: no edge of the project's tree leads to them (ADR-0399 §3). */
export function ownPathsForInstallResult(result: InstallResult): readonly string[] {
  const installed = facts.get(result);
  if (!installed) {
    throw new TypeError('InstallResult was not produced by the shadow-aware installer boundary');
  }
  return installed.ownPaths;
}
