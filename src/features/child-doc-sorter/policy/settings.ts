import type { StoreCodec } from "../../../core/store/JsonStore.ts";

export const CHILD_DOC_SORTER_ID = "child-doc-sorter" as const;

export type UnreferencedDocPosition = "bottom" | "top";

export interface ChildDocSorterConfig {
  schemaVersion: 1;
  unreferencedPosition: UnreferencedDocPosition;
  sameNotebookOnly: boolean;
  autoEnableCustomSortMode: boolean;
}

const VALID_POSITIONS = new Set<UnreferencedDocPosition>(["bottom", "top"]);

export function defaultChildDocSorterConfig(): ChildDocSorterConfig {
  return {
    schemaVersion: 1,
    unreferencedPosition: "bottom",
    sameNotebookOnly: false,
    autoEnableCustomSortMode: false,
  };
}

export function parseChildDocSorterConfig(raw: unknown): ChildDocSorterConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid child-doc-sorter settings object");
  }
  const input = raw as Record<string, unknown>;
  if (input.schemaVersion !== 1) {
    throw new Error(`Unsupported child-doc-sorter settings schemaVersion: ${String(input.schemaVersion)}`);
  }
  if (!VALID_POSITIONS.has(input.unreferencedPosition as UnreferencedDocPosition)) {
    throw new Error(`Invalid unreferencedPosition: ${String(input.unreferencedPosition)}`);
  }
  if (typeof input.sameNotebookOnly !== "boolean") {
    throw new Error("Invalid sameNotebookOnly flag");
  }
  if (typeof input.autoEnableCustomSortMode !== "boolean") {
    throw new Error("Invalid autoEnableCustomSortMode flag");
  }
  return {
    schemaVersion: 1,
    unreferencedPosition: input.unreferencedPosition as UnreferencedDocPosition,
    sameNotebookOnly: input.sameNotebookOnly,
    autoEnableCustomSortMode: input.autoEnableCustomSortMode,
  };
}

export const childDocSorterSettingsCodec: StoreCodec<ChildDocSorterConfig> = {
  defaults: defaultChildDocSorterConfig,
  parse: parseChildDocSorterConfig,
};
