import type { OrganizeSummary } from "../services/ChildDocOrganizerService.ts";

export type TranslateFn = (key: string, values?: Record<string, string | number>) => string;

function formatSortHint(t: TranslateFn, summary: OrganizeSummary): string {
  if (summary.sortModeSwitched) {
    return t("childDocSorter.sortModeSwitched");
  }
  if (!summary.customSortActive) {
    return t("childDocSorter.sortModeHint");
  }
  return "";
}

function formatOutcomeSuffix(
  t: TranslateFn,
  summary: OrganizeSummary,
  options: { move: boolean },
): string {
  const crossNotebookHint = options.move && summary.skippedCrossNotebookCount > 0
    ? t("childDocSorter.skippedCrossNotebookHint", { skipped: summary.skippedCrossNotebookCount })
    : "";
  return `${crossNotebookHint}${formatSortHint(t, summary)}`;
}

/**
 * Formats an accurate, non-misleading user notification for manual organization actions:
 * distinguishes move+sort vs sort-only (`move === false`) when no referenced docs are direct children yet,
 * and reports `sameNotebookOnly` cross-notebook skips explicitly.
 */
export function formatManualOutcomeNotice(
  t: TranslateFn,
  summary: OrganizeSummary,
  options: { move: boolean },
): string {
  if (summary.referencedDocCount === 0) {
    return t("childDocSorter.noReferences");
  }

  const sortHint = formatOutcomeSuffix(t, summary, options);

  if (summary.movedCount > 0 && summary.affectedCount > 0) {
    return t("childDocSorter.summaryMovedAndSorted", {
      moved: summary.movedCount,
      affected: summary.affectedCount,
      unaffected: summary.unaffectedCount,
      sortHint,
    });
  }

  if (summary.movedCount > 0) {
    return t("childDocSorter.summaryMovedOnly", {
      moved: summary.movedCount,
      sortHint,
    });
  }

  if (summary.sortChanged && summary.affectedCount > 0) {
    return t("childDocSorter.summarySorted", {
      affected: summary.affectedCount,
      unaffected: summary.unaffectedCount,
      sortHint,
    });
  }

  if (summary.affectedCount > 0) {
    return t("childDocSorter.summaryAlreadyOrdered", {
      affected: summary.affectedCount,
      sortHint,
    });
  }

  // `movedCount === 0 && affectedCount === 0 && referencedDocCount > 0`:
  if (!options.move) {
    return t("childDocSorter.noMatchingChildDocs", {
      referenced: summary.referencedDocCount,
    });
  }

  if (summary.skippedCrossNotebookCount > 0) {
    return t("childDocSorter.skippedCrossNotebook", {
      skipped: summary.skippedCrossNotebookCount,
    });
  }

  return t("childDocSorter.noMovableDocs");
}
