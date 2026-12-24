export {
  attestBuiltinShadowSubstitution,
  planAppliedShadowSubstitutions,
  planShadowSubstitutionsFromLockfile,
  registryAcquisitionInstallPath,
  registryShadowEmbeddedSourcesFromLockfile,
  type ShadowSubstitutionPlan,
} from './planner.ts';
export {
  ownTwinsForInstallResult,
  shadowSubstitutionPlanForInstallResult,
} from './install-result.ts';
export { reprojectShadowLockfile } from './runtime-tier.ts';
