import { isAuthError } from "../core/errors.js";
import type {
  CapabilityKey,
  CapabilitySupport,
} from "../core/runtime/capability-taxonomy.js";
import {
  mergeCapabilitySupport,
  type ProviderCapabilityResolver,
  type ResolvedProviderCapabilities,
} from "./capability-source.js";
import type { TeamManifest } from "./team-manifest.js";

export type CapabilitySnapshotOptions = {
  providerKind: string;
  fallbackSupports?: CapabilitySupport;
  resolver?: ProviderCapabilityResolver;
};

/**
 * Internal capability memo. One generation owns refresh, map reads, manifest
 * reads, and operation gating so a superseded resolver cannot overwrite a
 * newer snapshot.
 */
export type CapabilitySnapshot = {
  ensureResolved(): Promise<void>;
  currentSupports(): CapabilitySupport;
  declaredDetail(key: CapabilityKey): string;
  getManifest(): TeamManifest | null;
  refresh(): Promise<void>;
};

export function createCapabilitySnapshot(
  options: CapabilitySnapshotOptions,
): CapabilitySnapshot {
  const fallback: CapabilitySupport = options.fallbackSupports ?? {};
  let resolved: ResolvedProviderCapabilities | null = null;
  let resolveAttempt: Promise<void> | null = null;
  let resolveGeneration = 0;

  function ensureResolved(): Promise<void> {
    if (!options.resolver) return Promise.resolve();
    const generation = resolveGeneration;
    resolveAttempt ??= options.resolver().then(
      (result) => {
        if (generation === resolveGeneration) resolved = result;
      },
      (error: unknown) => {
        if (isAuthError(error)) throw error;
        if (generation === resolveGeneration) resolved = null;
      },
    );
    return resolveAttempt;
  }

  function currentSupports(): CapabilitySupport {
    return resolved
      ? mergeCapabilitySupport(fallback, resolved.supports)
      : fallback;
  }

  function declaredDetail(key: CapabilityKey): string {
    const fromFallback = fallback[key];
    const fromRuntime = resolved?.supports[key];
    if (fromRuntime !== undefined) return `runtime capabilities report ${key} = ${fromRuntime}`;
    if (fromFallback !== undefined) return `static declaration has ${key} = ${fromFallback}`;
    return `capability "${key}" is not declared`;
  }

  return {
    ensureResolved,
    currentSupports,
    declaredDetail,
    getManifest() {
      return resolved?.manifest ?? null;
    },
    async refresh() {
      resolveGeneration += 1;
      resolveAttempt = null;
      resolved = null;
      await ensureResolved();
    },
  };
}
