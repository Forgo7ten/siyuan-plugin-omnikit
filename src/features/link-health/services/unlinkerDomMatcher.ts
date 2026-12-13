import { withBlockWriteLease } from "../../../core/host/BlockWriteLease.ts";
import { isInsideProtectedContainer } from "../../../core/host/dom.ts";
import { resolveEditorRootID, resolveWysiwygElement } from "../../../core/host/ProtyleAdapter.ts";
import type { BrokenReferenceItem } from "../model/types.ts";
import {
  extractDocumentOrBlockReferences,
  getDataTypeTokens,
  stripInlineMarkerPrefix,
  unwrapReferenceSpan,
  type DomElementLike,
  type ExtractedInlineSpan,
} from "../policy/dom.ts";

const PROTECTED_ANCESTOR_SELECTOR =
  'pre, code, [data-type="NodeCodeBlock"], [data-type="NodeBlockQueryEmbed"], [data-type="NodeAttributeView"], [data-type="NodeMathBlock"], [data-type="NodeHTMLBlock"], .protyle-wysiwyg__embed, .av, .render-node';
const RICH_TABLE_CELL_SELECTOR = "[data-sy-table-cell-rich], .table__cell-rich";

export interface MountedEditorBlock {
  readonly editor: unknown;
  readonly blockElement: DomElementLike;
}

export interface MatchedTargetEntry {
  readonly item: BrokenReferenceItem;
  readonly unwrapElement?: DomElementLike;
  readonly matched: boolean;
}

function isInsideEmbedPreview(el: DomElementLike): boolean {
  if (el.closest?.(".protyle-wysiwyg__embed")) return true;
  const embed = el.closest?.('[data-type="NodeBlockQueryEmbed"]');
  return Boolean(embed && embed !== el);
}

export function findMountedLeafBlock(
  openEditors: readonly unknown[],
  rootID: string,
  blockID: string,
): MountedEditorBlock | null {
  for (const editor of openEditors) {
    const host = (editor as { protyle?: { destroyed?: boolean }; destroyed?: boolean })?.protyle ?? editor;
    if ((editor as { destroyed?: boolean })?.destroyed === true || (host as { destroyed?: boolean })?.destroyed === true) {
      continue;
    }
    const editorRootID = resolveEditorRootID(editor);
    if (editorRootID && rootID && editorRootID !== rootID) continue;
    const wysiwyg = resolveWysiwygElement(editor) as unknown as (DomElementLike & { isConnected?: boolean }) | undefined;
    if (!wysiwyg || wysiwyg.isConnected === false) continue;

    const candidates = Array.from(wysiwyg.querySelectorAll?.("[data-node-id]") ?? []);
    const block = candidates.find(
      el => el.getAttribute("data-node-id") === blockID && !isInsideEmbedPreview(el),
    );
    if (block) {
      return { editor, blockElement: block };
    }
  }
  return null;
}

export function elementContains(ancestor: DomElementLike, candidate: DomElementLike): boolean {
  if (ancestor === candidate) return true;
  const nativeContains = (ancestor as unknown as { contains?: (node: unknown) => boolean }).contains;
  if (typeof nativeContains === "function") {
    return nativeContains.call(ancestor, candidate);
  }
  let cur: DomElementLike | null = candidate.parentElement;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parentElement;
  }
  return false;
}

function spanMatchesBrokenItem(span: ExtractedInlineSpan, item: BrokenReferenceItem): boolean {
  const itemAnchor = stripInlineMarkerPrefix(item.anchorText);
  if (item.kind === "broken-ref") {
    return span.markType === "block-ref" && span.targetID === item.targetID && span.anchorText === itemAnchor;
  }
  if (item.kind === "broken-link" || item.kind === "malformed-link") {
    return span.markType === "a" && (span.rawHref ?? "") === (item.rawHref ?? "") && span.anchorText === itemAnchor;
  }
  return false;
}

function resolveTargetBlockElement(blockRoot: DomElementLike, blockID: string): DomElementLike | null {
  if (blockRoot.getAttribute("data-node-id") === blockID) return blockRoot;
  return (
    Array.from(blockRoot.querySelectorAll?.("[data-node-id]") ?? []).find(
      el => el.getAttribute("data-node-id") === blockID,
    ) ?? null
  );
}

function collectDirectOwnedConvertibleSpans(targetBlock: DomElementLike): DomElementLike[] {
  const out: DomElementLike[] = [];
  for (const span of Array.from(targetBlock.querySelectorAll?.("span[data-type]") ?? [])) {
    if (span.closest?.(".tabs-header") || span.closest?.(RICH_TABLE_CELL_SELECTOR)) continue;
    const owner = span.closest?.("[data-node-id]") ?? targetBlock;
    if (owner !== targetBlock) continue;
    if (isInsideProtectedContainer(span as unknown as Element)) continue;
    const protectedAnc = span.closest?.(PROTECTED_ANCESTOR_SELECTOR);
    if (protectedAnc && elementContains(targetBlock, protectedAnc)) continue;
    out.push(span);
  }
  return out;
}

export function matchTargetsInBlock(
  blockRoot: DomElementLike,
  blockID: string,
  targets: readonly BrokenReferenceItem[],
  options?: { allowKernelDegradedRef?: boolean },
): MatchedTargetEntry[] {
  const inlineSpans = extractDocumentOrBlockReferences(blockRoot, blockID).inlineSpans.filter(s => s.convertible);
  const claimedElements = new Set<DomElementLike>();

  const results: MatchedTargetEntry[] = targets.map(item => {
    const markType = item.kind === "broken-ref" ? "block-ref" : "a";
    if (item.occurrenceIndex !== undefined) {
      const exact = inlineSpans.find(
        s =>
          !claimedElements.has(s.element) &&
          s.markType === markType &&
          s.occurrenceIndex === item.occurrenceIndex &&
          spanMatchesBrokenItem(s, item),
      );
      if (exact) {
        claimedElements.add(exact.element);
        return { item, unwrapElement: exact.element, matched: true };
      }
    }

    const candidates = inlineSpans.filter(s => !claimedElements.has(s.element) && spanMatchesBrokenItem(s, item));
    if (candidates.length === 1) {
      claimedElements.add(candidates[0]!.element);
      return { item, unwrapElement: candidates[0]!.element, matched: true };
    }
    return { item, matched: false };
  });

  if (!options?.allowKernelDegradedRef || !results.some(r => !r.matched && r.item.kind === "broken-ref")) {
    return results;
  }

  const targetBlock = resolveTargetBlockElement(blockRoot, blockID);
  if (!targetBlock) return results;
  const directSpans = collectDirectOwnedConvertibleSpans(targetBlock);

  return results.map(entry => {
    if (entry.matched || entry.item.kind !== "broken-ref") return entry;
    const expectedTrimmed = stripInlineMarkerPrefix(entry.item.anchorText).trim();

    // 1. Kernel `degradeCrossBoundaryBlockRefs` degraded single-mark `block-ref` -> `<span data-type="">anchor</span>`
    const emptyTypeSpan = directSpans.find(
      span =>
        !claimedElements.has(span) &&
        getDataTypeTokens(span).length === 0 &&
        !span.getAttribute("data-id") &&
        !span.getAttribute("data-href") &&
        stripInlineMarkerPrefix(span.textContent ?? "").trim() === expectedTrimmed,
    );
    if (emptyTypeSpan) {
      claimedElements.add(emptyTypeSpan);
      return { item: entry.item, unwrapElement: emptyTypeSpan, matched: true };
    }

    // 2. Kernel degraded combined-mark `block-ref strong` -> `<span data-type="strong">anchor</span>`
    const hasRemainingTargetId = directSpans.some(span => span.getAttribute("data-id") === entry.item.targetID);
    if (!hasRemainingTargetId) {
      const degradedStyledSpan = directSpans.find(span => {
        if (claimedElements.has(span) || span.getAttribute("data-id") || span.getAttribute("data-href")) return false;
        const tokens = getDataTypeTokens(span);
        if (tokens.length === 0 || tokens.includes("code") || tokens.includes("block-ref") || tokens.includes("a")) {
          return false;
        }
        return stripInlineMarkerPrefix(span.textContent ?? "").trim() === expectedTrimmed;
      });
      if (degradedStyledSpan) {
        claimedElements.add(degradedStyledSpan);
        return { item: entry.item, matched: true };
      }
    }

    return entry;
  });
}

export function applyUnwraps(entries: readonly MatchedTargetEntry[]): number {
  let changed = 0;
  for (const entry of entries) {
    if (!entry.unwrapElement) continue;
    const markType = entry.item.kind === "broken-ref" ? "block-ref" : "a";
    const fallback = entry.item.rawHref || entry.item.targetID;
    unwrapReferenceSpan(entry.unwrapElement, markType, fallback);
    changed += 1;
  }
  return changed;
}

export function coalesceMountedBlocks<T extends { readonly blockElement: DomElementLike; readonly matched: readonly MatchedTargetEntry[] }>(
  blocks: readonly T[],
): Array<{ readonly blockElement: DomElementLike; readonly entriesToUnwrap: MatchedTargetEntry[] }> {
  const roots = blocks.filter(
    candidate => !blocks.some(other => other !== candidate && elementContains(other.blockElement, candidate.blockElement)),
  );
  return roots.map(root => ({
    blockElement: root.blockElement,
    entriesToUnwrap: blocks
      .filter(candidate => elementContains(root.blockElement, candidate.blockElement))
      .flatMap(candidate => candidate.matched),
  }));
}

const INERT_POLL_MS = 25;
const INERT_TIMEOUT_MS = 2500;

export function withOrderedBlockLeases<T>(
  groups: ReadonlyArray<{ readonly boxID: string; readonly blockID: string }>,
  signal: AbortSignal | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  const byKey = new Map<string, { readonly boxID: string; readonly blockID: string }>();
  for (const g of groups) byKey.set(`${g.boxID}/${g.blockID}`, g);
  const ordered = [...byKey.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, value]) => value);

  const step = (index: number): Promise<T> => {
    if (index >= ordered.length) return operation();
    const cur = ordered[index]!;
    return withBlockWriteLease(cur.boxID, cur.blockID, signal, () => step(index + 1));
  };
  return step(0);
}

export async function waitForProtyleInteractive(editor: unknown, signal?: AbortSignal): Promise<void> {
  const protyle =
    (editor as { protyle?: { element?: { inert?: boolean } } })?.protyle ??
    (editor as { element?: { inert?: boolean } });
  const deadline = Date.now() + INERT_TIMEOUT_MS;
  while (protyle?.element?.inert === true && Date.now() < deadline) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, INERT_POLL_MS);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
}
