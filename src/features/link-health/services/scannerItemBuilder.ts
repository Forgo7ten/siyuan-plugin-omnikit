import type { BrokenReferenceItem, BrokenReferenceKind } from "../model/types.ts";
import type { ExtractedEmbedNode, ExtractedInlineSpan } from "../policy/dom.ts";
import { isValidBlockId } from "../policy/uri.ts";
import type { DocMeta, SqlRefRow } from "./scannerKernelIO.ts";

export function buildDisplayAnchor(anchorText: string, fallback: string): string {
  const trimmed = anchorText.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

export function extractSingleMarkdownSiyuanHref(markdown: string): string | null {
  const matches = markdown.match(/siyuan:\/\//gi);
  if (!matches || matches.length !== 1) return null;
  const linkMatch = /\]\((siyuan:\/\/[^)\s]+)(?:\s+["'][^"']*["'])?\)/i.exec(markdown);
  return linkMatch ? linkMatch[1]! : null;
}

export function buildItemsFromExtractedDom(
  inlineSpans: readonly ExtractedInlineSpan[],
  embeds: readonly ExtractedEmbedNode[],
  docMeta: DocMeta,
  rootID: string,
  existsMap: ReadonlyMap<string, boolean>,
): BrokenReferenceItem[] {
  const items: BrokenReferenceItem[] = [];

  for (const span of inlineSpans) {
    if (span.markType === "block-ref") {
      if (isValidBlockId(span.targetID) && existsMap.get(span.targetID) === true) {
        continue;
      }
      const fallback = span.targetID || "block-ref";
      const indexToken = span.occurrenceIndex ?? `nc${span.scanIndex}`;
      items.push({
        key: `broken-ref/${docMeta.boxID}/${span.blockID}/${indexToken}/${span.targetID}`,
        kind: "broken-ref",
        convertible: span.convertible,
        boxID: docMeta.boxID,
        rootID,
        docTitle: docMeta.title,
        docHPath: docMeta.hpath,
        blockID: span.blockID,
        ...(span.occurrenceIndex !== undefined ? { occurrenceIndex: span.occurrenceIndex } : {}),
        targetID: span.targetID,
        anchorText: span.anchorText,
        displayAnchor: buildDisplayAnchor(span.anchorText, fallback),
      });
    } else {
      const rawHref = span.rawHref ?? "";
      if (!span.malformedLink && isValidBlockId(span.targetID) && existsMap.get(span.targetID) === true) {
        continue;
      }
      const kind: BrokenReferenceKind = span.malformedLink ? "malformed-link" : "broken-link";
      const fallback = rawHref || span.targetID;
      const indexToken = span.occurrenceIndex ?? `nc${span.scanIndex}`;
      items.push({
        key: `${kind}/${docMeta.boxID}/${span.blockID}/${indexToken}/${rawHref}`,
        kind,
        convertible: span.convertible,
        boxID: docMeta.boxID,
        rootID,
        docTitle: docMeta.title,
        docHPath: docMeta.hpath,
        blockID: span.blockID,
        ...(span.occurrenceIndex !== undefined ? { occurrenceIndex: span.occurrenceIndex } : {}),
        targetID: span.targetID,
        rawHref,
        anchorText: span.anchorText,
        displayAnchor: buildDisplayAnchor(span.anchorText, fallback),
      });
    }
  }

  const seenEmbeds = new Set<string>();
  for (const embed of embeds) {
    if (isValidBlockId(embed.targetID) && existsMap.get(embed.targetID) === true) {
      continue;
    }
    const dedupKey = `${embed.blockID}:${embed.targetID}`;
    if (seenEmbeds.has(dedupKey)) continue;
    seenEmbeds.add(dedupKey);
    items.push({
      key: `broken-embed/${docMeta.boxID}/${embed.blockID}/${embed.targetID}`,
      kind: "broken-embed",
      convertible: false,
      boxID: docMeta.boxID,
      rootID,
      docTitle: docMeta.title,
      docHPath: docMeta.hpath,
      blockID: embed.blockID,
      targetID: embed.targetID,
      anchorText: "",
      displayAnchor: embed.targetID,
    });
  }

  return items;
}

export function appendNonInlineBrokenSqlRows(
  items: BrokenReferenceItem[],
  rows: readonly SqlRefRow[],
  existsMap: ReadonlyMap<string, boolean>,
  resolveMeta: (row: SqlRefRow) => { rootID: string; meta: DocMeta },
  checkAliveRow = false,
): void {
  const seenNonInline = new Set(
    items
      .filter(item => item.kind === "broken-embed" || item.kind === "broken-av-ref")
      .map(item => `${item.kind}:${item.blockID}:${item.targetID}`),
  );
  for (const row of rows) {
    const targetID = row.def_block_id ?? "";
    const blockID = row.block_id ?? "";
    if (!targetID || !blockID) continue;
    if (checkAliveRow) {
      if (isValidBlockId(targetID) && existsMap.get(targetID) === true) continue;
      if (isValidBlockId(blockID) && existsMap.get(blockID) === false) continue;
    }
    const kind: BrokenReferenceKind = row.type === "av" ? "broken-av-ref" : "broken-embed";
    const dedupKey = `${kind}:${blockID}:${targetID}`;
    if (seenNonInline.has(dedupKey)) continue;
    seenNonInline.add(dedupKey);
    const { rootID, meta } = resolveMeta(row);
    const anchor = row.content ?? "";
    items.push({
      key: `${kind}/${meta.boxID}/${blockID}/${targetID}`,
      kind,
      convertible: false,
      boxID: meta.boxID,
      rootID,
      docTitle: meta.title,
      docHPath: meta.hpath,
      blockID,
      targetID,
      anchorText: anchor,
      displayAnchor: buildDisplayAnchor(anchor, targetID),
    });
  }
}
