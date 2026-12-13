import {
  getActiveEditor,
  getAllModels,
  openMobileFileById,
  openTab,
  type App,
} from "siyuan";
import { isMobileFrontend } from "../../../core/host/Platform.ts";
import { resolveEditorRootID } from "../../../core/host/ProtyleAdapter.ts";
import type {
  BrokenReferenceKind,
  FilterCategory,
  UnlinkBatchSummary,
  WorkspaceNotebookNotice,
} from "../model/types.ts";
import { isValidBlockId } from "../policy/uri.ts";

export type TranslateFn = (key: string, values?: Record<string, string | number>) => string;

export function resolveCurrentActiveDocumentRootID(): string | undefined {
  if (isMobileFrontend()) {
    const mobileRoot = resolveEditorRootID(getActiveEditor());
    if (isValidBlockId(mobileRoot)) return mobileRoot;
  } else {
    const modelsGetter = typeof getAllModels === "function" ? getAllModels : undefined;
    const editorModels: Array<{ editor?: any; parent?: any }> = modelsGetter?.()?.editor ?? [];
    if (editorModels.length > 0) {
      const mainEditors = new Set(editorModels.map(m => m?.editor).filter(Boolean));
      const direct = getActiveEditor();
      if (direct && mainEditors.has(direct)) {
        const directRoot = resolveEditorRootID(direct);
        if (isValidBlockId(directRoot)) return directRoot;
      }
      let bestRoot: string | undefined;
      let bestTime = -1;
      for (const model of editorModels) {
        const protyle = model?.editor?.protyle;
        const el = protyle?.element as HTMLElement | undefined;
        if (!el || el.classList?.contains("fn__none")) continue;
        const head = protyle?.model?.headElement ?? model?.parent?.headElement;
        if (head?.classList && !head.classList.contains("item--focus")) continue;
        const rootID = resolveEditorRootID(protyle);
        if (!isValidBlockId(rootID)) continue;
        const activeTime = Number(head?.dataset?.activetime ?? 0) || 0;
        if (bestRoot === undefined || activeTime > bestTime) {
          bestTime = activeTime;
          bestRoot = rootID;
        }
      }
      if (bestRoot) return bestRoot;
    }
    const fallbackRoot = resolveEditorRootID(getActiveEditor());
    if (isValidBlockId(fallbackRoot)) return fallbackRoot;
  }
  return undefined;
}

export function jumpToLinkHealthBlock(app: App, blockID: string): void {
  if (!blockID) return;
  if (isMobileFrontend()) {
    openMobileFileById(app, blockID, ["cb-get-hl", "cb-get-context"]);
    return;
  }
  void openTab({
    app,
    doc: {
      id: blockID,
      action: ["cb-get-hl", "cb-get-context"],
    },
  });
}

export function matchesLinkHealthCategory(
  kind: BrokenReferenceKind,
  category: FilterCategory,
): boolean {
  if (category === "all") return true;
  if (category === "ref") return kind === "broken-ref";
  if (category === "link") return kind === "broken-link" || kind === "malformed-link";
  return kind === "broken-embed" || kind === "broken-av-ref";
}

export function formatWorkspaceNotebookNotice(
  notice: WorkspaceNotebookNotice,
  t: TranslateFn,
): string {
  const { closedCount, encryptedCount } = notice;
  if (closedCount > 0 && encryptedCount > 0) {
    return t("linkHealth.notice.closedAndEncrypted", {
      closed: closedCount,
      encrypted: encryptedCount,
    });
  }
  if (closedCount > 0) {
    return t("linkHealth.notice.closedOnly", { count: closedCount });
  }
  if (encryptedCount > 0) {
    return t("linkHealth.notice.encryptedOnly", { count: encryptedCount });
  }
  return "";
}

export function kindBadgeLabel(kind: BrokenReferenceKind, t: TranslateFn): string {
  switch (kind) {
    case "broken-ref":
      return t("linkHealth.kind.brokenRef");
    case "broken-link":
      return t("linkHealth.kind.brokenLink");
    case "malformed-link":
      return t("linkHealth.kind.malformedLink");
    case "broken-embed":
      return t("linkHealth.kind.brokenEmbed");
    case "broken-av-ref":
      return t("linkHealth.kind.brokenAvRef");
  }
}

export function formatSingleUnlinkNotification(
  summary: UnlinkBatchSummary,
  t: TranslateFn,
): { message: string; level: "info" | "error" } | null {
  if (summary.converted === 1) return { message: t("linkHealth.unlink.singleSuccess"), level: "info" };
  if (summary.readonly > 0) return { message: t("linkHealth.unlink.singleReadonly"), level: "error" };
  if (summary.conflict > 0) return { message: t("linkHealth.unlink.singleConflict"), level: "error" };
  if (summary.unknown > 0) return { message: t("linkHealth.unlink.singleUnknown"), level: "error" };
  if (summary.failed > 0) return { message: t("linkHealth.unlink.singleFailed"), level: "error" };
  return null;
}

export function formatBatchUnlinkNotification(
  summary: UnlinkBatchSummary,
  t: TranslateFn,
): { message: string; level: "info" | "error" } | null {
  const parts: string[] = [];
  if (summary.converted > 0) parts.push(t("linkHealth.unlink.partConverted", { count: summary.converted }));
  if (summary.readonly > 0) parts.push(t("linkHealth.unlink.partReadonly", { count: summary.readonly }));
  if (summary.conflict > 0) parts.push(t("linkHealth.unlink.partConflict", { count: summary.conflict }));
  if (summary.failed > 0) parts.push(t("linkHealth.unlink.partFailed", { count: summary.failed }));
  if (summary.unknown > 0) parts.push(t("linkHealth.unlink.partUnknown", { count: summary.unknown }));
  if (parts.length === 0) return null;
  return {
    message: t("linkHealth.unlink.batchSummary", {
      details: parts.join(t("linkHealth.unlink.partSep")),
    }),
    level: summary.failed > 0 || summary.unknown > 0 ? "error" : "info",
  };
}

export function buildLinkHealthReportLabels(
  scopeText: string,
  filteredCount: number,
  t: TranslateFn,
) {
  return {
    title: t("feature.linkHealth.title"),
    scopeLabel: `${t("linkHealth.report.scopePrefix")}${scopeText}`,
    totalLabel: t("linkHealth.report.totalCount", { count: filteredCount }),
    kindLabels: {
      "broken-ref": t("linkHealth.kind.brokenRef"),
      "broken-link": t("linkHealth.kind.brokenLink"),
      "malformed-link": t("linkHealth.kind.malformedLink"),
      "broken-embed": t("linkHealth.kind.brokenEmbed"),
      "broken-av-ref": t("linkHealth.kind.brokenAvRef"),
    },
    manualHint: t("linkHealth.item.manualOnly"),
  };
}
