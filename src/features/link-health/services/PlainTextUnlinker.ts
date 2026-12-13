import { isAbortError } from "../../../core/feedback/UiFeedback.ts";
import { withBlockWriteLease } from "../../../core/host/BlockWriteLease.ts";
import type { KernelClient } from "../../../core/host/KernelClient.ts";
import { getKernelOutcome } from "../../../core/host/kernelOutcome.ts";
import { isProtyleReadOnly, resolveProtyleRunner } from "../../../core/host/ProtyleAdapter.ts";
import type { BrokenReferenceItem, UnlinkBatchSummary, UnlinkItemOutcome } from "../model/types.ts";
import { parseLeafBlockFromHtml, stripRenderOnlyBlockAttributes, type DomElementLike } from "../policy/dom.ts";
import {
  applyUnwraps,
  coalesceMountedBlocks,
  findMountedLeafBlock,
  matchTargetsInBlock,
  waitForProtyleInteractive,
  withOrderedBlockLeases,
  type MatchedTargetEntry,
} from "./unlinkerDomMatcher.ts";

export type UnlinkerKernel = Pick<KernelClient, "post">;

const CUSTOM_SY_READONLY = "custom-sy-readonly";

interface BlockGroup {
  readonly boxID: string;
  readonly rootID: string;
  readonly blockID: string;
  readonly items: BrokenReferenceItem[];
}

type RecordGroupOutcomes = (group: BlockGroup, outcomes: readonly UnlinkItemOutcome[]) => void;

export class PlainTextUnlinker {
  private readonly kernel: UnlinkerKernel;
  private readonly listOpenEditors: () => unknown[];

  constructor(options: { kernel: UnlinkerKernel; listOpenEditors?: () => unknown[] }) {
    this.kernel = options.kernel;
    this.listOpenEditors = options.listOpenEditors ?? (() => []);
  }

  async convertToPlainText(
    items: readonly BrokenReferenceItem[],
    signal?: AbortSignal,
  ): Promise<UnlinkBatchSummary> {
    const convertible = items.filter(item => item.convertible);
    const convertedKeys = new Set<string>();
    const counts: Record<UnlinkItemOutcome, number> = {
      converted: 0,
      conflict: 0,
      readonly: 0,
      failed: 0,
      unknown: 0,
      aborted: 0,
    };
    if (convertible.length === 0) return { convertedKeys, ...counts };

    const recordGroup: RecordGroupOutcomes = (group, outcomes) => {
      for (let i = 0; i < group.items.length; i++) {
        const outcome = outcomes[i] ?? "failed";
        counts[outcome] += 1;
        if (outcome === "converted") convertedKeys.add(group.items[i]!.key);
      }
    };

    const groupedByBlock = new Map<string, BlockGroup>();
    for (const item of convertible) {
      const key = `${item.boxID}/${item.blockID}`;
      let group = groupedByBlock.get(key);
      if (!group) {
        group = { boxID: item.boxID, rootID: item.rootID, blockID: item.blockID, items: [] };
        groupedByBlock.set(key, group);
      }
      group.items.push(item);
    }

    const openEditors = this.listOpenEditors();
    const mountedBatches = new Map<unknown, Array<{ group: BlockGroup; editor: unknown; blockElement: DomElementLike }>>();
    const readonlyMountedGroups: BlockGroup[] = [];
    const inactiveGroups: BlockGroup[] = [];

    for (const group of groupedByBlock.values()) {
      const mounted = findMountedLeafBlock(openEditors, group.rootID, group.blockID);
      if (!mounted) {
        inactiveGroups.push(group);
      } else if (isProtyleReadOnly(mounted.editor, mounted.blockElement as unknown as Element)) {
        readonlyMountedGroups.push(group);
      } else if (mounted.blockElement.querySelector?.("[data-sy-table-virtual-rows]")) {
        inactiveGroups.push(group);
      } else {
        const editorKey = (mounted.editor as { protyle?: unknown })?.protyle ?? mounted.editor;
        let batch = mountedBatches.get(editorKey);
        if (!batch) {
          batch = [];
          mountedBatches.set(editorKey, batch);
        }
        batch.push({ group, editor: mounted.editor, blockElement: mounted.blockElement });
      }
    }

    for (const group of readonlyMountedGroups) {
      if (signal?.aborted) {
        counts.aborted += group.items.length;
        continue;
      }
      try {
        await withBlockWriteLease(group.boxID, group.blockID, signal, async () => {
          recordGroup(group, group.items.map(() => "readonly"));
        });
      } catch (error) {
        counts[signal?.aborted || isAbortError(error) ? "aborted" : "failed"] += group.items.length;
      }
    }

    for (const batch of mountedBatches.values()) {
      if (signal?.aborted) {
        for (const entry of batch) counts.aborted += entry.group.items.length;
        continue;
      }
      try {
        await withOrderedBlockLeases(
          batch.map(entry => entry.group),
          signal,
          () => this.convertMountedEditorBatch(batch, recordGroup, signal),
        );
      } catch (error) {
        const key: UnlinkItemOutcome = signal?.aborted || isAbortError(error) ? "aborted" : "failed";
        for (const entry of batch) counts[key] += entry.group.items.length;
      }
    }

    const pendingInactive = new Map<string, BlockGroup>();
    for (const group of inactiveGroups) pendingInactive.set(group.blockID, group);

    for (const group of inactiveGroups) {
      if (!pendingInactive.has(group.blockID)) continue;
      if (signal?.aborted) {
        pendingInactive.delete(group.blockID);
        counts.aborted += group.items.length;
        continue;
      }
      const claimedGroups: BlockGroup[] = [group];
      try {
        await withBlockWriteLease(group.boxID, group.blockID, signal, async () => {
          if (!pendingInactive.has(group.blockID)) {
            claimedGroups.length = 0;
            return;
          }
          pendingInactive.delete(group.blockID);
          await this.convertInactiveBlockGroup(group, pendingInactive, claimedGroups, recordGroup, signal);
        });
      } catch (error) {
        const key: UnlinkItemOutcome = signal?.aborted || isAbortError(error) ? "aborted" : "failed";
        for (const g of claimedGroups) counts[key] += g.items.length;
      }
    }

    return { convertedKeys, ...counts };
  }

  private async convertMountedEditorBatch(
    batch: ReadonlyArray<{ group: BlockGroup; editor: unknown; blockElement: DomElementLike }>,
    recordGroup: RecordGroupOutcomes,
    signal?: AbortSignal,
  ): Promise<void> {
    const editor = batch[0]!.editor;
    await waitForProtyleInteractive(editor, signal);

    const runner = resolveProtyleRunner(editor);
    if (!runner) {
      for (const entry of batch) recordGroup(entry.group, entry.group.items.map(() => "failed"));
      return;
    }

    const toMutate: Array<{ group: BlockGroup; blockElement: DomElementLike; matched: MatchedTargetEntry[] }> = [];
    for (const entry of batch) {
      if (isProtyleReadOnly(editor, entry.blockElement as unknown as Element)) {
        recordGroup(entry.group, entry.group.items.map(() => "readonly"));
        continue;
      }
      const matched = matchTargetsInBlock(entry.blockElement, entry.group.blockID, entry.group.items);
      if (!matched.some(m => Boolean(m.unwrapElement))) {
        recordGroup(entry.group, entry.group.items.map(() => "conflict"));
        continue;
      }
      toMutate.push({ group: entry.group, blockElement: entry.blockElement, matched });
    }
    if (toMutate.length === 0) return;

    const roots = coalesceMountedBlocks(toMutate);
    if ((toMutate.length > 1 || roots.length > 1) && typeof runner.updateBatchTransaction === "function") {
      const bucketByEl = new Map<Element, MatchedTargetEntry[]>();
      const topElements: Element[] = [];
      for (const root of roots) {
        const el = root.blockElement as unknown as Element;
        topElements.push(el);
        bucketByEl.set(el, root.entriesToUnwrap);
      }
      runner.updateBatchTransaction(topElements, el => {
        const bucket = bucketByEl.get(el);
        if (bucket) applyUnwraps(bucket);
      });
    } else {
      for (const root of roots) {
        const oldHTML = root.blockElement.outerHTML;
        applyUnwraps(root.entriesToUnwrap);
        await runner.updateTransactionElement(root.blockElement as unknown as Element, oldHTML);
      }
    }

    for (const entry of toMutate) {
      recordGroup(entry.group, entry.matched.map(m => (m.matched ? "converted" : "conflict")));
    }
  }

  private async convertInactiveBlockGroup(
    group: BlockGroup,
    pendingInactive: Map<string, BlockGroup>,
    claimedGroups: BlockGroup[],
    recordGroup: RecordGroupOutcomes,
    signal?: AbortSignal,
  ): Promise<void> {
    const boxPayload = group.boxID ? { notebook: group.boxID } : {};
    let participatingGroups: BlockGroup[] = [group];

    try {
      const infoRes = await this.kernel.post<{ rootID?: string; box?: string }>(
        "/api/block/getBlockInfo",
        { id: group.blockID, ...boxPayload },
        { signal },
      );
      if (
        !infoRes.data?.rootID ||
        infoRes.data.rootID !== group.rootID ||
        (group.boxID && infoRes.data.box && infoRes.data.box !== group.boxID)
      ) {
        recordGroup(group, group.items.map(() => "conflict"));
        return;
      }

      const attrIds = group.rootID === group.blockID ? [group.blockID] : [group.rootID, group.blockID];
      const attrRes = await this.kernel.post<Record<string, Record<string, string>>>(
        "/api/attr/batchGetBlockAttrs",
        { ids: attrIds },
        { signal },
      );
      const attrMap = attrRes.data ?? {};
      if (attrIds.some(id => attrMap[id]?.[CUSTOM_SY_READONLY] === "true")) {
        recordGroup(group, group.items.map(() => "readonly"));
        return;
      }

      const domRes = await this.kernel.post<{ id?: string; dom?: string }>(
        "/api/block/getBlockDOM",
        { id: group.blockID, ...boxPayload },
        { signal },
      );
      if (domRes.data?.id !== group.blockID || typeof domRes.data.dom !== "string" || !domRes.data.dom) {
        recordGroup(group, group.items.map(() => "failed"));
        return;
      }

      const parsedBlock = parseLeafBlockFromHtml(domRes.data.dom, group.blockID);
      if (!parsedBlock) {
        recordGroup(group, group.items.map(() => "failed"));
        return;
      }
      if (isProtyleReadOnly(undefined, parsedBlock as unknown as Element)) {
        recordGroup(group, group.items.map(() => "readonly"));
        return;
      }

      const descCandidates: Array<{ group: BlockGroup; element: DomElementLike }> = [];
      for (const el of Array.from(parsedBlock.querySelectorAll?.("[data-node-id]") ?? [])) {
        if (el === parsedBlock) continue;
        const descID = el.getAttribute("data-node-id") ?? "";
        const descGroup = descID ? pendingInactive.get(descID) : undefined;
        if (
          descGroup &&
          descGroup.rootID === group.rootID &&
          (!descGroup.boxID || !group.boxID || descGroup.boxID === group.boxID)
        ) {
          descCandidates.push({ group: descGroup, element: el });
        }
      }

      const commitSubtree = async (
        activeDescs: ReadonlyArray<{ group: BlockGroup; element: DomElementLike }>,
      ): Promise<void> => {
        const descAttrs =
          activeDescs.length > 0
            ? ((
                await this.kernel.post<Record<string, Record<string, string>>>(
                  "/api/attr/batchGetBlockAttrs",
                  { ids: activeDescs.map(d => d.group.blockID) },
                  { signal },
                )
              ).data ?? {})
            : {};

        const matchedGroups: Array<{ group: BlockGroup; matched: MatchedTargetEntry[] }> = [];
        const outerMatched = matchTargetsInBlock(parsedBlock, group.blockID, group.items, {
          allowKernelDegradedRef: true,
        });
        if (outerMatched.some(m => m.matched)) matchedGroups.push({ group, matched: outerMatched });
        else recordGroup(group, group.items.map(() => "conflict"));

        for (const desc of activeDescs) {
          if (
            descAttrs[desc.group.blockID]?.[CUSTOM_SY_READONLY] === "true" ||
            isProtyleReadOnly(undefined, desc.element as unknown as Element)
          ) {
            recordGroup(desc.group, desc.group.items.map(() => "readonly"));
            continue;
          }
          const dMatched = matchTargetsInBlock(desc.element, desc.group.blockID, desc.group.items, {
            allowKernelDegradedRef: true,
          });
          if (dMatched.some(m => m.matched)) matchedGroups.push({ group: desc.group, matched: dMatched });
          else recordGroup(desc.group, desc.group.items.map(() => "conflict"));
        }

        if (matchedGroups.length === 0) return;
        participatingGroups = matchedGroups.map(m => m.group);

        if (applyUnwraps(matchedGroups.flatMap(m => m.matched)) > 0) {
          stripRenderOnlyBlockAttributes(parsedBlock);
          await this.kernel.post(
            "/api/block/updateBlock",
            { dataType: "dom", data: parsedBlock.outerHTML, id: group.blockID },
            { signal },
          );
        }

        for (const m of matchedGroups) {
          recordGroup(m.group, m.matched.map(entry => (entry.matched ? "converted" : "conflict")));
        }
      };

      if (descCandidates.length === 0) {
        await commitSubtree([]);
      } else {
        await withOrderedBlockLeases(
          descCandidates.map(d => d.group),
          signal,
          async () => {
            const activeDescs = descCandidates.filter(d => pendingInactive.has(d.group.blockID));
            for (const d of activeDescs) {
              pendingInactive.delete(d.group.blockID);
              claimedGroups.push(d.group);
            }
            participatingGroups = [group, ...activeDescs.map(d => d.group)];
            await commitSubtree(activeDescs);
          },
        );
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      const outcome: UnlinkItemOutcome = getKernelOutcome(error) === "unknown" ? "unknown" : "failed";
      for (const g of participatingGroups) recordGroup(g, g.items.map(() => outcome));
    }
  }
}
