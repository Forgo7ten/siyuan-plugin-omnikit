import { isInsideProtectedContainer } from "../../../core/host/dom.ts";
import type { BrokenReferenceItem, BrokenReferenceKind } from "../model/types.ts";
import { LiteText, parseHtmlRoot, type DomElementLike, type DomNodeLike } from "./htmlLite.ts";
import { extractEmbedTargetBlockId, parseSiyuanLink } from "./uri.ts";

export { parseHtmlRoot, type DomElementLike, type DomNodeLike };

const PROTECTED_TYPES = new Set([
  "NodeCodeBlock",
  "NodeBlockQueryEmbed",
  "NodeAttributeView",
  "NodeMathBlock",
  "NodeHTMLBlock",
]);

const PROTECTED_CLASSES = new Set(["protyle-wysiwyg__embed", "av", "render-node"]);

const SEMANTIC_INLINE_TYPES = new Set(["code", "kbd", "tag", "sup", "sub"]);
const LEADING_INTERNAL_MARKERS_RE = /^[\u200b\u2060\ufeff]+/u;

export function stripInlineMarkerPrefix(text: string): string {
  return text.replace(LEADING_INTERNAL_MARKERS_RE, "");
}

export function parseLeafBlockFromHtml(html: string, blockID: string): DomElementLike | null {
  const root = parseHtmlRoot(html);
  if (root.getAttribute("data-node-id") === blockID) return root;
  const candidates = Array.from(root.querySelectorAll?.("[data-node-id]") ?? []);
  return candidates.find(el => el.getAttribute("data-node-id") === blockID) ?? null;
}

export function stripRenderOnlyBlockAttributes(block: DomElementLike): void {
  block.removeAttribute("parent-heading");
  for (const child of Array.from(block.querySelectorAll?.("[parent-heading]") ?? [])) {
    child.removeAttribute("parent-heading");
  }
}

export function getDataTypeTokens(el: DomElementLike): string[] {
  const raw = el.getAttribute("data-type");
  return raw ? raw.trim().split(/\s+/).filter(Boolean) : [];
}

function isProtectedAncestorChain(el: DomElementLike, boundary?: DomElementLike): boolean {
  if (isInsideProtectedContainer(el as unknown as Element)) return true;
  let cur: DomElementLike | null = el;
  while (cur && cur !== boundary) {
    const tag = cur.tagName?.toUpperCase();
    if (tag === "PRE" || tag === "CODE") return true;
    const dtype = cur.getAttribute("data-type");
    if (dtype && PROTECTED_TYPES.has(dtype)) return true;
    const classes = (cur.getAttribute("class") ?? "").split(/\s+/);
    if (classes.some(c => PROTECTED_CLASSES.has(c))) return true;
    cur = cur.parentElement;
  }
  return false;
}

export interface ExtractedInlineSpan {
  readonly element: DomElementLike;
  readonly blockID: string;
  readonly convertible: boolean;
  readonly occurrenceIndex?: number;
  readonly scanIndex: number;
  readonly markType: "block-ref" | "a";
  readonly targetID: string;
  readonly rawHref?: string;
  readonly malformedLink?: boolean;
  readonly anchorText: string;
}

export interface ExtractedEmbedNode {
  readonly blockID: string;
  readonly targetID: string;
  readonly rawSql: string;
}

/**
 * Extracts eligible inline `block-ref` and `siyuan://` `a` spans plus single-block `NodeBlockQueryEmbed`
 * blocks from a single block DOM or full document DOM, excluding code blocks, inline code, UI tab headers,
 * and protected containers.
 */
export function extractDocumentOrBlockReferences(
  root: DomElementLike,
  restrictToBlockID?: string,
): {
  inlineSpans: ExtractedInlineSpan[];
  embeds: ExtractedEmbedNode[];
} {
  const inlineSpans: ExtractedInlineSpan[] = [];
  const embeds: ExtractedEmbedNode[] = [];
  const perBlockRefOrdinal = new Map<string, number>();
  const perBlockLinkOrdinal = new Map<string, number>();
  const perBlockRefScanOrdinal = new Map<string, number>();
  const perBlockLinkScanOrdinal = new Map<string, number>();

  for (const embedEl of Array.from(root.querySelectorAll?.('[data-type="NodeBlockQueryEmbed"]') ?? [])) {
    const embedBlockID = embedEl.getAttribute("data-node-id") ?? "";
    if (!embedBlockID || (restrictToBlockID && embedBlockID !== restrictToBlockID)) continue;
    const rawSql = embedEl.getAttribute("data-content") ?? "";
    const targetID = extractEmbedTargetBlockId(rawSql);
    if (targetID) {
      embeds.push({ blockID: embedBlockID, targetID, rawSql });
    }
  }

  const targetBlock = restrictToBlockID
    ? root.getAttribute("data-node-id") === restrictToBlockID
      ? root
      : (Array.from(root.querySelectorAll?.("[data-node-id]") ?? []).find(
          el => el.getAttribute("data-node-id") === restrictToBlockID,
        ) ?? null)
    : null;
  if (restrictToBlockID && !targetBlock) {
    return { inlineSpans, embeds };
  }

  const searchRoot = targetBlock ?? root;
  const allSpans = Array.from(searchRoot.querySelectorAll?.("span[data-type]") ?? []);
  for (const span of allSpans) {
    if (span.closest?.(".tabs-header")) continue;
    const tokens = getDataTypeTokens(span);
    if (tokens.length === 0 || tokens.includes("code")) continue;

    const ownerBlock =
      span.closest?.("[data-node-id]") ??
      (searchRoot.getAttribute("data-node-id") ? searchRoot : null);
    if (targetBlock && ownerBlock !== targetBlock) continue;
    const blockID = ownerBlock?.getAttribute("data-node-id") ?? "";
    if (!blockID) continue;
    if (isProtectedAncestorChain(span, ownerBlock?.parentElement ?? undefined)) continue;

    const convertible = !span.closest?.("[data-sy-table-cell-rich], .table__cell-rich");
    const anchorText = stripInlineMarkerPrefix(span.textContent ?? "");

    if (tokens.includes("block-ref")) {
      const scanIndex = perBlockRefScanOrdinal.get(blockID) ?? 0;
      perBlockRefScanOrdinal.set(blockID, scanIndex + 1);
      let occurrenceIndex: number | undefined;
      if (convertible) {
        occurrenceIndex = perBlockRefOrdinal.get(blockID) ?? 0;
        perBlockRefOrdinal.set(blockID, occurrenceIndex + 1);
      }
      inlineSpans.push({
        element: span,
        blockID,
        convertible,
        occurrenceIndex,
        scanIndex,
        markType: "block-ref",
        targetID: span.getAttribute("data-id") ?? "",
        anchorText,
      });
    } else if (tokens.includes("a")) {
      const rawHref = span.getAttribute("data-href") ?? "";
      const parsed = parseSiyuanLink(rawHref);
      if (!parsed.isSiyuan) continue;
      const scanIndex = perBlockLinkScanOrdinal.get(blockID) ?? 0;
      perBlockLinkScanOrdinal.set(blockID, scanIndex + 1);
      let occurrenceIndex: number | undefined;
      if (convertible) {
        occurrenceIndex = perBlockLinkOrdinal.get(blockID) ?? 0;
        perBlockLinkOrdinal.set(blockID, occurrenceIndex + 1);
      }
      inlineSpans.push({
        element: span,
        blockID,
        convertible,
        occurrenceIndex,
        scanIndex,
        markType: "a",
        targetID: parsed.valid ? parsed.targetID : "",
        rawHref,
        malformedLink: !parsed.valid,
        anchorText,
      });
    }
  }

  return { inlineSpans, embeds };
}

/**
 * Unwraps a `block-ref` or `a` inline mark into plain text while preserving anchor text
 * and any remaining combined `NodeTextMark` tokens (such as `strong`, `em`, `mark`, `sup`, `tag`).
 */
export function unwrapReferenceSpan(
  span: DomElementLike,
  markType: "block-ref" | "a",
  fallbackLabel: string,
): void {
  const rawText = span.textContent ?? "";
  const cleanText = stripInlineMarkerPrefix(rawText);
  const resolvedText = cleanText.length > 0 ? cleanText : fallbackLabel;
  const remainingTokens = getDataTypeTokens(span).filter(token => token !== markType);
  const hasRemainingSemanticMark = remainingTokens.some(token => SEMANTIC_INLINE_TYPES.has(token));

  if (remainingTokens.length > 0) {
    span.setAttribute("data-type", remainingTokens.join(" "));
    if (markType === "block-ref") {
      span.removeAttribute("data-id");
      span.removeAttribute("data-subtype");
    } else {
      span.removeAttribute("data-href");
      span.removeAttribute("data-title");
    }
    if (cleanText.length === 0 && resolvedText.length > 0) {
      const markerPrefix = hasRemainingSemanticMark ? rawText.slice(0, rawText.length - cleanText.length) : "";
      span.textContent = `${markerPrefix}${resolvedText}`;
    } else if (!hasRemainingSemanticMark && rawText !== cleanText) {
      span.textContent = cleanText;
    }
    return;
  }

  const doc = span.ownerDocument ?? (typeof document !== "undefined" ? document : undefined);
  const textNode = doc ? doc.createTextNode(resolvedText) : new LiteText(resolvedText);
  if (typeof span.replaceWith === "function") {
    span.replaceWith(textNode);
  } else if (span.parentElement?.replaceChild) {
    span.parentElement.replaceChild(textNode, span);
  }
}

function inlineMarkTypeForKind(kind: BrokenReferenceKind): "block-ref" | "a" | null {
  if (kind === "broken-ref") return "block-ref";
  if (kind === "broken-link" || kind === "malformed-link") return "a";
  return null;
}

/**
 * Removes converted items and decrements `occurrenceIndex` on remaining items sharing
 * the same `(blockID, markType)` for each removed item with a smaller `occurrenceIndex`.
 */
export function removeConvertedItems(
  items: readonly BrokenReferenceItem[],
  convertedKeys: ReadonlySet<string>,
): BrokenReferenceItem[] {
  if (convertedKeys.size === 0) return [...items];

  const removedIndicesByGroup = new Map<string, number[]>();
  for (const item of items) {
    if (!convertedKeys.has(item.key) || item.occurrenceIndex === undefined) continue;
    const markType = inlineMarkTypeForKind(item.kind);
    if (!markType) continue;
    const groupKey = `${item.blockID}\0${markType}`;
    const list = removedIndicesByGroup.get(groupKey);
    if (list) list.push(item.occurrenceIndex);
    else removedIndicesByGroup.set(groupKey, [item.occurrenceIndex]);
  }

  return items
    .filter(item => !convertedKeys.has(item.key))
    .map(item => {
      if (item.occurrenceIndex === undefined) return item;
      const markType = inlineMarkTypeForKind(item.kind);
      if (!markType) return item;
      const removed = removedIndicesByGroup.get(`${item.blockID}\0${markType}`);
      if (!removed) return item;
      const shift = removed.filter(idx => idx < item.occurrenceIndex!).length;
      return shift > 0 ? { ...item, occurrenceIndex: item.occurrenceIndex - shift } : item;
    });
}
