import type { InstallResult } from '../../installer.ts';
import type { ShadowSubstitutionPlan } from './planner.ts';

const facts = new WeakMap<
  InstallResult,
  {
    readonly plan: ShadowSubstitutionPlan;
    readonly ownTwins: readonly string[];
  }
>();

export function recordShadowSubstitutionPlanForInstallResult(
  result: InstallResult,
  plan: ShadowSubstitutionPlan,
  ownTwins: ReadonlySet<string>,
): void {
  if (!Object.isFrozen(plan) || !Object.isFrozen(plan.substitutions)) {
    throw new TypeError('trusted InstallResult shadow plan invariant failed');
  }
  facts.set(result, { plan, ownTwins: Object.freeze([...ownTwins]) });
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

/** Packages only rifty asked for: no edge of npm's leads to them. */
export function ownTwinsForInstallResult(result: InstallResult): readonly string[] {
  const installed = facts.get(result);
  if (!installed) {
    throw new TypeError('InstallResult was not produced by the shadow-aware installer boundary');
  }
  return installed.ownTwins;
}
