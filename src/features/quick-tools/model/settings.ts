import type { StoreCodec } from "../../../core/store/JsonStore.ts";

export interface QuickToolsConfig {
  docEditLockEnabled: boolean;
}

export function defaultQuickToolsConfig(): QuickToolsConfig {
  return {
    docEditLockEnabled: true,
  };
}

export function parseQuickToolsConfig(input: unknown): QuickToolsConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid quick-tools settings: expected an object");
  }
  const record = input as Record<string, unknown>;
  const defaults = defaultQuickToolsConfig();
  if (record.docEditLockEnabled !== undefined && typeof record.docEditLockEnabled !== "boolean") {
    throw new Error("Invalid quick-tools settings: docEditLockEnabled must be a boolean");
  }
  return {
    docEditLockEnabled: record.docEditLockEnabled ?? defaults.docEditLockEnabled,
  };
}

export const quickToolsSettingsCodec: StoreCodec<QuickToolsConfig> = {
  defaults: defaultQuickToolsConfig,
  parse: parseQuickToolsConfig,
};
