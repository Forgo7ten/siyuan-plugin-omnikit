import type {
  HostMenuContext,
  OmniMenuActionHandle,
  OmniMenuItem,
} from "../../../core/feedback/MenuRegistry.ts";
import { isAbortError, type UiFeedback } from "../../../core/feedback/UiFeedback.ts";
import type { FeatureScope } from "../../../core/framework/FeatureScope.ts";
import { describeError } from "../../../core/host/describeError.ts";
import { getKernelOutcome } from "../../../core/host/kernelOutcome.ts";
import type { KernelClient } from "../../../core/host/KernelClient.ts";
import type { QuickToolsConfig } from "../model/settings.ts";

export const CUSTOM_SY_READONLY = "custom-sy-readonly";
const SIYUAN_BLOCK_ID_RE = /^\d{14}-[a-zA-Z0-9]{7}$/;

export type DocEditLockIntent = "lock" | "unlock";

export type BlockAttrsMap = Record<string, Record<string, string> | null | undefined>;

export function isHostGlobalReadonly(hostWindow: any = (globalThis as any).window): boolean {
  return hostWindow?.siyuan?.config?.readonly === true;
}

/**
 * Extracts unique, writable document root block IDs from a `doc-tree` menu context.
 * Filters out disabled or spec-too-new rows and never recurses into unselected child documents.
 */
export function extractDocLockTargets(
  context: HostMenuContext,
  hostWindow: any = (globalThis as any).window,
): string[] {
  if (isHostGlobalReadonly(hostWindow)) return [];

  const unwritableIDs = new Set<string>();
  const rawElements = context.detail?.elements;
  if (rawElements) {
    for (const el of Array.from(rawElements as ArrayLike<any>)) {
      const ariaDisabled = el?.getAttribute?.("aria-disabled") === "true";
      const specTooNew = el?.getAttribute?.("data-spec-too-new") === "true";
      if (!ariaDisabled && !specTooNew) continue;
      const nodeID = el?.getAttribute?.("data-node-id");
      if (typeof nodeID === "string" && nodeID) {
        unwritableIDs.add(nodeID);
      }
    }
  }

  const seen = new Set<string>();
  const targets: string[] = [];
  for (const id of context.selectedDocumentIDs ?? []) {
    if (typeof id !== "string" || !SIYUAN_BLOCK_ID_RE.test(id)) continue;
    if (unwritableIDs.has(id) || seen.has(id)) continue;
    seen.add(id);
    targets.push(id);
  }
  return targets;
}

/**
 * Resolves the target menu action:
 * - `"unlock"` iff every selected document is currently locked (`custom-sy-readonly === "true"`).
 * - `"lock"` whenever at least one selected document is unlocked or unconfirmed.
 */
export function resolveMenuLockIntent(
  targetIDs: readonly string[],
  attrsMap: BlockAttrsMap | null | undefined,
): DocEditLockIntent {
  if (targetIDs.length === 0 || !attrsMap || typeof attrsMap !== "object") {
    return "lock";
  }
  const allLocked = targetIDs.every(id => attrsMap[id]?.[CUSTOM_SY_READONLY] === "true");
  return allLocked ? "unlock" : "lock";
}

export interface DocEditLockDeps {
  kernel: Pick<KernelClient, "post">;
  getScope: () => FeatureScope | undefined;
  getFeedback: () => UiFeedback | undefined;
  getSettings: () => QuickToolsConfig;
  t: (key: string, values?: Record<string, string | number>) => string;
  isHostReadonly?: () => boolean;
}

export class DocEditLockController {
  private executing = false;

  constructor(private readonly deps: DocEditLockDeps) {}

  private hostReadonly(): boolean {
    return this.deps.isHostReadonly ? this.deps.isHostReadonly() : isHostGlobalReadonly();
  }

  buildMenuItems(context: HostMenuContext): readonly OmniMenuItem[] {
    if (!this.deps.getSettings().docEditLockEnabled) return [];
    if (this.hostReadonly()) return [];

    const targetIDs = extractDocLockTargets(context);
    if (targetIDs.length === 0) return [];

    let anchoredIntent: DocEditLockIntent = "lock";

    return [
      {
        id: "doc-edit-lock",
        label: this.deps.t("quickTools.docEditLock.menuLock"),
        icon: "iconLock",
        checked: false,
        disabled: true,
        onMount: handle => {
          void this.hydrateMenuItem(targetIDs, handle, resolved => {
            anchoredIntent = resolved;
          });
        },
        run: () => this.execute(targetIDs, anchoredIntent),
      },
    ];
  }

  private async hydrateMenuItem(
    targetIDs: readonly string[],
    handle: OmniMenuActionHandle,
    onResolved: (intent: DocEditLockIntent) => void,
  ): Promise<void> {
    const scope = this.deps.getScope();
    if (!scope?.active) return;

    try {
      const response = await this.deps.kernel.post<BlockAttrsMap>(
        "/api/attr/batchGetBlockAttrs",
        { ids: [...targetIDs] },
        { signal: scope.signal },
      );
      if (!handle.isConnected()) return;
      const intent = resolveMenuLockIntent(targetIDs, response.data);
      onResolved(intent);
      if (intent === "unlock") {
        handle.update({
          icon: "iconUnlock",
          label: this.deps.t("quickTools.docEditLock.menuUnlock"),
          checked: true,
          disabled: false,
        });
      } else {
        handle.update({
          icon: "iconLock",
          label: this.deps.t("quickTools.docEditLock.menuLock"),
          checked: false,
          disabled: false,
        });
      }
    } catch (error) {
      if (isAbortError(error) || !handle.isConnected()) return;
      onResolved("lock");
      handle.update({
        icon: "iconLock",
        label: this.deps.t("quickTools.docEditLock.menuLock"),
        checked: false,
        disabled: false,
      });
    }
  }

  async execute(targetIDs: readonly string[], intent: DocEditLockIntent): Promise<void> {
    const scope = this.deps.getScope();
    const feedback = this.deps.getFeedback();
    if (!scope?.active || !feedback || targetIDs.length === 0 || this.executing) return;
    if (this.hostReadonly()) return;

    const failedKey = intent === "lock"
      ? "quickTools.docEditLock.lockFailed"
      : "quickTools.docEditLock.unlockFailed";

    this.executing = true;
    try {
      // Step 1: Fetch real-time attribute baseline for all selected documents
      const beforeResponse = await this.deps.kernel.post<BlockAttrsMap>(
        "/api/attr/batchGetBlockAttrs",
        { ids: [...targetIDs] },
        { signal: scope.signal },
      );
      const beforeMap = beforeResponse.data;

      const allReadable = Boolean(beforeMap && typeof beforeMap === "object" && !Array.isArray(beforeMap))
        && targetIDs.every(id => {
          const attrs = beforeMap[id];
          return Boolean(attrs && typeof attrs === "object" && !Array.isArray(attrs));
        });

      if (!allReadable) {
        feedback.notify(
          this.deps.t(failedKey, { reason: this.deps.t("quickTools.docEditLock.docUnavailable") }),
          "error",
          { timeout: 5000 },
        );
        return;
      }

      // Step 2: Filter documents needing update and write via batchSetBlockAttrs
      const idsToUpdate = targetIDs.filter(id => {
        const isLocked = beforeMap[id]?.[CUSTOM_SY_READONLY] === "true";
        return intent === "lock" ? !isLocked : isLocked;
      });

      if (idsToUpdate.length === 0) {
        if (targetIDs.length === 1) {
          feedback.notify(
            this.deps.t(
              intent === "lock"
                ? "quickTools.docEditLock.singleAlreadyLocked"
                : "quickTools.docEditLock.singleAlreadyUnlocked",
            ),
            "info",
            { timeout: 4000 },
          );
        } else {
          feedback.notify(
            this.deps.t(
              intent === "lock"
                ? "quickTools.docEditLock.batchAlreadyLocked"
                : "quickTools.docEditLock.batchAlreadyUnlocked",
              { count: targetIDs.length },
            ),
            "info",
            { timeout: 4000 },
          );
        }
        return;
      }

      const desiredAttrValue = intent === "lock" ? "true" : "";
      try {
        await this.deps.kernel.post(
          "/api/attr/batchSetBlockAttrs",
          {
            blockAttrs: idsToUpdate.map(id => ({
              id,
              attrs: { [CUSTOM_SY_READONLY]: desiredAttrValue },
            })),
          },
          { signal: scope.signal },
        );
      } catch (writeError) {
        if (isAbortError(writeError)) return;
        if (getKernelOutcome(writeError) === "unknown") {
          feedback.notify(
            this.deps.t("quickTools.docEditLock.unknownOutcome"),
            "error",
            { timeout: 5000 },
          );
          return;
        }
        feedback.notify(
          this.deps.t(failedKey, { reason: describeError(writeError) }),
          "error",
          { timeout: 5000 },
        );
        return;
      }

      // Step 3: Re-read attributes from kernel to verify target state
      const afterResponse = await this.deps.kernel.post<BlockAttrsMap>(
        "/api/attr/batchGetBlockAttrs",
        { ids: [...targetIDs] },
        { signal: scope.signal },
      );
      const afterMap = afterResponse.data;

      let verifiedCount = 0;
      if (afterMap && typeof afterMap === "object" && !Array.isArray(afterMap)) {
        for (const id of targetIDs) {
          const entry = afterMap[id];
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
          const isLocked = entry[CUSTOM_SY_READONLY] === "true";
          if ((intent === "lock" && isLocked) || (intent === "unlock" && !isLocked)) {
            verifiedCount++;
          }
        }
      }

      if (verifiedCount === targetIDs.length) {
        if (targetIDs.length === 1) {
          feedback.notify(
            this.deps.t(
              intent === "lock"
                ? "quickTools.docEditLock.singleLocked"
                : "quickTools.docEditLock.singleUnlocked",
            ),
            "info",
            { timeout: 4000 },
          );
        } else {
          feedback.notify(
            this.deps.t(
              intent === "lock"
                ? "quickTools.docEditLock.batchLocked"
                : "quickTools.docEditLock.batchUnlocked",
              { count: targetIDs.length },
            ),
            "info",
            { timeout: 4000 },
          );
        }
      } else {
        const unverifiedCount = targetIDs.length - verifiedCount;
        feedback.notify(
          this.deps.t(
            intent === "lock"
              ? "quickTools.docEditLock.verifyLockIncomplete"
              : "quickTools.docEditLock.verifyUnlockIncomplete",
            {
              total: targetIDs.length,
              verified: verifiedCount,
              unverified: unverifiedCount,
            },
          ),
          "error",
          { timeout: 5000 },
        );
      }
    } catch (error) {
      if (isAbortError(error)) return;
      feedback.notify(
        this.deps.t(failedKey, { reason: describeError(error) }),
        "error",
        { timeout: 5000 },
      );
    } finally {
      this.executing = false;
    }
  }
}
