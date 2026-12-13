import type { StoreCodec } from "../../../core/store/JsonStore.ts";

export type LinkHealthScope = "document" | "notebook" | "workspace";

export interface LinkHealthConfig {
  defaultScope: LinkHealthScope;
}

const VALID_SCOPES = new Set<LinkHealthScope>(["document", "notebook", "workspace"]);

export function defaultLinkHealthConfig(): LinkHealthConfig {
  return {
    defaultScope: "workspace",
  };
}

export function parseLinkHealthConfig(raw: unknown): LinkHealthConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid link-health settings: expected an object");
  }
  const input = raw as Record<string, unknown>;
  const defaults = defaultLinkHealthConfig();
  if (input.defaultScope === undefined) {
    return defaults;
  }
  if (typeof input.defaultScope !== "string" || !VALID_SCOPES.has(input.defaultScope as LinkHealthScope)) {
    throw new Error("Invalid link-health settings: defaultScope must be document, notebook, or workspace");
  }
  return {
    defaultScope: input.defaultScope as LinkHealthScope,
  };
}

export const linkHealthSettingsCodec: StoreCodec<LinkHealthConfig> = {
  defaults: defaultLinkHealthConfig,
  parse: parseLinkHealthConfig,
};
