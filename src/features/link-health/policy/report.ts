import type { LinkHealthScope } from "../model/settings.ts";
import type { BrokenReferenceItem, BrokenReferenceKind, ScanRequest, ScanResult } from "../model/types.ts";

export interface ScanReportMeta {
  readonly scope: LinkHealthScope;
  readonly notebookName?: string;
  readonly docTitle?: string;
}

export function buildScanReportMeta(result: Pick<ScanResult, "scope" | "notebooks" | "targetNotebookID" | "targetDocTitle">): ScanReportMeta {
  const nb = result.targetNotebookID
    ? result.notebooks.find(n => n.id === result.targetNotebookID)
    : undefined;
  return {
    scope: result.scope,
    notebookName: nb?.name,
    docTitle: result.targetDocTitle,
  };
}

export function formatScanReportScopeLabel(
  meta: ScanReportMeta,
  t: (key: string, values?: Record<string, string | number>) => string,
): string {
  if (meta.scope === "document") {
    return `${t("linkHealth.scope.document")}${meta.docTitle ? ` (${meta.docTitle})` : ""}`;
  }
  if (meta.scope === "notebook") {
    return `${t("linkHealth.scope.notebook")}${meta.notebookName ? ` (${meta.notebookName})` : ""}`;
  }
  return t("linkHealth.scope.workspace");
}

export function resolveScanTargetState(options: {
  selectedScope: LinkHealthScope;
  pinnedDocumentRootID: string | undefined;
  explicitRequest?: ScanRequest;
  resolveActiveDocumentRootID: () => string | undefined;
}): {
  scope: LinkHealthScope;
  pinnedDocumentRootID: string | undefined;
  rootID: string | undefined;
} {
  const scope = options.explicitRequest ? options.explicitRequest.scope : options.selectedScope;
  const pinnedDocumentRootID = options.explicitRequest
    ? options.explicitRequest.scope === "document" && options.explicitRequest.rootID
      ? options.explicitRequest.rootID
      : undefined
    : options.pinnedDocumentRootID;
  const rootID =
    scope === "document"
      ? (options.explicitRequest?.rootID ?? pinnedDocumentRootID ?? options.resolveActiveDocumentRootID())
      : undefined;
  return { scope, pinnedDocumentRootID, rootID };
}

export interface ReportFormatLabels {
  readonly title: string;
  readonly scopeLabel: string;
  readonly totalLabel: string;
  readonly kindLabels: Record<BrokenReferenceKind, string>;
  readonly manualHint: string;
}

export function formatLinkHealthMarkdownReport(
  items: readonly BrokenReferenceItem[],
  labels: ReportFormatLabels,
): string {
  const lines: string[] = [
    `# ${labels.title}`,
    "",
    `- ${labels.scopeLabel}`,
    `- ${labels.totalLabel}`,
  ];

  if (items.length === 0) {
    return lines.join("\n");
  }

  const grouped = new Map<string, { heading: string; list: BrokenReferenceItem[] }>();
  for (const item of items) {
    const groupKey = item.rootID || item.docHPath || item.docTitle;
    let entry = grouped.get(groupKey);
    if (!entry) {
      entry = {
        heading: item.docHPath || item.docTitle || item.rootID,
        list: [],
      };
      grouped.set(groupKey, entry);
    }
    entry.list.push(item);
  }

  for (const { heading, list } of grouped.values()) {
    lines.push("", `## ${heading}`);
    for (const item of list) {
      const badge = labels.kindLabels[item.kind];
      const targetDisplay = item.rawHref ?? item.targetID;
      const anchorDisplay = item.displayAnchor.replace(/\r?\n+/g, " ").trim();
      const suffix = item.convertible ? "" : ` (${labels.manualHint})`;
      lines.push(`- [${badge}] **${anchorDisplay}** → \`${targetDisplay}\` (block: \`${item.blockID}\`)${suffix}`);
    }
  }

  return lines.join("\n");
}
