import type { LinkHealthScope } from "./settings.ts";

export type BrokenReferenceKind =
  | "broken-ref"
  | "broken-link"
  | "malformed-link"
  | "broken-embed"
  | "broken-av-ref";

export type FilterCategory = "all" | "ref" | "link" | "embed-av";

export interface NotebookSummary {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
  readonly encrypted: boolean;
  readonly unlocked: boolean;
  readonly boxDocEnabled?: boolean;
}

export interface BrokenReferenceItem {
  readonly key: string;
  readonly kind: BrokenReferenceKind;
  readonly convertible: boolean;
  readonly boxID: string;
  readonly rootID: string;
  readonly docTitle: string;
  readonly docHPath: string;
  readonly blockID: string;
  readonly occurrenceIndex?: number;
  readonly targetID: string;
  readonly rawHref?: string;
  readonly anchorText: string;
  readonly displayAnchor: string;
}

export interface WorkspaceNotebookNotice {
  readonly closedCount: number;
  readonly encryptedCount: number;
}

export interface ScanRequest {
  readonly scope: LinkHealthScope;
  readonly rootID?: string;
  readonly notebookID?: string;
}

export interface ScanResult {
  readonly scope: LinkHealthScope;
  readonly targetRootID?: string;
  readonly targetDocTitle?: string;
  readonly targetNotebookID?: string;
  readonly notebooks: readonly NotebookSummary[];
  readonly items: readonly BrokenReferenceItem[];
  readonly notice: WorkspaceNotebookNotice;
}

export type UnlinkItemOutcome = "converted" | "conflict" | "readonly" | "failed" | "unknown" | "aborted";

export interface UnlinkBatchSummary {
  readonly convertedKeys: Set<string>;
  readonly converted: number;
  readonly conflict: number;
  readonly readonly: number;
  readonly failed: number;
  readonly unknown: number;
  readonly aborted: number;
}
