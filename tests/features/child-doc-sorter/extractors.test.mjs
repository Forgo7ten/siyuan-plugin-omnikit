import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractBoundBlockIDsFromRenderResult,
  fetchAttributeViewBoundBlockIDs,
  MAX_SAFE_AV_PAGE_SIZE,
} from "../../../src/features/child-doc-sorter/services/AttributeViewExtractor.ts";
import {
  extractOrderedReferencesFromBlock,
  extractOrderedReferencesFromBlocks,
  scanBlockDomStream,
} from "../../../src/features/child-doc-sorter/services/BlockReferenceExtractor.ts";

const ID_A = "20261201020000-docaaaa";
const ID_B = "20261201020000-docbbbb";
const ID_C = "20261201020000-doccccc";
const ID_D = "20261201020000-docdddd";
const ID_E = "20261201020000-doceeee";
const ID_HIDDEN_GRP = "20261201020000-hidgrp1";
const ID_DETACHED = "20261201020000-detach1";
const ID_REL = "20261201020000-rel0001";
const AV_1 = "20261201020000-av00001";
const AV_UNBOUND = "20261201020000-avunbnd";
const AV_BLK_1 = "20261201020000-avblk01";
const AV_BLK_UNBOUND = "20261201020000-avblkun";

test("extractBoundBlockIDsFromRenderResult handles all 5 layouts, skips groupHidden !== 0 while keeping folded groups, and filters detached rows", () => {
  // 1. Table / List / Calendar view
  const tableData = {
    viewType: "table",
    view: {
      rows: [
        {
          id: "row-1",
          cells: [
            { valueType: "lineNumber", value: { type: "lineNumber" } },
            { valueType: "block", value: { type: "block", isDetached: false, block: { id: ID_B, content: "Doc B" } } },
            { valueType: "relation", value: { type: "relation", relation: { blockIDs: [ID_REL] } } },
          ],
        },
        {
          id: "row-detached",
          cells: [
            { valueType: "block", value: { type: "block", isDetached: true, block: { id: ID_DETACHED, content: "Detached" } } },
          ],
        },
        {
          id: "row-2",
          cells: [
            { valueType: "block", value: { type: "block", block: { id: ID_A, content: "Doc A" } } },
          ],
        },
      ],
    },
  };
  assert.deepEqual(extractBoundBlockIDsFromRenderResult(tableData), [ID_B, ID_A]);

  // 2. Gallery / Kanban view (`cards[].values[]`)
  const galleryData = {
    viewType: "gallery",
    view: {
      cards: [
        {
          id: "card-1",
          values: [
            { valueType: "text", value: { type: "text", text: { content: "Note" } } },
            { valueType: "block", value: { type: "block", isDetached: false, block: { id: ID_C } } },
          ],
        },
        {
          id: "card-detached",
          values: [
            { valueType: "block", value: { type: "block", isDetached: true, block: { id: ID_DETACHED } } },
          ],
        },
        {
          id: "card-2",
          values: [
            { valueType: "block", value: { type: "block", block: { id: ID_D } } },
          ],
        },
      ],
    },
  };
  assert.deepEqual(extractBoundBlockIDsFromRenderResult(galleryData), [ID_C, ID_D]);

  // 3. Grouped Kanban / Table (`groups[]`): skips `groupHidden: 1` (empty hidden) and `groupHidden: 2` (manually hidden),
  //    while keeping `groupFolded: true` (`groupHidden: 0`).
  const groupedData = {
    viewType: "kanban",
    view: {
      groups: [
        {
          id: "grp-todo",
          groupHidden: 0,
          groupFolded: true,
          cards: [
            { values: [{ value: { type: "block", block: { id: ID_D } } }] },
            { values: [{ value: { type: "block", block: { id: ID_A } } }] },
          ],
        },
        {
          id: "grp-archived-hidden",
          groupHidden: 2,
          cards: [
            { values: [{ value: { type: "block", block: { id: ID_HIDDEN_GRP } } }] },
          ],
        },
        {
          id: "grp-done",
          groupHidden: 0,
          cards: [
            { values: [{ value: { type: "block", block: { id: ID_A } } }] },
            { values: [{ value: { type: "block", block: { id: ID_E } } }] },
          ],
        },
      ],
    },
  };
  assert.deepEqual(extractBoundBlockIDsFromRenderResult(groupedData), [ID_D, ID_A, ID_E]);
  assert.equal(extractBoundBlockIDsFromRenderResult(groupedData).includes(ID_HIDDEN_GRP), false);

  // 4. Error / viewNotFound resilience
  assert.deepEqual(extractBoundBlockIDsFromRenderResult({ error: "viewNotFound" }), []);
  assert.deepEqual(extractBoundBlockIDsFromRenderResult(null), []);
});

test("scanBlockDomStream and batched getBlockDOMs pass notebook for encrypted boxes, isolate unbound AVs, and survive code/math quirks", async () => {
  const CODE_REF = "20261201020000-coderef";
  const LINK_ID = "20261201020000-lnk0001";
  const DOC_ROOT = "20261201020000-rootdoc";
  const PARA_1 = "20261201020000-para001";
  const PARA_2 = "20261201020000-para002";
  const SUPER_BOUND = "20261201020000-super01";

  const dom = `
    <div data-node-id="${DOC_ROOT}" data-type="NodeDocument">
      <div data-node-id="${PARA_1}" data-type="NodeParagraph" class="p">
        <div contenteditable="true" custom-cond="a > b">
          <span data-type="inline-math" data-content="x > 0 && y < 1"></span>
          Intro <span data-type="block-ref" data-id="${ID_A}">Doc A</span>
          and link <span data-type="a" data-href="siyuan://blocks/${LINK_ID}">Ignored Link</span>
        </div>
      </div>
      <div data-node-id="20261201020000-codeblk" data-type="NodeCodeBlock" class="code-block">
        <div class="hljs"><code>const broken = "&lt;div";</code><span data-type="block-ref" data-id="${CODE_REF}">Fake Ref In Code</span></div>
      </div>
      <div data-node-id="${SUPER_BOUND}" data-type="NodeSuperBlock">
        <div data-node-id="${AV_BLK_1}" data-type="NodeAttributeView" data-av-id="${AV_1}" class="av"></div>
      </div>
      <div data-node-id="${AV_BLK_UNBOUND}" data-type="NodeAttributeView" data-av-id="${AV_UNBOUND}" class="av"></div>
      <div data-node-id="${PARA_2}" data-type="NodeParagraph" class="p">
        <div contenteditable="true">
          Outro <span data-type="block-ref" data-id="${ID_B}">Dup B</span>
          then <span data-type="block-ref" data-id="${ID_E}">Doc E</span>
        </div>
      </div>
    </div>
  `;

  // Full document scan discovers both AVs
  const fullPlan = scanBlockDomStream(dom);
  assert.deepEqual(fullPlan.discoveredAvIDs, [AV_1, AV_UNBOUND]);

  // Restricted scan ONLY reports `AV_1` inside `SUPER_BOUND` and NEVER leaks `AV_UNBOUND`!
  const restrictedPlan = scanBlockDomStream(dom, {
    restrictToBlockIDs: new Set([SUPER_BOUND]),
  });
  assert.deepEqual(restrictedPlan.discoveredAvIDs, [AV_1]);

  // Extension point `includeBlockLinks: true` works when explicitly enabled
  const withLinksPlan = scanBlockDomStream(dom, { includeBlockLinks: true });
  assert.equal(withLinksPlan.items.some(i => i.kind === "ref" && i.targetID === LINK_ID), true);

  const calls = [];
  const fakeKernel = {
    async post(endpoint, payload) {
      calls.push({ endpoint, payload });
      if (endpoint === "/api/block/getBlockDOMs") {
        assert.equal(payload.notebook, "enc-box-1");
        const out = {};
        for (const id of payload.ids) {
          out[id] = id === DOC_ROOT ? dom : `<div data-node-id="${id}"><span data-type="block-ref" data-id="${ID_D}">D</span></div>`;
        }
        return { code: 0, data: out, msg: "" };
      }
      if (endpoint === "/api/av/renderAttributeView") {
        assert.equal(payload.pageSize, MAX_SAFE_AV_PAGE_SIZE);
        assert.equal(payload.createIfNotExist, false);
        if (payload.id === AV_1) {
          return {
            code: 0,
            msg: "",
            data: {
              viewType: "table",
              view: {
                rows: [
                  { cells: [{ value: { type: "block", block: { id: ID_B } } }] },
                  { cells: [{ value: { type: "block", block: { id: ID_C } } }] },
                ],
              },
            },
          };
        }
        return { code: 0, msg: "", data: { viewType: "table", view: { rows: [] } } };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    },
  };

  const resolved = await extractOrderedReferencesFromBlock(fakeKernel, DOC_ROOT, {
    notebook: "enc-box-1",
  });
  assert.deepEqual(resolved.orderedIDs, [ID_A, ID_B, ID_C, ID_E]);
  assert.equal(resolved.orderedIDs.includes(CODE_REF), false);

  // Batched multi-block extraction fetches multiple blocks in ONE `/api/block/getBlockDOMs` call
  calls.length = 0;
  const multi = await extractOrderedReferencesFromBlocks(
    fakeKernel,
    ["20261201020000-blk0001", "20261201020000-blk0002"],
    { notebook: "enc-box-1" },
  );
  assert.deepEqual(multi.orderedIDs, [ID_D]);
  assert.equal(calls.filter(c => c.endpoint === "/api/block/getBlockDOMs").length, 1);

  const failingKernel = {
    async post() {
      throw new Error("AV backend failure");
    },
  };
  assert.deepEqual(await fetchAttributeViewBoundBlockIDs(failingKernel, AV_1, AV_BLK_1), []);
});
