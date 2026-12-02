import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { MenuRegistry } from "../../../src/core/feedback/MenuRegistry.ts";
import { UiFeedback } from "../../../src/core/feedback/UiFeedback.ts";
import { featureConfigFile } from "../../../src/core/framework/FeatureRegistration.ts";
import { FeatureScope } from "../../../src/core/framework/FeatureScope.ts";
import { setFrontendResolver } from "../../../src/core/host/Platform.ts";
import { SettingsManager } from "../../../src/core/store/SettingsManager.ts";
import { ChildDocSorterFeature } from "../../../src/features/child-doc-sorter/ChildDocSorterFeature.ts";
import {
  CHILD_DOC_SORTER_ID,
  childDocSorterSettingsCodec,
  defaultChildDocSorterConfig,
} from "../../../src/features/child-doc-sorter/policy/settings.ts";
import {
  AutoSortWatcher,
  matchWsMainAffectedRoots,
} from "../../../src/features/child-doc-sorter/runtime/AutoSortWatcher.ts";
import {
  buildBottomUpMoveBatches,
  ChildDocOrganizerService,
  classifyCandidateMove,
  computeChildSortOrder,
  DocumentBusyError,
  isMovableCandidateDoc,
} from "../../../src/features/child-doc-sorter/services/ChildDocOrganizerService.ts";
import { AutoSortRuleStore } from "../../../src/features/child-doc-sorter/store/AutoSortRuleStore.ts";

const BOX_1 = "20261201030000-boxdoc1"; // Also serves as boxDoc ID when `id === box`
const BOX_2 = "20261201030000-boxdoc2";
const ENC_BOX = "20261201030000-encbox1";

const ANCESTOR = "20261201030000-ancest1";
const PARENT = "20261201030000-parent1";
const EXT_A = "20261201030000-extdoca";
const EXT_A_CHILD = "20261201030000-extachd";
const EXT_B_OTHER_BOX = "20261201030000-extdocb";
const EXT_ENC_DOC = "20261201030000-encdoc1";
const EXISTING_CHILD_1 = "20261201030000-child01";
const EXISTING_CHILD_2 = "20261201030000-child02";
const UNREF_X = "20261201030000-unrefxx";
const NESTED_1 = "20261201030000-nested1";
const NESTED_2 = "20261201030000-nested2";
const PARA_NON_DOC = "20261201030000-parablk";
const AV_BLOCK = "20261201030000-avblk01";
const AV_ID = "20261201030000-avid001";
const LIST_BLOCK = "20261201030000-lstbk01";

/**
 * Realistic SiYuan kernel workspace simulator matching SiYuan v3.8 contracts:
 * - SQLite `blocks` omits encrypted notebooks (`ENC_BOX`)
 * - `moveDocsByID` enforces SiYuan's real `IsBoxDocPath` (err 341), `IsSameCryptoBoundary` (err 391),
 *   and `FilterSelfChildDocs` (drops child path if ancestor path is in same `fromIDs` batch!)
 * - `listDocsByPath` resolves `effectiveSortMode` across doc -> ancestor -> notebook -> global
 *   and maps `boxDoc` children at `"/"`
 * - Tracks any unhandled endpoint call in `unhandledErrors` so zero unexpected errors can hide behind catches.
 */
function buildRealisticKernelWorkspace({
  notebookSortMode = 6,
  docSortModes = {},
  domByBlock = {},
  avRowsById = {},
  extraBlocks = [],
} = {}) {
  const notebooks = new Map([
    [BOX_1, { id: BOX_1, name: "Main Notebook", closed: false, encrypted: false, sortMode: notebookSortMode }],
    [BOX_2, { id: BOX_2, name: "Second Notebook", closed: false, encrypted: false, sortMode: 6 }],
    [ENC_BOX, { id: ENC_BOX, name: "Vault Notebook", closed: false, encrypted: true, sortMode: 6 }],
  ]);

  const docSortModeMap = new Map(Object.entries(docSortModes));

  const blocks = new Map([
    [BOX_1, { id: BOX_1, root_id: BOX_1, box: BOX_1, path: `/${BOX_1}.sy`, hpath: "/", type: "d", sort: 0 }],
    [ANCESTOR, { id: ANCESTOR, root_id: ANCESTOR, box: BOX_1, path: `/${ANCESTOR}.sy`, hpath: "/Ancestor", type: "d", sort: 1 }],
    [PARENT, { id: PARENT, root_id: PARENT, box: BOX_1, path: `/${ANCESTOR}/${PARENT}.sy`, hpath: "/Ancestor/Parent", type: "d", sort: 1 }],
    [EXT_A, { id: EXT_A, root_id: EXT_A, box: BOX_1, path: `/${EXT_A}.sy`, hpath: "/ExtA", type: "d", sort: 2 }],
    [EXT_A_CHILD, { id: EXT_A_CHILD, root_id: EXT_A_CHILD, box: BOX_1, path: `/${EXT_A}/${EXT_A_CHILD}.sy`, hpath: "/ExtA/ExtAChild", type: "d", sort: 1 }],
    [EXT_B_OTHER_BOX, { id: EXT_B_OTHER_BOX, root_id: EXT_B_OTHER_BOX, box: BOX_2, path: `/${EXT_B_OTHER_BOX}.sy`, hpath: "/ExtB", type: "d", sort: 1 }],
    [EXT_ENC_DOC, { id: EXT_ENC_DOC, root_id: EXT_ENC_DOC, box: ENC_BOX, path: `/${EXT_ENC_DOC}.sy`, hpath: "/SecretDoc", type: "d", sort: 1 }],
    [EXISTING_CHILD_1, { id: EXISTING_CHILD_1, root_id: EXISTING_CHILD_1, box: BOX_1, path: `/${ANCESTOR}/${PARENT}/${EXISTING_CHILD_1}.sy`, hpath: "/Ancestor/Parent/C1", type: "d", sort: 1 }],
    [EXISTING_CHILD_2, { id: EXISTING_CHILD_2, root_id: EXISTING_CHILD_2, box: BOX_1, path: `/${ANCESTOR}/${PARENT}/${EXISTING_CHILD_2}.sy`, hpath: "/Ancestor/Parent/C2", type: "d", sort: 2 }],
    [UNREF_X, { id: UNREF_X, root_id: UNREF_X, box: BOX_1, path: `/${ANCESTOR}/${PARENT}/${UNREF_X}.sy`, hpath: "/Ancestor/Parent/Unref", type: "d", sort: 3 }],
    [NESTED_1, { id: NESTED_1, root_id: NESTED_1, box: BOX_1, path: `/${ANCESTOR}/${PARENT}/${EXISTING_CHILD_1}/${NESTED_1}.sy`, hpath: "/Ancestor/Parent/C1/N1", type: "d", sort: 1 }],
    [NESTED_2, { id: NESTED_2, root_id: NESTED_2, box: BOX_1, path: `/${ANCESTOR}/${PARENT}/${EXISTING_CHILD_1}/${NESTED_2}.sy`, hpath: "/Ancestor/Parent/C1/N2", type: "d", sort: 2 }],
    [PARA_NON_DOC, { id: PARA_NON_DOC, root_id: EXT_A, box: BOX_1, path: `/${EXT_A}.sy`, hpath: "/ExtA", type: "p", sort: 0 }],
    [AV_BLOCK, { id: AV_BLOCK, root_id: PARENT, box: BOX_1, path: `/${ANCESTOR}/${PARENT}.sy`, hpath: "/Ancestor/Parent", type: "av", markdown: `<div data-type="NodeAttributeView" data-av-id="${AV_ID}"></div>`, sort: 0 }],
    [LIST_BLOCK, { id: LIST_BLOCK, root_id: PARENT, box: BOX_1, path: `/${ANCESTOR}/${PARENT}.sy`, hpath: "/Ancestor/Parent", type: "l", sort: 0 }],
    ...extraBlocks,
  ]);

  const calls = [];
  const unhandledErrors = [];

  function resolveEffectiveSortMode(boxID, listPath) {
    if (listPath && listPath !== "/") {
      const clean = listPath.replace(/\.sy$/, "");
      const parts = clean.split("/").filter(Boolean);
      for (let i = parts.length - 1; i >= 0; i--) {
        const docID = parts[i];
        if (docSortModeMap.has(docID)) {
          return docSortModeMap.get(docID);
        }
      }
    }
    return notebooks.get(boxID)?.sortMode ?? 6;
  }

  const kernel = {
    async post(url, payload = {}) {
      calls.push({ url, payload: structuredClone(payload) });

      if (url === "/api/sqlite/flushTransaction") {
        return { code: 0, data: null, msg: "" };
      }

      if (url === "/api/notebook/lsNotebooks") {
        return {
          code: 0,
          data: { notebooks: [...notebooks.values()].map(n => ({ ...n })) },
          msg: "",
        };
      }

      if (url === "/api/block/getBlockDOMs") {
        const out = {};
        for (const id of payload.ids ?? []) {
          const blk = blocks.get(id);
          // Enforce real SiYuan rule: encrypted notebook returns `""` unless `notebook` is passed!
          if (blk && notebooks.get(blk.box)?.encrypted && payload.notebook !== blk.box) {
            out[id] = "";
            continue;
          }
          out[id] = domByBlock[id] ?? "";
        }
        return { code: 0, data: out, msg: "" };
      }

      if (url === "/api/av/renderAttributeView") {
        const boundIDs = avRowsById[payload.id] ?? [];
        return {
          code: 0,
          data: {
            viewType: "table",
            view: {
              rows: boundIDs.map(id => ({
                cells: [{ value: { type: "block", isDetached: false, block: { id } } }],
              })),
            },
          },
          msg: "",
        };
      }

      if (url === "/api/query/sql") {
        const stmt = payload.stmt;
        if (/WHERE\s+type\s*=\s*'av'/i.test(stmt)) {
          const rootMatches = [...stmt.matchAll(/'(\d{14}-[a-zA-Z0-9]{7})'/g)].map(m => m[1]);
          const rootSet = new Set(rootMatches);
          const rows = [...blocks.values()]
            .filter(b => b.type === "av" && rootSet.has(b.root_id) && !notebooks.get(b.box)?.encrypted)
            .map(b => ({ root_id: b.root_id, markdown: b.markdown ?? "" }));
          return { code: 0, data: rows, msg: "" };
        }

        const idMatches = [...stmt.matchAll(/'(\d{14}-[a-zA-Z0-9]{7})'/g)].map(m => m[1]);
        const onlyDocs = /type\s*=\s*'d'/i.test(stmt);
        const rows = [];
        for (const id of idMatches) {
          const blk = blocks.get(id);
          if (!blk) continue;
          // Encrypted notebooks are NOT indexed in global SQLite `blocks`
          if (notebooks.get(blk.box)?.encrypted) continue;
          if (onlyDocs && blk.type !== "d") continue;
          rows.push({ ...blk });
        }
        return { code: 0, data: rows, msg: "" };
      }

      if (url === "/api/block/checkBlocksExist") {
        const out = {};
        for (const id of payload.ids ?? []) {
          out[id] = blocks.has(id);
        }
        return { code: 0, data: out, msg: "" };
      }

      if (url === "/api/block/getBlockInfo") {
        const blk = blocks.get(payload.id);
        if (!blk) throw new Error(`Block not found: ${payload.id}`);
        return {
          code: 0,
          data: {
            rootID: blk.root_id,
            rootTitle: blk.hpath?.split("/").pop() ?? "",
            box: blk.box,
            path: blk.path,
            rootChildID: blk.id,
          },
          msg: "",
        };
      }

      if (url === "/api/filetree/getHPathByID") {
        const blk = blocks.get(payload.id);
        return { code: 0, data: blk?.hpath ?? "", msg: "" };
      }

      if (url === "/api/filetree/moveDocsByID") {
        const dest = blocks.get(payload.toID);
        if (!dest) throw new Error(`Target doc not found: ${payload.toID}`);
        const destEncrypted = notebooks.get(dest.box)?.encrypted === true;

        // Pre-flight checks matching SiYuan `MoveDocs` (`kernel/model/file.go:1875-1910`)
        const sourceDocs = payload.fromIDs.map(id => {
          const doc = blocks.get(id);
          if (!doc) throw new Error(`Source doc not found: ${id}`);
          if (doc.id === doc.box) {
            throw new Error("Err 341: boxDoc cannot be moved");
          }
          const srcEncrypted = notebooks.get(doc.box)?.encrypted === true;
          if (doc.box !== dest.box && (srcEncrypted || destEncrypted)) {
            throw new Error("Err 391: cannot move across crypto boundary");
          }
          return doc;
        });

        // SiYuan `FilterSelfChildDocs`: drops any doc whose ancestor is in the same batch!
        const filtered = sourceDocs.filter(doc => {
          return !sourceDocs.some(
            other =>
              other.id !== doc.id &&
              other.box === doc.box &&
              doc.path.startsWith(`${other.path.replace(/\.sy$/, "")}/`),
          );
        });

        const destDir = dest.id === dest.box ? "" : dest.path.replace(/\.sy$/, "");
        for (const movedDoc of filtered) {
          const oldPrefix = `${movedDoc.path.replace(/\.sy$/, "")}/`;
          const newPath = `${destDir}/${movedDoc.id}.sy`;
          const newPrefix = `${destDir}/${movedDoc.id}/`;
          // Move any remaining descendants along with `movedDoc`
          for (const b of blocks.values()) {
            if (b.box === movedDoc.box && b.path.startsWith(oldPrefix)) {
              b.box = dest.box;
              b.path = newPrefix + b.path.slice(oldPrefix.length);
            }
          }
          movedDoc.box = dest.box;
          movedDoc.path = newPath;
          movedDoc.sort = 999;
        }
        return { code: 0, data: null, msg: "" };
      }

      if (url === "/api/filetree/listDocsByPath") {
        const effectiveSortMode = typeof payload.sort === "number"
          ? payload.sort
          : resolveEffectiveSortMode(payload.notebook, payload.path);

        if (payload.path !== "/" && payload.path === `/${payload.notebook}.sy`) {
          // Real SiYuan `box.Ls` returns `[]` if `/<boxID>.sy` is passed instead of `"/"`!
          return { code: 0, data: { box: payload.notebook, path: payload.path, files: [], effectiveSortMode }, msg: "" };
        }

        const parentDir = payload.path === "/" ? "" : payload.path.replace(/\.sy$/, "");
        const children = [...blocks.values()]
          .filter(b => {
            if (b.type !== "d" || b.box !== payload.notebook) return false;
            if (payload.path === "/" && b.id === b.box) return false; // `ListDocTree` excludes `boxDoc` itself
            return b.path.slice(0, b.path.lastIndexOf("/")) === parentDir;
          });

        if (effectiveSortMode === 6) {
          children.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
        } else {
          // Simulate non-custom sort order (reverse ID order) while preserving `sort` weights!
          children.sort((a, b) => b.id.localeCompare(a.id));
        }

        const files = children.map(c => {
          const childDir = c.path.replace(/\.sy$/, "");
          const subCount = [...blocks.values()].filter(
            x => x.type === "d" && x.box === c.box && x.path.startsWith(`${childDir}/`),
          ).length;
          return {
            id: c.id,
            path: c.path,
            sort: c.sort,
            subFileCount: subCount,
          };
        });
        return { code: 0, data: { box: payload.notebook, path: payload.path, files, effectiveSortMode }, msg: "" };
      }

      if (url === "/api/filetree/setSort") {
        for (const item of payload.docSorts) {
          const doc = blocks.get(item.id);
          if (doc) doc.sort = item.sort;
        }
        return { code: 0, data: { docIDs: payload.docSorts.map(i => i.id) }, msg: "" };
      }

      if (url === "/api/filetree/setDocSortMode") {
        docSortModeMap.set(payload.id, payload.sortMode);
        return { code: 0, data: { id: payload.id, sortMode: payload.sortMode }, msg: "" };
      }

      if (url === "/api/notebook/getNotebookConf") {
        const nb = notebooks.get(payload.notebook);
        return { code: 0, data: { box: payload.notebook, conf: { sortMode: nb?.sortMode ?? 6 } }, msg: "" };
      }

      if (url === "/api/notebook/setNotebookConf") {
        const nb = notebooks.get(payload.notebook);
        if (nb) nb.sortMode = payload.conf.sortMode;
        return { code: 0, data: payload.conf, msg: "" };
      }

      const err = new Error(`Unhandled mock kernel endpoint: ${url}`);
      unhandledErrors.push(err);
      throw err;
    },
  };

  return {
    blocks,
    notebooks,
    docSortModeMap,
    calls,
    unhandledErrors,
    kernel,
    avRowsById,
    domByBlock,
  };
}

test("classifyCandidateMove and buildBottomUpMoveBatches handle cycles, boxDoc, crypto boundaries, and nested external parents", () => {
  const notebooks = new Map([
    [BOX_1, { id: BOX_1, name: "B1", closed: false, encrypted: false }],
    [BOX_2, { id: BOX_2, name: "B2", closed: false, encrypted: false }],
    [ENC_BOX, { id: ENC_BOX, name: "Enc", closed: false, encrypted: true }],
  ]);
  const parent = { id: PARENT, box: BOX_1, path: `/${ANCESTOR}/${PARENT}.sy` };

  assert.equal(isMovableCandidateDoc(parent, parent, false, notebooks), false);
  assert.equal(isMovableCandidateDoc(parent, { id: ANCESTOR, box: BOX_1, path: `/${ANCESTOR}.sy` }, false, notebooks), false);
  // `boxDoc` (`id === box`) is never movable
  assert.equal(isMovableCandidateDoc(parent, { id: BOX_1, box: BOX_1, path: `/${BOX_1}.sy` }, false, notebooks), false);
  assert.equal(isMovableCandidateDoc(parent, { id: BOX_2, box: BOX_2, path: `/${BOX_2}.sy` }, false, notebooks), false);
  // Cross-crypto-boundary rejected even when `sameNotebookOnly === false`
  assert.equal(
    classifyCandidateMove(parent, { id: EXT_ENC_DOC, box: ENC_BOX, path: `/${EXT_ENC_DOC}.sy` }, false, notebooks),
    "skip-crypto-boundary",
  );
  // Normal cross-notebook allowed when `sameNotebookOnly === false`, skipped with `"skip-same-notebook"` when `true`
  assert.equal(
    classifyCandidateMove(parent, { id: EXT_B_OTHER_BOX, box: BOX_2, path: `/${EXT_B_OTHER_BOX}.sy` }, false, notebooks),
    "movable",
  );
  assert.equal(
    classifyCandidateMove(parent, { id: EXT_B_OTHER_BOX, box: BOX_2, path: `/${EXT_B_OTHER_BOX}.sy` }, true, notebooks),
    "skip-same-notebook",
  );

  // Bottom-up batching moves deepest child `/EXT_A/EXT_A_CHILD.sy` BEFORE `/EXT_A.sy`
  const batches = buildBottomUpMoveBatches([
    { id: EXT_A, box: BOX_1, path: `/${EXT_A}.sy` },
    { id: EXT_A_CHILD, box: BOX_1, path: `/${EXT_A}/${EXT_A_CHILD}.sy` },
    { id: EXT_B_OTHER_BOX, box: BOX_2, path: `/${EXT_B_OTHER_BOX}.sy` },
  ]);
  assert.deepEqual(batches, [
    [EXT_A_CHILD, EXT_B_OTHER_BOX],
    [EXT_A],
  ]);
});

test("ChildDocOrganizerService resolves 30 paragraph refs in 1 SQL query (zero N+1 getBlockInfo), flattens nested external docs bottom-up, skips boxDoc/crypto, and uses setDocSortMode", async () => {
  let cfg = {
    ...defaultChildDocSorterConfig(),
    unreferencedPosition: "bottom",
    sameNotebookOnly: false,
    autoEnableCustomSortMode: false,
  };

  // Add 30 non-document paragraph blocks to verify zero N+1 `getBlockInfo` fallback!
  const thirtyParas = Array.from({ length: 30 }, (_, i) => {
    const id = `20261201039900-para${String(i).padStart(3, "0")}`;
    return [id, { id, root_id: EXT_A, box: BOX_1, path: `/${EXT_A}.sy`, type: "p", sort: 0 }];
  });
  const paraSpans = thirtyParas.map(([id]) => `<span data-type="block-ref" data-id="${id}">P</span>`).join("");

  const domByBlock = {
    [PARENT]: `
      <div data-node-id="${PARENT}" data-type="NodeDocument">
        <div data-node-id="20261201030000-p000001" data-type="NodeParagraph">
          ${paraSpans}
          <span data-type="block-ref" data-id="${EXISTING_CHILD_2}">Child 2</span>
          <span data-type="block-ref" data-id="${BOX_1}">BoxDoc skipped safely</span>
          <span data-type="block-ref" data-id="${EXT_ENC_DOC}">Encrypted Box skipped safely</span>
          <span data-type="block-ref" data-id="${ANCESTOR}">Ancestor</span>
          <span data-type="block-ref" data-id="${PARENT}">Self</span>
        </div>
        <div data-node-id="${AV_BLOCK}" data-type="NodeAttributeView" data-av-id="${AV_ID}"></div>
      </div>
    `,
  };
  // Includes BOTH external parent `EXT_A` and its external child `EXT_A_CHILD`!
  const avRowsById = {
    [AV_ID]: [EXT_A, EXT_A_CHILD, EXISTING_CHILD_1, EXT_B_OTHER_BOX],
  };

  const ws = buildRealisticKernelWorkspace({
    notebookSortMode: 0,
    domByBlock,
    avRowsById,
    extraBlocks: thirtyParas,
  });
  const service = new ChildDocOrganizerService(ws.kernel, () => cfg);

  const first = await service.organizeDocument(PARENT, {
    move: true,
    scope: { type: "document" },
  });

  assert.equal(ws.unhandledErrors.length, 0);
  // Zero `getBlockInfo` calls for the 30 paragraph blocks! Only `EXT_ENC_DOC` (in encrypted box) uses `getBlockInfo`.
  const infoCalls = ws.calls.filter(c => c.url === "/api/block/getBlockInfo");
  assert.deepEqual(infoCalls.map(c => c.payload.id), [EXT_ENC_DOC]);

  // All 3 external docs (`EXT_A`, `EXT_A_CHILD`, `EXT_B_OTHER_BOX`) moved into direct children of `PARENT`,
  // while `BOX_1` and `EXT_ENC_DOC` were safely skipped without aborting the batch!
  assert.equal(first.movedCount, 3);
  assert.equal(first.affectedCount, 5);
  assert.equal(first.unaffectedCount, 1); // UNREF_X
  assert.equal(first.sortChanged, true);
  assert.equal(first.customSortActive, false);
  assert.equal(first.sortModeSwitched, false);

  const firstSortCall = ws.calls.find(c => c.url === "/api/filetree/setSort");
  assert.deepEqual(
    firstSortCall.payload.docSorts.map(s => s.id),
    [EXISTING_CHILD_2, EXT_A, EXT_A_CHILD, EXISTING_CHILD_1, EXT_B_OTHER_BOX, UNREF_X],
  );

  // Idempotent second run skips both `moveDocsByID` and `setSort`
  ws.calls.length = 0;
  const second = await service.organizeDocument(PARENT, {
    move: true,
    scope: { type: "document" },
  });
  assert.equal(second.movedCount, 0);
  assert.equal(second.sortChanged, false);
  assert.equal(ws.calls.some(c => c.url === "/api/filetree/setSort"), false);

  // Enable `autoEnableCustomSortMode: true` and `unreferencedPosition: "top"`:
  // sets document-level `setDocSortMode` on `PARENT` WITHOUT mutating notebook `BOX_1` sortMode!
  cfg = {
    ...cfg,
    unreferencedPosition: "top",
    autoEnableCustomSortMode: true,
  };
  ws.calls.length = 0;
  const third = await service.organizeDocument(PARENT, {
    move: false,
    scope: { type: "document" },
  });
  assert.equal(third.sortChanged, true);
  assert.equal(third.customSortActive, true);
  assert.equal(third.sortModeSwitched, true);
  assert.equal(ws.docSortModeMap.get(PARENT), 6);
  assert.equal(ws.notebooks.get(BOX_1).sortMode, 0); // Notebook global sortMode left untouched!
  const thirdSortCall = ws.calls.find(c => c.url === "/api/filetree/setSort");
  assert.deepEqual(
    thirdSortCall.payload.docSorts.map(s => s.id),
    [UNREF_X, EXISTING_CHILD_2, EXT_A, EXT_A_CHILD, EXISTING_CHILD_1, EXT_B_OTHER_BOX],
  );
});

test("ChildDocOrganizerService supports organizing inside a boxDoc (notebook root document) and inside an encrypted notebook", async () => {
  const ENC_CHILD_1 = "20261201030000-encc001";
  const ENC_CHILD_2 = "20261201030000-encc002";

  const domByBlock = {
    [BOX_1]: `<div data-node-id="${BOX_1}"><span data-type="block-ref" data-id="${EXT_A}">ExtA first</span><span data-type="block-ref" data-id="${ANCESTOR}">Ancestor second</span></div>`,
    [EXT_ENC_DOC]: `<div data-node-id="${EXT_ENC_DOC}"><span data-type="block-ref" data-id="${ENC_CHILD_2}">C2</span><span data-type="block-ref" data-id="${ENC_CHILD_1}">C1</span></div>`,
  };

  const ws = buildRealisticKernelWorkspace({
    notebookSortMode: 1,
    domByBlock,
    extraBlocks: [
      [ENC_CHILD_1, { id: ENC_CHILD_1, root_id: ENC_CHILD_1, box: ENC_BOX, path: `/${EXT_ENC_DOC}/${ENC_CHILD_1}.sy`, type: "d", sort: 1 }],
      [ENC_CHILD_2, { id: ENC_CHILD_2, root_id: ENC_CHILD_2, box: ENC_BOX, path: `/${EXT_ENC_DOC}/${ENC_CHILD_2}.sy`, type: "d", sort: 2 }],
    ],
  });

  const cfg = { ...defaultChildDocSorterConfig(), autoEnableCustomSortMode: true };
  const service = new ChildDocOrganizerService(ws.kernel, () => cfg);

  // 1. Organizing `BOX_1` (`boxDoc`) lists `"/"` and updates notebook `sortMode` to 6
  const boxSummary = await service.organizeDocument(BOX_1, {
    move: false,
    scope: { type: "document" },
  });
  assert.equal(boxSummary.affectedCount, 2);
  assert.equal(boxSummary.sortChanged, true);
  assert.equal(boxSummary.sortModeSwitched, true);
  assert.equal(ws.notebooks.get(BOX_1).sortMode, 6);

  // 2. Organizing `EXT_ENC_DOC` inside encrypted notebook passes `notebook: ENC_BOX` to `getBlockDOMs`
  const encSummary = await service.organizeDocument(EXT_ENC_DOC, {
    move: false,
    scope: { type: "document" },
  });
  assert.equal(encSummary.affectedCount, 2);
  assert.equal(encSummary.sortChanged, true);
  assert.equal(ws.unhandledErrors.length, 0);
});

test("ChildDocOrganizerService.organizeDocument sorts only direct children, ignores deeper grandchildren when move=false, and excludes non-document block-refs from referencedDocCount", async () => {
  const domByBlock = {
    [PARENT]: `
      <div data-node-id="${PARENT}" data-type="NodeDocument">
        <div data-type="NodeParagraph">
          <span data-type="block-ref" data-id="${EXISTING_CHILD_2}">C2</span>
          <span data-type="block-ref" data-id="${EXISTING_CHILD_1}">C1</span>
          <span data-type="block-ref" data-id="${NESTED_2}">Grandchild 2 not moved or sorted</span>
          <span data-type="block-ref" data-id="${PARA_NON_DOC}">Paragraph ref ignored</span>
        </div>
      </div>
    `,
  };
  const ws = buildRealisticKernelWorkspace({ domByBlock });
  const service = new ChildDocOrganizerService(ws.kernel, () => defaultChildDocSorterConfig());

  const res = await service.organizeDocument(PARENT, {
    move: false,
    scope: { type: "document" },
  });
  assert.equal(res.affectedCount, 2); // Only direct children `EXISTING_CHILD_2` & `EXISTING_CHILD_1`
  assert.equal(res.referencedDocCount, 3); // 3 genuine docs (`EXISTING_CHILD_2`, `EXISTING_CHILD_1`, `NESTED_2`), NOT `PARA_NON_DOC`!
  assert.equal(res.sortChanged, true);
  assert.equal(ws.blocks.get(NESTED_1).sort, 1);
  assert.equal(ws.blocks.get(NESTED_2).sort, 2);

  // When a parent document ONLY contains paragraph block-refs, `referencedDocCount` is 0
  ws.domByBlock[PARENT] = `<div data-node-id="${PARENT}"><span data-type="block-ref" data-id="${PARA_NON_DOC}">Only paragraph</span></div>`;
  const paraOnly = await service.organizeDocument(PARENT, {
    move: false,
    scope: { type: "document" },
  });
  assert.equal(paraOnly.referencedDocCount, 0);
  assert.equal(paraOnly.affectedCount, 0);
});

test("matchWsMainAffectedRoots ignores prose edits when only an AV rule is active, while matching AV ops and prose-sensitive rules", () => {
  const avOnlyRule = {
    blockID: AV_BLOCK,
    rootID: PARENT,
    targetKind: "av",
    avID: AV_ID,
    updatedAt: 1,
  };
  const avOnlyIndex = {
    byBlockID: new Map([[AV_BLOCK, avOnlyRule]]),
    byRootID: new Map([[PARENT, [avOnlyRule]]]),
    proseSensitiveRoots: new Set(),
    byAvID: new Map([[AV_ID, [avOnlyRule]]]),
    scopedAvToRoots: new Map(),
  };

  // Typing in an ordinary paragraph of `PARENT` does NOT wake up an AV-only binding!
  assert.deepEqual(
    matchWsMainAffectedRoots(
      {
        cmd: "transactions",
        data: [{ doOperations: [{ action: "update", id: "20261201030000-leafp01", data: "typing" }] }],
        context: { rootIDs: [PARENT] },
      },
      avOnlyIndex,
    ),
    [],
  );
  assert.deepEqual(
    matchWsMainAffectedRoots(
      {
        cmd: "savedoc",
        data: { rootID: PARENT, sources: [{ doOperations: [{ action: "update", id: "20261201030000-leafp01" }] }] },
      },
      avOnlyIndex,
    ),
    [],
  );

  // Database row/sort mutation with `op.avID = AV_ID` DOES match immediately!
  assert.deepEqual(
    matchWsMainAffectedRoots(
      {
        cmd: "transactions",
        data: [{ doOperations: [{ action: "sortAttrViewRow", avID: AV_ID }] }],
      },
      avOnlyIndex,
    ),
    [PARENT],
  );

  // `setDocSortMode` (`updateAttrs` changing ONLY `custom-sy-subdoc-sort-mode` + `updated`) does NOT self-wake a doc rule!
  const docRule = { blockID: PARENT, rootID: PARENT, targetKind: "document", updatedAt: 1 };
  const docIndex = {
    byBlockID: new Map([[PARENT, docRule]]),
    byRootID: new Map([[PARENT, [docRule]]]),
    proseSensitiveRoots: new Set([PARENT]),
    byAvID: new Map(),
    scopedAvToRoots: new Map(),
  };
  assert.deepEqual(
    matchWsMainAffectedRoots(
      {
        cmd: "transactions",
        data: [{
          rootID: PARENT,
          doOperations: [{
            action: "updateAttrs",
            id: PARENT,
            data: {
              old: { updated: "20261201220000" },
              new: { "custom-sy-subdoc-sort-mode": "6", updated: "20261201220001" },
            },
          }],
        }],
        context: { rootIDs: [PARENT] },
      },
      docIndex,
    ),
    [],
  );
});

test("AutoSortWatcher performs read-only warm-up, captures AV DOM refresh (setAttrViewGroup), self-heals migrated blocks, and shares mutex with manual runs", async () => {
  setFrontendResolver(() => "desktop");
  try {
    const storageFiles = new Map();
    const busListeners = new Map();
    const notices = [];

    const plugin = {
      name: "siyuan-plugin-omnikit",
      i18n: JSON.parse(await readFile(new URL("../../../src/i18n/zh-CN.json", import.meta.url), "utf8")),
      eventBus: {
        on(name, fn) { busListeners.set(name, fn); },
        off(name, fn) { if (busListeners.get(name) === fn) busListeners.delete(name); },
      },
      async saveData(file, content) {
        storageFiles.set(file, typeof content === "string" ? content : JSON.stringify(content));
      },
    };

    const fetchFn = async (_url, init) => {
      const body = JSON.parse(init.body);
      const name = body.path.split("/").pop();
      if (!storageFiles.has(name)) {
        return { status: 202, ok: true, text: async () => JSON.stringify({ code: 404 }) };
      }
      return { status: 200, ok: true, text: async () => storageFiles.get(name) };
    };

    const testReg = {
      id: CHILD_DOC_SORTER_ID,
      titleKey: "feature.childDocSorter.title",
      descriptionKey: "feature.childDocSorter.description",
      defaultEnabled: true,
      file: featureConfigFile(CHILD_DOC_SORTER_ID),
      codec: childDocSorterSettingsCodec,
      create: () => null,
      settingsView: () => null,
    };
    const settings = new SettingsManager(plugin, [testReg], fetchFn);
    await settings.load();
    assert.equal(settings.plugin, plugin);

    // Pre-populate a container `block` rule wrapping `AV_BLOCK` BEFORE cold start!
    const SUPER_CONTAINER = "20261201030000-supcnt1";
    const ruleStore = new AutoSortRuleStore(plugin, { fetchFn });
    await ruleStore.init();
    await ruleStore.upsert({ blockID: SUPER_CONTAINER, rootID: PARENT, targetKind: "block" });

    const domByBlock = {
      [PARENT]: `
        <div data-node-id="${PARENT}" data-type="NodeDocument">
          <div data-node-id="${SUPER_CONTAINER}" data-type="NodeSuperBlock">
            <div data-node-id="${AV_BLOCK}" data-type="NodeAttributeView" data-av-id="${AV_ID}"></div>
          </div>
        </div>
      `,
      [SUPER_CONTAINER]: `
        <div data-node-id="${SUPER_CONTAINER}" data-type="NodeSuperBlock">
          <div data-node-id="${AV_BLOCK}" data-type="NodeAttributeView" data-av-id="${AV_ID}"></div>
        </div>
      `,
    };
    const avRowsById = { [AV_ID]: [EXT_A, EXISTING_CHILD_1] };

    // Fake `MutationObserver` to verify `refreshAttributeView` (`data-render` re-render after `setAttrViewGroup`)
    // and `destroy-protyle` observer disconnection!
    let observerCallback = null;
    let disconnectCount = 0;
    let observeCount = 0;
    const prevMO = globalThis.MutationObserver;
    globalThis.MutationObserver = class {
      constructor(cb) { observerCallback = cb; }
      observe() { observeCount++; }
      disconnect() { disconnectCount++; }
    };

    const fakeWysiwyg = {
      tagName: "DIV",
      addEventListener() {},
      contains() { return true; },
    };

    try {
      const ws = buildRealisticKernelWorkspace({
        domByBlock,
        avRowsById,
        extraBlocks: [
          [SUPER_CONTAINER, { id: SUPER_CONTAINER, root_id: PARENT, box: BOX_1, path: `/${ANCESTOR}/${PARENT}.sy`, type: "s", sort: 0 }],
        ],
      });

      const feature = new ChildDocSorterFeature(plugin, settings, {
        kernel: ws.kernel,
        ruleStore,
        debounceMs: 10,
        getOpenEditors: () => [{ protyle: { block: { rootID: PARENT }, wysiwyg: { element: fakeWysiwyg } } }],
      });

      const menus = new MenuRegistry(() => feature.enabled, err => { throw err; });
      const feedback = new UiFeedback(undefined, (msg, _t, type) => notices.push({ msg, type }));

      await feature.activate({
        plugin,
        settings,
        menus,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        feedback,
      });

      // Wait for read-only cold-start warm-up to finish
      await new Promise(r => setTimeout(r, 30));
      // Cold-start warm-up MUST NOT invoke `moveDocsByID`, `setSort`, or `renderAttributeView`!
      assert.equal(ws.calls.some(c => c.url === "/api/filetree/moveDocsByID"), false);
      assert.equal(ws.calls.some(c => c.url === "/api/filetree/setSort"), false);
      assert.equal(ws.calls.some(c => c.url === "/api/av/renderAttributeView"), false);

      // Simulate initial mount (`oldValue: null`), `custom-sy-av-view` (`copyViewMirror` / pre-tx switcher),
      // and embedded query preview (`NodeBlockQueryEmbed` ancestor) -> all MUST be ignored!
      const avTarget = {
        getAttribute(name) {
          if (name === "data-type") return "NodeAttributeView";
          if (name === "data-av-id") return AV_ID;
          if (name === "data-node-id") return AV_BLOCK;
          return "true";
        },
      };
      const embeddedAvTarget = {
        parentElement: {
          getAttribute: name => (name === "data-type" ? "NodeBlockQueryEmbed" : ""),
          parentElement: fakeWysiwyg,
        },
        getAttribute: name => avTarget.getAttribute(name),
      };
      ws.calls.length = 0;
      observerCallback([
        { type: "attributes", attributeName: "data-render", oldValue: null, target: avTarget },
        { type: "attributes", attributeName: "custom-sy-av-view", oldValue: "v1", target: avTarget },
        { type: "attributes", attributeName: "data-render", oldValue: "true", target: embeddedAvTarget },
      ]);
      await new Promise(r => setTimeout(r, 30));
      assert.equal(ws.calls.length, 0);

      // Now simulate `refreshAttributeView` after user changes Group (`setAttrViewGroup`): `oldValue: "true"`!
      observerCallback([{ type: "attributes", attributeName: "data-render", oldValue: "true", target: avTarget }]);
      await new Promise(r => setTimeout(r, 40));

      assert.equal(ws.calls.some(c => c.url === "/api/filetree/moveDocsByID"), true);
      assert.equal(ws.blocks.get(EXT_A).path, `/${ANCESTOR}/${PARENT}/${EXT_A}.sy`);

      // Regression (P1-2): running a manual block-level sort on an ordinary paragraph/list block inside `PARENT`
      // while `PARENT` has a document-level rule MUST NOT wipe `AV_ID` from `scopedAvToRoots`!
      const PLAIN_REF_BLK = "20261201030000-plnref1";
      ws.blocks.set(PLAIN_REF_BLK, {
        id: PLAIN_REF_BLK,
        root_id: PARENT,
        box: BOX_1,
        path: `/${ANCESTOR}/${PARENT}.sy`,
        type: "p",
        sort: 1,
      });
      ws.domByBlock[PLAIN_REF_BLK] = `<div data-node-id="${PLAIN_REF_BLK}" data-type="NodeParagraph"><span data-type="block-ref" data-id="${EXISTING_CHILD_1}">C1</span></div>`;
      await ruleStore.upsert({ blockID: PARENT, rootID: PARENT, targetKind: "document" });
      const blockMenuItems = [];
      const plainBlockEl = {
        getAttribute(name) {
          if (name === "data-node-id") return PLAIN_REF_BLK;
          if (name === "data-type") return "NodeParagraph";
          return null;
        },
        querySelectorAll() {
          return [{ parentElement: plainBlockEl, closest: () => null }];
        },
      };
      menus.render("blockicon", { addItem: i => blockMenuItems.push(i) }, {
        location: "blockicon",
        rootID: PARENT,
        targetElement: plainBlockEl,
        detail: { blockElements: [plainBlockEl] },
      });
      assert.equal(blockMenuItems.length, 1);
      blockMenuItems[0].submenu[0].click();
      await new Promise(r => setTimeout(r, 40));

      // Now reverse `AV_ID` row order and emit a pure AV transaction (`context.rootIDs: []`):
      // `PARENT` must still be triggered via `scopedAvToRoots`!
      ws.avRowsById = undefined;
      avRowsById[AV_ID] = [EXISTING_CHILD_1, EXT_A];
      ws.calls.length = 0;
      busListeners.get("ws-main")({
        detail: {
          cmd: "transactions",
          context: { rootIDs: [] },
          data: [{ doOperations: [{ action: "setAttrViewSorts", avID: AV_ID }] }],
        },
      });
      await new Promise(r => setTimeout(r, 60));
      assert.equal(ws.calls.some(c => c.url === "/api/av/renderAttributeView"), true);

      // Regression (P2-1B): an editor opened in locked/read-only mode (`protyle.disabled = true`)
      // still attaches `MutationObserver`, ignores mutations while locked, and triggers once unlocked!
      let lockedObserverCb = null;
      const prevMO2 = globalThis.MutationObserver;
      globalThis.MutationObserver = class {
        constructor(cb) { lockedObserverCb = cb; }
        observe() { observeCount++; }
        disconnect() { disconnectCount++; }
      };
      const lockedProtyle = {
        disabled: true,
        block: { rootID: PARENT },
        wysiwyg: { element: { tagName: "DIV", addEventListener() {}, contains() { return true; } } },
      };
      busListeners.get("loaded-protyle-static")({ detail: { protyle: lockedProtyle } });
      globalThis.MutationObserver = prevMO2;
      assert.equal(typeof lockedObserverCb, "function");
      ws.calls.length = 0;
      lockedObserverCb([{ type: "attributes", attributeName: "data-render", oldValue: "true", target: avTarget }]);
      await new Promise(r => setTimeout(r, 30));
      assert.equal(ws.calls.length, 0); // Ignored while `disabled: true`
      lockedProtyle.disabled = false; // User clicks breadcrumb lock icon (`enableProtyle`)
      lockedObserverCb([{ type: "attributes", attributeName: "data-render", oldValue: "true", target: avTarget }]);
      await new Promise(r => setTimeout(r, 50));
      assert.equal(ws.calls.some(c => c.url === "/api/av/renderAttributeView"), true);
      await ruleStore.remove(PARENT);

      // Test cross-document migration self-healing: user cuts & pastes `SUPER_CONTAINER` into `ANCESTOR`!
      ws.blocks.get(SUPER_CONTAINER).root_id = ANCESTOR;
      ws.blocks.get(SUPER_CONTAINER).path = `/${ANCESTOR}.sy`;
      ws.domByBlock[SUPER_CONTAINER] = `<div data-node-id="${SUPER_CONTAINER}"><span data-type="block-ref" data-id="${EXT_B_OTHER_BOX}">Move to Ancestor</span></div>`;
      ws.calls.length = 0;

      busListeners.get("ws-main")({
        detail: {
          cmd: "transactions",
          data: [{ doOperations: [{ action: "move", id: SUPER_CONTAINER }] }],
        },
      });
      await new Promise(r => setTimeout(r, 90));

      assert.equal(ruleStore.get(SUPER_CONTAINER)?.rootID, ANCESTOR);
      assert.equal(ws.blocks.get(EXT_B_OTHER_BOX).path, `/${ANCESTOR}/${EXT_B_OTHER_BOX}.sy`);
      assert.equal(ws.unhandledErrors.length, 0);

      // `destroy-protyle` disconnects the editor's observer to prevent detached `.protyle-wysiwyg` leaks
      assert.equal(observeCount, 2);
      busListeners.get("destroy-protyle")({ detail: { protyle: { wysiwyg: { element: fakeWysiwyg } } } });
      assert.equal(disconnectCount, 1);

      // Removing all rules disconnects remaining observers and skips attaching new observers on `loaded-protyle-static`
      await ruleStore.remove(SUPER_CONTAINER);
      assert.equal(disconnectCount, 2);
      const secondWysiwyg = { tagName: "DIV", addEventListener() {}, contains() { return true; } };
      busListeners.get("loaded-protyle-static")({ detail: { protyle: { wysiwyg: { element: secondWysiwyg } } } });
      assert.equal(observeCount, 2);

      await feature.deactivate();
      assert.equal(busListeners.has("ws-main"), false);
      assert.equal(busListeners.has("loaded-protyle-static"), false);
      assert.equal(busListeners.has("destroy-protyle"), false);
    } finally {
      globalThis.MutationObserver = prevMO;
    }
  } finally {
    setFrontendResolver(undefined);
  }
});

test("ChildDocOrganizerService enforces shared per-document mutex across manual and auto tasks", async () => {
  let releaseDom;
  const domGate = new Promise(resolve => { releaseDom = resolve; });
  let domFetches = 0;

  const ws = buildRealisticKernelWorkspace({
    domByBlock: {
      [PARENT]: `<div data-node-id="${PARENT}"><span data-type="block-ref" data-id="${EXISTING_CHILD_2}">C2</span><span data-type="block-ref" data-id="${EXISTING_CHILD_1}">C1</span></div>`,
    },
  });

  const basePost = ws.kernel.post;
  ws.kernel.post = async (url, payload) => {
    if (url === "/api/block/getBlockDOMs") {
      domFetches++;
      if (domFetches === 1) await domGate;
    }
    return basePost(url, payload);
  };

  const service = new ChildDocOrganizerService(ws.kernel, () => defaultChildDocSorterConfig());

  // Start manual run (held at `domGate`)
  const manualPromise = service.organizeDocument(PARENT, {
    move: false,
    scope: { type: "document" },
    mode: "manual",
  });

  await new Promise(r => setTimeout(r, 15));
  assert.equal(service.isDocumentBusy(PARENT), true);

  // Second concurrent manual call on `PARENT` throws `DocumentBusyError` immediately
  await assert.rejects(
    () => service.organizeDocument(PARENT, { move: false, scope: { type: "document" }, mode: "manual" }),
    err => err instanceof DocumentBusyError,
  );

  // Concurrent auto task waits for `manualPromise` and coalesces into ONE trailing execution
  let autoRuns = 0;
  const auto1 = service.runAutoExclusive(PARENT, async () => { autoRuns++; });
  const auto2 = service.runAutoExclusive(PARENT, async () => { autoRuns++; });
  assert.equal(autoRuns, 0); // Must NOT run while manual task holds the lock!

  releaseDom();
  // Queue a microtask-boundary auto callback right as `manualPromise` settles to verify zero dropped tasks
  let lateMicrotaskRuns = 0;
  const lateAuto = manualPromise.then(() =>
    service.runAutoExclusive(PARENT, async () => { lateMicrotaskRuns++; }),
  );
  await Promise.all([manualPromise, auto1, auto2, lateAuto]);
  assert.equal(autoRuns, 1);
  assert.equal(lateMicrotaskRuns, 1);
  assert.equal(service.isDocumentBusy(PARENT), false);
});

test("computeChildSortOrder normalizes non-custom-ordered file lists by sort weight and skips idempotent writes", () => {
  // Files returned in reverse alphabetical order (`alreadyInCustomSortOrder = false`),
  // while their persisted custom `sort` weights are 1 and 2:
  const filesInTimeOrder = [
    { id: EXISTING_CHILD_2, sort: 2 },
    { id: EXISTING_CHILD_1, sort: 1 },
  ];
  const alreadyOrderedInCustom = computeChildSortOrder(
    filesInTimeOrder,
    [EXISTING_CHILD_1, EXISTING_CHILD_2],
    "bottom",
    false,
  );
  assert.equal(alreadyOrderedInCustom.affectedCount, 2);
  assert.equal(alreadyOrderedInCustom.needsWrite, false);
});

test("AutoSortWatcher re-warms rule AV mappings on ws-main mount after unlocking an encrypted or closed notebook", async () => {
  const scope = new FeatureScope();
  let unlocked = false;
  const ENC_DOC = "20261201050000-encdoc1";
  const ENC_AV_BLK = "20261201050000-encavb1";
  const ENC_AV_ID = "20261201050000-encavi1";
  const ENC_CHILD_1 = "20261201050000-encchd1";
  const ENC_CHILD_2 = "20261201050000-encchd2";

  const files = new Map();
  const plugin = {
    name: "siyuan-plugin-omnikit",
    async saveData(f, c) { files.set(f, typeof c === "string" ? c : JSON.stringify(c)); },
  };
  const fetchFn = async (_u, init) => {
    const name = JSON.parse(init.body).path.split("/").pop();
    return files.has(name)
      ? { status: 200, ok: true, text: async () => files.get(name) }
      : { status: 202, ok: true, text: async () => JSON.stringify({ code: 404 }) };
  };
  const ruleStore = new AutoSortRuleStore(plugin, { fetchFn });
  await ruleStore.init();
  await ruleStore.upsert({ blockID: ENC_DOC, rootID: ENC_DOC, targetKind: "document" });

  let setSortPayloads = [];
  const kernel = {
    async post(url, payload = {}) {
      if (url === "/api/sqlite/flushTransaction") return { code: 0, data: null, msg: "" };
      if (url === "/api/query/sql") return { code: 0, data: [], msg: "" };
      if (url === "/api/block/checkBlocksExist") {
        if (!unlocked) return { code: 0, data: Object.fromEntries((payload.ids ?? []).map(id => [id, false])), msg: "" };
        return { code: 0, data: Object.fromEntries((payload.ids ?? []).map(id => [id, true])), msg: "" };
      }
      if (url === "/api/block/getBlockInfo") {
        if (!unlocked) return { code: -1, data: null, msg: "locked" };
        const id = payload.id;
        const path = id === ENC_DOC ? `/${ENC_DOC}.sy` : `/${ENC_DOC}/${id}.sy`;
        return { code: 0, data: { rootID: id, box: ENC_BOX, path, type: "d" }, msg: "" };
      }
      if (url === "/api/block/getBlockDOMs") {
        if (!unlocked || payload.notebook !== ENC_BOX) return { code: 0, data: {}, msg: "" };
        return {
          code: 0,
          data: {
            [ENC_DOC]: `<div data-node-id="${ENC_DOC}"><div data-node-id="${ENC_AV_BLK}" data-type="NodeAttributeView" data-av-id="${ENC_AV_ID}"></div></div>`,
          },
          msg: "",
        };
      }
      if (url === "/api/av/renderAttributeView") {
        return {
          code: 0,
          data: {
            viewType: "table",
            view: {
              rows: [ENC_CHILD_2, ENC_CHILD_1].map(id => ({
                cells: [{ value: { type: "block", isDetached: false, block: { id } } }],
              })),
            },
          },
          msg: "",
        };
      }
      if (url === "/api/notebook/lsNotebooks") {
        return {
          code: 0,
          data: { notebooks: [{ id: ENC_BOX, name: "加密库", closed: !unlocked, encrypted: true, unlocked }] },
          msg: "",
        };
      }
      if (url === "/api/filetree/listDocsByPath") {
        return {
          code: 0,
          data: {
            files: [
              { id: ENC_CHILD_1, sort: 1, path: `/${ENC_DOC}/${ENC_CHILD_1}.sy` },
              { id: ENC_CHILD_2, sort: 2, path: `/${ENC_DOC}/${ENC_CHILD_2}.sy` },
            ],
            effectiveSortMode: 6,
          },
          msg: "",
        };
      }
      if (url === "/api/filetree/setSort") {
        setSortPayloads.push(payload);
        return { code: 0, data: null, msg: "" };
      }
      throw new Error(`Unexpected endpoint: ${url}`);
    },
  };

  const organizer = new ChildDocOrganizerService(kernel, () => defaultChildDocSorterConfig());
  const watcher = new AutoSortWatcher(scope, ruleStore, organizer, { kernel, debounceMs: 10 });

  // Cold start while encrypted/closed notebook is unmounted -> cannot map `ENC_AV_ID` yet
  await watcher.warmUpRuleAvMappings();
  assert.equal(ruleStore.get(ENC_DOC)?.notebookID, undefined);

  // Real SiYuan sequence: `mount` arrives BEFORE `indexBox` finishes (`unlocked` still false at t=0ms),
  // then `databaseIndexCommit` arrives once `indexBox` commits!
  watcher.handleWsMain({ detail: { cmd: "mount", data: { box: { id: ENC_BOX } } } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(ruleStore.get(ENC_DOC)?.notebookID, undefined);

  unlocked = true;
  watcher.handleWsMain({ detail: { cmd: "databaseIndexCommit", data: {} } });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(ruleStore.get(ENC_DOC)?.notebookID, ENC_BOX);

  // Subsequent `databaseIndexCommit` after rules are warmed must be a zero-RPC O(1) no-op
  let postCalls = 0;
  const origPost = kernel.post;
  kernel.post = async (u, p) => { postCalls++; return origPost(u, p); };
  watcher.handleWsMain({ detail: { cmd: "databaseIndexCommit", data: {} } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(postCalls, 0);

  // Now editing the database inside `ENC_DOC` triggers auto-sort via `scopedAvToRoots`!
  watcher.handleWsMain({
    detail: {
      cmd: "transactions",
      context: { rootIDs: [] },
      data: [{ doOperations: [{ action: "setAttrViewSorts", avID: ENC_AV_ID }] }],
    },
  });
  await new Promise(r => setTimeout(r, 50));
  assert.equal(setSortPayloads.length, 1);
  assert.deepEqual(setSortPayloads[0].docSorts, [
    { id: ENC_CHILD_2, sort: 1 },
    { id: ENC_CHILD_1, sort: 2 },
  ]);

  // Also verify `savedoc` carrying `sources[].doOperations[]` with `avID` (e.g. shared AV edited from another tab
  // or `/api/av/addAttributeViewBlocks` when `ENC_DOC` tab is closed) resolves `ENC_DOC` via `scopedAvToRoots`!
  const matchedFromSaveDoc = matchWsMainAffectedRoots(
    {
      cmd: "savedoc",
      data: {
        rootID: ENC_CHILD_2,
        sources: [{ doOperations: [{ action: "insertAttrViewBlock", avID: ENC_AV_ID }] }],
      },
    },
    {
      byBlockID: new Map([[ENC_DOC, ruleStore.get(ENC_DOC)]]),
      byRootID: new Map([[ENC_DOC, [ruleStore.get(ENC_DOC)]]]),
      proseSensitiveRoots: new Set([ENC_DOC]),
      byAvID: new Map(),
      scopedAvToRoots: new Map([[ENC_AV_ID, new Set([ENC_DOC])]]),
    },
  );
  assert.deepEqual(matchedFromSaveDoc, [ENC_DOC]);

  scope.dispose();
});
