/** What the one owner of the install stamp, `install-stamp-authority.ts`, takes and answers. */
import type { PersistFailureReport } from '@riftydev/vfs';
import type { InstallStampCheck, InstallStampCheckInput } from './install-stamp-reading.ts';
import type { InstallStamp } from './install-stamp.ts';

export interface InstallStampIdentity {
  readonly root: string;
  readonly slug: string;
  /** Exact installer input; no flattened-map identity is accepted. */
  readonly packageJsonText: string;
}

export interface InstallStampClaim {
  readonly root: string;
  readonly slug: string;
  readonly epoch: string;
  /** Exact prior on-disk claim owner, sampled before this demotion. */
  readonly priorSlug?: string;
  /** Storage has the whole tree that claim is of, whatever package.json says now. */
  readonly keptTree?: true;
}

export type InstallStampPromotionResult =
  | { readonly status: 'trusted'; readonly stamp: InstallStamp }
  | { readonly status: 'stale' }
  | {
      readonly status: 'refused';
      readonly reason:
        | 'guarded-scope-not-durable'
        | 'claim-not-durable'
        | 'identity-drift'
        | 'tree-missing'
        | 'claim-replaced'
        | 'flush-failed'
        | 'write-failed'
        | 'revocation-not-durable';
      readonly error?: string;
      readonly report?: PersistFailureReport;
    };

export interface InstallStampTransitionOptions {
  readonly flush?: () => Promise<PersistFailureReport | undefined>;
}

export interface InstallStampDemoteOptions extends InstallStampTransitionOptions {
  /** Only package.json is about to change: the tree stays as whole as it was. */
  readonly treeStays?: boolean;
  /** Storage is known to have the whole tree, though no claim says so. */
  readonly treeIsWhole?: boolean;
}

export interface ProjectSaveIdentity {
  readonly root: string;
  readonly slug: string;
}

export type ProjectSaveRebindResult =
  | { readonly status: 'untrusted' }
  | { readonly status: 'trusted'; readonly stamp: InstallStamp };

export interface InstallStampPromoteOptions extends InstallStampTransitionOptions {
  readonly epoch: string;
  readonly packages: number;
}

export interface InstallStampAuthority {
  withRollback<T>(
    roots: readonly string[],
    operation: (reconcile: () => Promise<void>) => Promise<T>,
  ): Promise<T>;
  check(input: InstallStampCheckInput): Promise<InstallStampCheck>;
  checkSync(input: InstallStampCheckInput): InstallStampCheck;
  demote(
    input: Pick<InstallStampIdentity, 'root' | 'slug'>,
    options?: InstallStampDemoteOptions,
  ): Promise<InstallStampClaim>;
  /** Remove only this authority's current pending marker before an acquisition
   * mutates its ancestor tree. State and epoch stay pending; promotion must
   * re-materialize the same claim before its durability proof. */
  prepareTreeMutation(claim: InstallStampClaim): Promise<void>;
  /** After an install that failed: the tree is again the one the claim found, if npm's record of it
   * is there (npm-client's `installed-tree-record.ts`). Never throws: the install's error counts. */
  keepTree(claim: InstallStampClaim, options?: InstallStampTransitionOptions): Promise<void>;
  promote(
    identity: InstallStampIdentity,
    options: InstallStampPromoteOptions,
  ): Promise<InstallStampPromotionResult>;
  rebindProjectSave(
    input: {
      readonly source: ProjectSaveIdentity;
      readonly target: ProjectSaveIdentity;
    },
    options?: InstallStampTransitionOptions,
  ): Promise<ProjectSaveRebindResult>;
  /** `inPlace`: the record stays, as an untrusted claim, for the removal that follows. */
  revoke(
    input: { readonly root: string; readonly inPlace?: true },
    options?: InstallStampTransitionOptions,
  ): Promise<void>;
}
