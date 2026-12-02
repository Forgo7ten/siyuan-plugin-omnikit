import type {
  HostMenuContext,
  MenuRegistry,
  OmniMenuItem,
} from "../../../core/feedback/MenuRegistry.ts";
import { extractActiveBoxDocRootID } from "../../../core/feedback/MenuRouter.ts";
import type { FeatureScope } from "../../../core/framework/FeatureScope.ts";
import { resolveNotebookID } from "../../../core/host/ProtyleAdapter.ts";
import { classifyBlockMenuTarget, isValidBlockID } from "../policy/menuGate.ts";
import { CHILD_DOC_SORTER_ID } from "../policy/settings.ts";
import type { OrganizeScopeSpec } from "../services/ChildDocOrganizerService.ts";
import type { AutoSortRuleStore, AutoSortTargetKind } from "../store/AutoSortRuleStore.ts";
import type { TranslateFn } from "./outcomeNotice.ts";

export interface MenuContributionHandlers {
  t: TranslateFn;
  ruleStore: AutoSortRuleStore;
  runManualSingleDoc: (docID: string, move: boolean, targetScope: OrganizeScopeSpec) => Promise<void>;
  toggleAutoBinding: (params: {
    blockID: string;
    rootID: string;
    notebookID?: string;
    targetKind: AutoSortTargetKind;
    avID?: string;
  }) => Promise<void>;
}

function extractMenuNotebookID(menuCtx: HostMenuContext): string | undefined {
  const candidate = resolveNotebookID(menuCtx.protyle ?? menuCtx.detail);
  return isValidBlockID(candidate) ? candidate : undefined;
}

function isSingleDocTreeSelection(menuCtx: HostMenuContext): string | undefined {
  const detailType = menuCtx.detail?.type;
  if (
    detailType === "items" ||
    detailType === "notebooks" ||
    detailType === "docs"
  ) {
    return undefined;
  }
  if (detailType === "notebook" && !extractActiveBoxDocRootID(menuCtx.detail)) {
    return undefined;
  }
  const selectedIDs = (menuCtx.selectedDocumentIDs ?? []).filter(isValidBlockID);
  if (selectedIDs.length !== 1) return undefined;
  if (typeof menuCtx.selectedDocumentCount === "number" && menuCtx.selectedDocumentCount !== 1) {
    return undefined;
  }
  return selectedIDs[0];
}

export function registerChildDocSorterMenus(
  menus: MenuRegistry,
  scope: FeatureScope,
  handlers: MenuContributionHandlers,
): void {
  const { t, ruleStore, runManualSingleDoc, toggleAutoBinding } = handlers;

  const buildSingleDocumentSubmenu = (docID: string, notebookID?: string): OmniMenuItem[] => [
    {
      id: "move-and-sort",
      icon: "iconMove",
      label: t("childDocSorter.menuMoveAndSort"),
      run: () => runManualSingleDoc(docID, true, { type: "document" }),
    },
    {
      id: "sort-children",
      icon: "iconSort",
      label: t("childDocSorter.menuSort"),
      run: () => runManualSingleDoc(docID, false, { type: "document" }),
    },
    {
      id: "auto-doc",
      label: t("childDocSorter.menuAutoDoc"),
      checked: ruleStore.has(docID),
      run: () =>
        toggleAutoBinding({
          blockID: docID,
          rootID: docID,
          notebookID,
          targetKind: "document",
        }),
    },
  ];

  // 1. Document title menu & Topbar menu
  for (const loc of ["doc-title", "topbar"] as const) {
    menus.contribute(
      scope,
      CHILD_DOC_SORTER_ID,
      loc,
      "doc-actions",
      (menuCtx: HostMenuContext) => {
        const docID = menuCtx.rootID;
        if (!isValidBlockID(docID)) return [];
        const notebookID = extractMenuNotebookID(menuCtx);
        return [
          {
            id: "group",
            icon: "iconSort",
            label: t("childDocSorter.menuGroup"),
            submenu: buildSingleDocumentSubmenu(docID, notebookID),
          },
        ];
      },
      (menuCtx: HostMenuContext) => isValidBlockID(menuCtx.rootID),
    );
  }

  // 2. Document tree menu: strictly single-document selection only (including active `boxDoc`)
  menus.contribute(
    scope,
    CHILD_DOC_SORTER_ID,
    "doc-tree",
    "tree-actions",
    (menuCtx: HostMenuContext) => {
      const docID = isSingleDocTreeSelection(menuCtx);
      if (!docID) return [];
      const notebookID = extractMenuNotebookID(menuCtx);
      return [
        {
          id: "group",
          icon: "iconSort",
          label: t("childDocSorter.menuGroup"),
          submenu: buildSingleDocumentSubmenu(docID, notebookID),
        },
      ];
    },
    (menuCtx: HostMenuContext) => isSingleDocTreeSelection(menuCtx) !== undefined,
  );

  // 3. Block icon menu (`blockicon`) — single-pass smart gating inside `provider`
  menus.contribute(
    scope,
    CHILD_DOC_SORTER_ID,
    "blockicon",
    "block-actions",
    (menuCtx: HostMenuContext) => {
      const rootID = menuCtx.rootID;
      if (!isValidBlockID(rootID)) return [];
      const notebookID = extractMenuNotebookID(menuCtx);

      const rawBlocks = Array.isArray(menuCtx.detail?.blockElements)
        ? menuCtx.detail.blockElements
        : [];
      const inspected = classifyBlockMenuTarget(
        rawBlocks,
        menuCtx.targetElement,
        blockID => ruleStore.has(blockID),
      );

      if (inspected.kind === "single-av" && inspected.blockID) {
        const { blockID, avID } = inspected;
        return [
          {
            id: "av-group",
            icon: "iconSort",
            label: t("childDocSorter.menuGroup"),
            submenu: [
              {
                id: "av-move-and-sort",
                icon: "iconMove",
                label: t("childDocSorter.menuAvMoveAndSort"),
                disabled: !avID,
                run: () =>
                  avID
                    ? runManualSingleDoc(rootID, true, { type: "av", blockID, avID })
                    : undefined,
              },
              {
                id: "av-sort",
                icon: "iconSort",
                label: t("childDocSorter.menuAvSort"),
                disabled: !avID,
                run: () =>
                  avID
                    ? runManualSingleDoc(rootID, false, { type: "av", blockID, avID })
                    : undefined,
              },
              {
                id: "auto-av",
                label: t("childDocSorter.menuAutoAv"),
                checked: ruleStore.has(blockID),
                disabled: !avID && !ruleStore.has(blockID),
                run: () =>
                  toggleAutoBinding({
                    blockID,
                    rootID,
                    notebookID,
                    targetKind: "av",
                    avID,
                  }),
              },
            ],
          },
        ];
      }

      if (inspected.kind === "single-block" && inspected.blockID) {
        const { blockID, hasActionableRefs } = inspected;
        return [
          {
            id: "block-group",
            icon: "iconSort",
            label: t("childDocSorter.menuGroup"),
            submenu: [
              {
                id: "block-move-and-sort",
                icon: "iconMove",
                label: t("childDocSorter.menuBlockMoveAndSort"),
                disabled: !hasActionableRefs,
                run: () =>
                  runManualSingleDoc(rootID, true, {
                    type: "blocks",
                    blockIDs: [blockID],
                  }),
              },
              {
                id: "auto-block",
                label: t("childDocSorter.menuAutoBlock"),
                checked: ruleStore.has(blockID),
                run: () =>
                  toggleAutoBinding({
                    blockID,
                    rootID,
                    notebookID,
                    targetKind: "block",
                  }),
              },
            ],
          },
        ];
      }

      if (inspected.kind === "multi-block" && inspected.blockIDs && inspected.blockIDs.length > 0) {
        const targetIDs = [...inspected.blockIDs];
        return [
          {
            id: "multi-block-move-sort",
            icon: "iconMove",
            label: t("childDocSorter.menuBlockMoveAndSort"),
            run: () =>
              runManualSingleDoc(rootID, true, {
                type: "blocks",
                blockIDs: targetIDs,
              }),
          },
        ];
      }

      return [];
    },
  );
}
