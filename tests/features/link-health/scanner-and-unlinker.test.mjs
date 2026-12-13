import test from "node:test";
import assert from "node:assert/strict";
import {
  parseHtmlRoot,
  parseLeafBlockFromHtml,
  removeConvertedItems,
} from "../../../src/features/link-health/policy/dom.ts";
import {
  LinkHealthScanner,
  MissingTargetDocumentError,
} from "../../../src/features/link-health/services/LinkHealthScanner.ts";
import { resolveDocumentMetadata } from "../../../src/features/link-health/services/scannerKernelIO.ts";
import { PlainTextUnlinker } from "../../../src/features/link-health/services/PlainTextUnlinker.ts";

const BOX_OPEN = "20260410000000-boxopen";
const BOX_ENC = "20260410000000-boxenc1";
const BOX_CLOSED = "20260410000000-boxclos";
const DOC_A = "20260410000001-docaaaa";
const BLOCK_1 = "20260410000002-block01";
const BLOCK_EMBED = "20260410000003-embed01";
const BLOCK_AV = "20260410000004-avblk01";
const LIVE_TARGET = "20260410000005-livetgt";
const DEAD_REF = "20260410000006-deadref";
const DEAD_LINK = "20260410000007-deadlnk";
const DEAD_EMBED = "20260410000008-deademb";
const DEAD_AV = "20260410000009-deadav1";

test("LinkHealthScanner workspace scan filters live blocks via checkBlocksExist, excludes code spans, and reports closed/encrypted notices", async () => {
  const calls = [];
  let flushedEditors = 0;

  const kernel = {
    async post(url, payload) {
      calls.push({ url, payload });
      if (url === "/api/notebook/lsNotebooks") {
        return {
          code: 0,
          data: {
            notebooks: [
              { id: BOX_OPEN, name: "Open Notes", closed: false, encrypted: false },
              { id: BOX_CLOSED, name: "Archived", closed: true, encrypted: false },
              { id: BOX_ENC, name: "Vault", closed: false, encrypted: true, unlocked: true },
            ],
          },
        };
      }
      if (url === "/api/sqlite/flushTransaction") {
        return { code: 0, data: null };
      }
      if (url === "/api/query/sql") {
        const stmt = payload.stmt;
        if (stmt.includes("FROM refs r")) {
          return {
            code: 0,
            data: [
              // Live target (e.g. inside unlocked encrypted notebook) -> must be filtered out by checkBlocksExist!
              { id: "r1", block_id: "20260410000099-onlyliv", root_id: DOC_A, box: BOX_OPEN, def_block_id: LIVE_TARGET, content: "Live", type: "textmark" },
              { id: "r2", block_id: BLOCK_1, root_id: DOC_A, box: BOX_OPEN, def_block_id: DEAD_REF, content: "Dead Ref", type: "textmark" },
              { id: "r3", block_id: BLOCK_EMBED, root_id: DOC_A, box: BOX_OPEN, def_block_id: DEAD_EMBED, content: "", type: "query_embed" },
              { id: "r4", block_id: BLOCK_AV, root_id: DOC_A, box: BOX_OPEN, def_block_id: DEAD_AV, content: "AV Cell", type: "av" },
            ],
          };
        }
        if (stmt.includes("FROM spans s")) {
          return {
            code: 0,
            data: [
              // Valid live siyuan:// link -> checkBlocksExist says true, so its block DOM doesn't even need fetching
              { id: "s1", block_id: "20260410000098-livspan", root_id: DOC_A, box: BOX_OPEN, markdown: `[Live](siyuan://blocks/${LIVE_TARGET})`, type: "textmark a" },
              { id: "s2", block_id: BLOCK_1, root_id: DOC_A, box: BOX_OPEN, markdown: `[Dead Link](siyuan://blocks/${DEAD_LINK})`, type: "textmark a" },
            ],
          };
        }
        if (stmt.includes("FROM blocks WHERE type = 'd'")) {
          return {
            code: 0,
            data: [{ id: DOC_A, box: BOX_OPEN, content: "Architecture", hpath: "/Engineering/Architecture" }],
          };
        }
      }
      if (url === "/api/block/checkBlocksExist") {
        const result = {};
        for (const id of payload.ids) {
          result[id] = id === LIVE_TARGET || id === BLOCK_EMBED || id === BLOCK_AV;
        }
        return { code: 0, data: result };
      }
      if (url === "/api/block/getBlockDOMs") {
        // Verify we did NOT request DOMs for blocks whose targets were confirmed alive by checkBlocksExist!
        assert.deepEqual(payload.ids, [BLOCK_1]);
        return {
          code: 0,
          data: {
            [BLOCK_1]:
              `<div data-node-id="${BLOCK_1}" data-type="NodeParagraph"><div contenteditable="true">` +
              `<span data-type="block-ref" data-id="${LIVE_TARGET}">Live In Same Block</span> ` +
              `<span data-type="block-ref" data-id="${DEAD_REF}">Dead Ref Anchor</span> ` +
              `<span data-type="code">[Code](siyuan://blocks/${DEAD_LINK})</span> ` +
              `<span data-type="a" data-href="siyuan://blocks/${DEAD_LINK}?focus=1">Dead Link Anchor</span> ` +
              `<span data-type="a" data-href="siyuan://blocks/bad-id">Malformed Anchor</span>` +
              `</div></div>`,
          },
        };
      }
      throw new Error(`Unexpected kernel call: ${url}`);
    },
  };

  const scanner = new LinkHealthScanner({
    kernel,
    listOpenEditors: () => [{ flushPendingTransactions: async () => { flushedEditors += 1; } }],
  });

  const result = await scanner.scan({ scope: "workspace" });
  assert.equal(flushedEditors, 1);
  assert.deepEqual(result.notice, { closedCount: 1, encryptedCount: 1 });
  assert.equal(result.items.length, 5);
  assert.deepEqual(
    result.items.map(i => ({ kind: i.kind, anchor: i.displayAnchor, convertible: i.convertible })),
    [
      { kind: "broken-ref", anchor: "Dead Ref Anchor", convertible: true },
      { kind: "broken-link", anchor: "Dead Link Anchor", convertible: true },
      { kind: "malformed-link", anchor: "Malformed Anchor", convertible: true },
      { kind: "broken-embed", anchor: DEAD_EMBED, convertible: false },
      { kind: "broken-av-ref", anchor: "AV Cell", convertible: false },
    ],
  );
  assert.ok(calls.some(c => c.url === "/api/sqlite/flushTransaction"));
});

test("LinkHealthScanner document scope works inside unlocked encrypted notebooks without SQLite queries", async () => {
  const sqlCalls = [];
  const kernel = {
    async post(url, payload) {
      if (url === "/api/query/sql" || url === "/api/sqlite/flushTransaction") {
        sqlCalls.push(url);
      }
      if (url === "/api/notebook/lsNotebooks") {
        return {
          code: 0,
          data: {
            notebooks: [{ id: BOX_ENC, name: "Vault", closed: false, encrypted: true, unlocked: true }],
          },
        };
      }
      if (url === "/api/block/getBlockInfo") {
        if (payload.notebook !== BOX_ENC) throw new Error("not in normal index");
        return { code: 0, data: { rootTitle: "Secret Doc", box: BOX_ENC } };
      }
      if (url === "/api/block/getBlockDOM") {
        assert.equal(payload.id, DOC_A);
        assert.equal(payload.notebook, BOX_ENC);
        return {
          code: 0,
          data: {
            id: DOC_A,
            dom:
              `<div data-node-id="${BLOCK_1}" data-type="NodeParagraph"><div contenteditable="true">` +
              `<span data-type="block-ref" data-id="${DEAD_REF}">Encrypted Broken Ref</span>` +
              `</div></div>`,
          },
        };
      }
      if (url === "/api/block/checkBlocksExist") {
        return { code: 0, data: { [DEAD_REF]: false } };
      }
      throw new Error(`Unexpected call: ${url}`);
    },
  };

  const scanner = new LinkHealthScanner({ kernel });
  await assert.rejects(() => scanner.scan({ scope: "document" }), MissingTargetDocumentError);

  const res = await scanner.scan({ scope: "document", rootID: DOC_A });
  assert.equal(sqlCalls.length, 0);
  assert.equal(res.targetDocTitle, "Secret Doc");
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].kind, "broken-ref");
  assert.equal(res.items[0].boxID, BOX_ENC);
});

test("PlainTextUnlinker commits active editor spans via single native Protyle transaction and skips read-only open editors", async () => {
  const liveBlock = parseLeafBlockFromHtml(
    `<div data-node-id="${BLOCK_1}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="block-ref" data-id="${DEAD_REF}" data-subtype="s">First Anchor</span> and ` +
      `<span data-type="a strong" data-href="siyuan://blocks/${DEAD_LINK}" data-title="Hover">Second Bold</span>` +
      `</div></div>`,
    BLOCK_1,
  );
  const transactions = [];
  const wysiwyg = {
    isConnected: true,
    addEventListener() {},
    contains: () => true,
    getAttribute: () => null,
    querySelectorAll: sel => (sel === "[data-node-id]" ? [liveBlock] : []),
  };
  const activeEditor = {
    protyle: {
      block: { rootID: DOC_A },
      notebookId: BOX_OPEN,
      wysiwyg: { element: wysiwyg },
    },
    updateTransactionElement(el, oldHTML) {
      transactions.push({ oldHTML, newHTML: el.outerHTML });
    },
  };

  let kernelCalls = 0;
  const unlinker = new PlainTextUnlinker({
    kernel: { async post() { kernelCalls += 1; return { code: 0, data: null }; } },
    listOpenEditors: () => [activeEditor],
  });

  const items = [
    {
      key: "k1",
      kind: "broken-ref",
      convertible: true,
      boxID: BOX_OPEN,
      rootID: DOC_A,
      docTitle: "Doc",
      docHPath: "/Doc",
      blockID: BLOCK_1,
      occurrenceIndex: 0,
      targetID: DEAD_REF,
      anchorText: "First Anchor",
      displayAnchor: "First Anchor",
    },
    {
      key: "k2",
      kind: "broken-link",
      convertible: true,
      boxID: BOX_OPEN,
      rootID: DOC_A,
      docTitle: "Doc",
      docHPath: "/Doc",
      blockID: BLOCK_1,
      occurrenceIndex: 0,
      targetID: DEAD_LINK,
      rawHref: `siyuan://blocks/${DEAD_LINK}`,
      anchorText: "Second Bold",
      displayAnchor: "Second Bold",
    },
  ];

  const summary = await unlinker.convertToPlainText(items);
  assert.equal(summary.converted, 2);
  assert.equal(kernelCalls, 0);
  assert.equal(transactions.length, 1);
  assert.match(transactions[0].oldHTML, /data-type="block-ref"/);
  assert.equal(
    transactions[0].newHTML,
    `<div data-node-id="${BLOCK_1}" data-type="NodeParagraph"><div contenteditable="true">` +
      `First Anchor and <span data-type="strong">Second Bold</span>` +
      `</div></div>`,
  );

  // Now simulate read-only open editor -> must return readonly without transaction or background bypass
  const roEditor = {
    protyle: {
      disabled: true,
      block: { rootID: DOC_A },
      wysiwyg: { element: wysiwyg },
    },
    updateTransactionElement() {
      throw new Error("should not write to readonly editor");
    },
  };
  const roUnlinker = new PlainTextUnlinker({
    kernel: { async post() { throw new Error("should not fallback to kernel on open readonly editor"); } },
    listOpenEditors: () => [roEditor],
  });
  const roSummary = await roUnlinker.convertToPlainText([items[0]]);
  assert.equal(roSummary.readonly, 1);
  assert.equal(roSummary.converted, 0);
});

test("PlainTextUnlinker background path batches per-block updateBlock, strips parent-heading, honors readonly/conflict, and never retries unknown outcome", async () => {
  const updateCalls = [];
  let docReadonly = false;
  let throwUnknown = false;
  let liveAnchor = "Saved Anchor";

  const kernel = {
    async post(url, payload) {
      if (url === "/api/block/getBlockInfo") {
        return { code: 0, data: { rootID: DOC_A, box: BOX_OPEN } };
      }
      if (url === "/api/attr/batchGetBlockAttrs") {
        return {
          code: 0,
          data: {
            [DOC_A]: docReadonly ? { "custom-sy-readonly": "true" } : {},
            [BLOCK_1]: {},
          },
        };
      }
      if (url === "/api/block/getBlockDOM") {
        return {
          code: 0,
          data: {
            id: BLOCK_1,
            dom:
              `<div data-node-id="${BLOCK_1}" data-type="NodeParagraph" parent-heading="20260410000000-head111"><div contenteditable="true">` +
              `<span data-type="block-ref" data-id="${DEAD_REF}">${liveAnchor}</span> and ` +
              `<span data-type="a" data-href="siyuan://blocks/bad">Bad Link</span>` +
              `</div></div>`,
          },
        };
      }
      if (url === "/api/block/updateBlock") {
        updateCalls.push(payload);
        if (throwUnknown) {
          throw Object.assign(new Error("timeout after send"), { outcome: "unknown" });
        }
        return { code: 0, data: [] };
      }
      throw new Error(`Unexpected call: ${url}`);
    },
  };

  const unlinker = new PlainTextUnlinker({ kernel, listOpenEditors: () => [] });
  const twoItemsInOneBlock = [
    {
      key: "bg1",
      kind: "broken-ref",
      convertible: true,
      boxID: BOX_OPEN,
      rootID: DOC_A,
      docTitle: "Doc",
      docHPath: "/Doc",
      blockID: BLOCK_1,
      occurrenceIndex: 0,
      targetID: DEAD_REF,
      anchorText: "Saved Anchor",
      displayAnchor: "Saved Anchor",
    },
    {
      key: "bg2",
      kind: "malformed-link",
      convertible: true,
      boxID: BOX_OPEN,
      rootID: DOC_A,
      docTitle: "Doc",
      docHPath: "/Doc",
      blockID: BLOCK_1,
      occurrenceIndex: 0,
      targetID: "",
      rawHref: "siyuan://blocks/bad",
      anchorText: "Bad Link",
      displayAnchor: "Bad Link",
    },
  ];

  // 1. Atomic single updateBlock for 2 items in same block + parent-heading stripped
  const okSummary = await unlinker.convertToPlainText(twoItemsInOneBlock);
  assert.equal(okSummary.converted, 2);
  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0].id, BLOCK_1);
  assert.doesNotMatch(updateCalls[0].data, /parent-heading/);
  assert.match(updateCalls[0].data, /Saved Anchor and Bad Link/);

  // 2. Locked document -> readonly skip, zero updateBlock calls
  docReadonly = true;
  const roSummary = await unlinker.convertToPlainText([twoItemsInOneBlock[0]]);
  assert.equal(roSummary.readonly, 1);
  assert.equal(updateCalls.length, 1);

  // 3. Concurrent edit conflict -> conflict skip, zero updateBlock calls
  docReadonly = false;
  liveAnchor = "Edited By User";
  const conflictSummary = await unlinker.convertToPlainText([twoItemsInOneBlock[0]]);
  assert.equal(conflictSummary.conflict, 1);
  assert.equal(updateCalls.length, 1);

  // 4. Unknown transport outcome -> reported as unknown, zero retries (only 1 updateBlock call)
  liveAnchor = "Saved Anchor";
  throwUnknown = true;
  const unknownSummary = await unlinker.convertToPlainText([twoItemsInOneBlock[0]]);
  assert.equal(unknownSummary.unknown, 1);
  assert.equal(updateCalls.length, 2);
});

test("PlainTextUnlinker handles virtualized tables, rich table cells, Callout titles, semantic inline markers, and sequential single-item unlinking", async () => {
  const TABLE_ID = "20260410000010-table01";
  const CALLOUT_ID = "20260410000011-callo01";
  const CHILD_ID = "20260410000012-child01";
  const SEQ_ID = "20260410000013-seqbl01";

  // 1. Mounted table with [data-sy-table-virtual-rows] skips active editor DOM and uses kernel getBlockDOM + updateBlock;
  //    rich table cell spans are excluded from convertible span matching.
  const virtualMountedTable = parseLeafBlockFromHtml(
    `<div data-node-id="${TABLE_ID}" data-type="NodeTable"><div contenteditable="true"><table><tbody>` +
      `<tr data-sy-table-virtual-rows="<tr><td>offscreen</td></tr>"><td>placeholder</td></tr>` +
      `</tbody></table></div></div>`,
    TABLE_ID,
  );
  let activeTxCount = 0;
  const updatePayloads = [];
  const fullTableDom =
    `<div data-node-id="${TABLE_ID}" data-type="NodeTable"><div contenteditable="true"><table><tbody>` +
    `<tr><td data-sy-table-cell-rich="eyJzcGVjIjoxfQ"><div class="table__cell-rich"><span data-type="block-ref" data-id="${DEAD_REF}">Same Anchor</span></div></td>` +
    `<td><span data-type="block-ref" data-id="${DEAD_REF}">Same Anchor</span></td></tr>` +
    `</tbody></table></div></div>`;

  // 2. Mounted Callout with title span + child paragraph span + semantic marker span
  const liveCallout = parseLeafBlockFromHtml(
    `<div data-node-id="${CALLOUT_ID}" data-type="NodeCallout">` +
      `<div class="callout-info"><span class="callout-title" contenteditable="true">` +
      `<span data-type="block-ref tag" data-id="${DEAD_REF}">\u2060Callout Tag Ref</span>` +
      `</span></div>` +
      `<div class="callout-content"><div data-node-id="${CHILD_ID}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="block-ref tag" data-id="${DEAD_REF}">\u2060Callout Tag Ref</span>` +
      `</div></div></div></div>`,
    CALLOUT_ID,
  );

  // 3. Mounted paragraph with 3 identical broken refs for sequential single-item unlinking
  const liveSeqBlock = parseLeafBlockFromHtml(
    `<div data-node-id="${SEQ_ID}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="block-ref" data-id="${DEAD_REF}">First</span> - ` +
      `<span data-type="block-ref" data-id="${DEAD_REF}">Second</span> - ` +
      `<span data-type="block-ref" data-id="${DEAD_REF}">Third</span>` +
      `</div></div>`,
    SEQ_ID,
  );

  const wysiwyg = {
    isConnected: true,
    addEventListener() {},
    contains: () => true,
    getAttribute: () => null,
    querySelectorAll: sel =>
      sel === "[data-node-id]" ? [virtualMountedTable, liveCallout, liveSeqBlock] : [],
  };
  const editor = {
    protyle: { block: { rootID: DOC_A }, notebookId: BOX_OPEN, wysiwyg: { element: wysiwyg } },
    updateTransactionElement() {
      activeTxCount += 1;
    },
  };
  const kernel = {
    async post(url, payload) {
      if (url === "/api/block/getBlockInfo") return { code: 0, data: { rootID: DOC_A, box: BOX_OPEN } };
      if (url === "/api/attr/batchGetBlockAttrs") return { code: 0, data: {} };
      if (url === "/api/block/getBlockDOM") return { code: 0, data: { id: TABLE_ID, dom: fullTableDom } };
      if (url === "/api/block/updateBlock") {
        updatePayloads.push(payload);
        return { code: 0, data: [] };
      }
      throw new Error(`Unexpected kernel call: ${url}`);
    },
  };

  const unlinker = new PlainTextUnlinker({ kernel, listOpenEditors: () => [editor] });

  // Virtualized table falls through to background updateBlock and only unwraps normal cell (not rich cell)
  const tableSummary = await unlinker.convertToPlainText([
    {
      key: "tbl-normal",
      kind: "broken-ref",
      convertible: true,
      boxID: BOX_OPEN,
      rootID: DOC_A,
      docTitle: "Doc",
      docHPath: "/Doc",
      blockID: TABLE_ID,
      occurrenceIndex: 0,
      targetID: DEAD_REF,
      anchorText: "Same Anchor",
      displayAnchor: "Same Anchor",
    },
  ]);
  assert.equal(tableSummary.converted, 1);
  assert.equal(activeTxCount, 0);
  assert.equal(updatePayloads.length, 1);
  assert.match(updatePayloads[0].data, /<div class="table__cell-rich"><span data-type="block-ref" data-id="20260410000006-deadref">Same Anchor<\/span><\/div>/);
  assert.match(updatePayloads[0].data, /<td>Same Anchor<\/td>/);

  // Callout title with live \u2060 semantic marker unlinks via active editor without touching child block
  const calloutSummary = await unlinker.convertToPlainText([
    {
      key: "callout-title",
      kind: "broken-ref",
      convertible: true,
      boxID: BOX_OPEN,
      rootID: DOC_A,
      docTitle: "Doc",
      docHPath: "/Doc",
      blockID: CALLOUT_ID,
      occurrenceIndex: 0,
      targetID: DEAD_REF,
      anchorText: "Callout Tag Ref",
      displayAnchor: "Callout Tag Ref",
    },
  ]);
  assert.equal(calloutSummary.converted, 1);
  assert.equal(activeTxCount, 1);
  assert.match(liveCallout.outerHTML, /<span class="callout-title" contenteditable="true"><span data-type="tag">\u2060Callout Tag Ref<\/span><\/span>/);
  assert.match(liveCallout.outerHTML, /<div data-node-id="20260410000012-child01"[^>]*><div contenteditable="true"><span data-type="block-ref tag" data-id="20260410000006-deadref">\u2060Callout Tag Ref<\/span><\/div><\/div>/);

  // Sequential single-item unlinking in same block with ordinal shift
  let seqItems = ["First", "Second", "Third"].map((anchor, idx) => ({
    key: `seq-${idx}`,
    kind: "broken-ref",
    convertible: true,
    boxID: BOX_OPEN,
    rootID: DOC_A,
    docTitle: "Doc",
    docHPath: "/Doc",
    blockID: SEQ_ID,
    occurrenceIndex: idx,
    targetID: DEAD_REF,
    anchorText: anchor,
    displayAnchor: anchor,
  }));
  while (seqItems.length > 0) {
    const res = await unlinker.convertToPlainText([seqItems[0]]);
    assert.equal(res.converted, 1);
    seqItems = removeConvertedItems(seqItems, res.convertedKeys);
  }
  assert.equal(
    liveSeqBlock.outerHTML,
    `<div data-node-id="${SEQ_ID}" data-type="NodeParagraph"><div contenteditable="true">First - Second - Third</div></div>`,
  );
});

test("PlainTextUnlinker waits for protyle.element.inert and coalesces multi-block + nested Callout unlinks into one updateBatchTransaction", async () => {
  const CALLOUT_ID = "20260410000020-callo02";
  const CHILD_ID = "20260410000021-child02";
  const SIBLING_ID = "20260410000022-sibli02";
  const CONFLICT_ID = "20260410000023-confl02";

  const root = parseHtmlRoot(
    `<div data-node-id="${CALLOUT_ID}" data-type="NodeCallout">` +
      `<div class="callout-info"><span class="callout-title" contenteditable="true">` +
      `<span data-type="block-ref" data-id="${DEAD_REF}">Callout Title</span></span></div>` +
      `<div class="callout-content"><div data-node-id="${CHILD_ID}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="block-ref" data-id="${DEAD_REF}">Nested Child</span></div></div></div>` +
      `</div>` +
      `<div data-node-id="${SIBLING_ID}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="a" data-href="siyuan://blocks/${DEAD_LINK}">Sibling Link</span></div></div>` +
      `<div data-node-id="${CONFLICT_ID}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="block-ref" data-id="${DEAD_REF}">Edited Elsewhere</span></div></div>`,
  );
  const allBlocks = Array.from(root.querySelectorAll("[data-node-id]"));
  const protyleEl = { inert: true };
  setTimeout(() => {
    protyleEl.inert = false;
  }, 35);

  const batchTxCalls = [];
  const singleTxCalls = [];
  const editor = {
    protyle: {
      element: protyleEl,
      block: { rootID: DOC_A },
      notebookId: BOX_OPEN,
      wysiwyg: {
        element: {
          isConnected: true,
          addEventListener() {},
          contains: () => true,
          getAttribute: () => null,
          querySelectorAll: sel => (sel === "[data-node-id]" ? allBlocks : []),
        },
      },
    },
    updateTransactionElement(el, oldHTML) {
      singleTxCalls.push({ id: el.getAttribute("data-node-id"), oldHTML });
    },
    updateBatchTransaction(nodeElements, cb) {
      assert.equal(protyleEl.inert, false, "must wait for inert preflight to settle before transaction");
      const snapshots = nodeElements.map(el => ({
        id: el.getAttribute("data-node-id"),
        before: el.outerHTML,
        el,
      }));
      for (const s of snapshots) cb(s.el);
      batchTxCalls.push(snapshots.map(s => ({ id: s.id, before: s.before, after: s.el.outerHTML })));
    },
  };

  const unlinker = new PlainTextUnlinker({
    kernel: { async post() { throw new Error("must not hit kernel for mounted blocks"); } },
    listOpenEditors: () => [editor],
  });

  const base = { convertible: true, boxID: BOX_OPEN, rootID: DOC_A, docTitle: "Doc", docHPath: "/Doc" };
  const summary = await unlinker.convertToPlainText([
    { ...base, key: "c1", kind: "broken-ref", blockID: CALLOUT_ID, occurrenceIndex: 0, targetID: DEAD_REF, anchorText: "Callout Title", displayAnchor: "Callout Title" },
    { ...base, key: "c2", kind: "broken-ref", blockID: CHILD_ID, occurrenceIndex: 0, targetID: DEAD_REF, anchorText: "Nested Child", displayAnchor: "Nested Child" },
    { ...base, key: "c3", kind: "broken-link", blockID: SIBLING_ID, occurrenceIndex: 0, targetID: DEAD_LINK, rawHref: `siyuan://blocks/${DEAD_LINK}`, anchorText: "Sibling Link", displayAnchor: "Sibling Link" },
    { ...base, key: "c4", kind: "broken-ref", blockID: CONFLICT_ID, occurrenceIndex: 0, targetID: DEAD_REF, anchorText: "Stale Text", displayAnchor: "Stale Text" },
  ]);

  assert.equal(summary.converted, 3);
  assert.equal(summary.conflict, 1);
  assert.equal(singleTxCalls.length, 0);
  assert.equal(batchTxCalls.length, 1);
  // Nested CHILD_ID is coalesced into CALLOUT_ID; CONFLICT_ID is excluded before DOM mutation
  assert.deepEqual(batchTxCalls[0].map(x => x.id), [CALLOUT_ID, SIBLING_ID]);
  assert.match(batchTxCalls[0][0].before, /data-type="block-ref"/);
  assert.doesNotMatch(batchTxCalls[0][0].after, /data-type="block-ref"/);
  assert.match(batchTxCalls[0][0].after, /Callout Title/);
  assert.match(batchTxCalls[0][0].after, /Nested Child/);
  assert.match(batchTxCalls[0][1].after, /Sibling Link/);
});

test("PlainTextUnlinker background path coalesces container+child subtree and handles kernel degradeCrossBoundaryBlockRefs empty/styled spans", async () => {
  const CALLOUT_ID = "20260410000030-callo03";
  const CHILD_ID = "20260410000031-child03";
  const SEQ_BG_ID = "20260410000032-seqbg03";
  const DEAD_2 = "20260410000033-dead002";
  const DEAD_3 = "20260410000034-dead003";

  let calloutDom =
    `<div data-node-id="${CALLOUT_ID}" data-type="NodeCallout">` +
    `<div class="callout-info"><span class="callout-title" contenteditable="true"><span data-type="block-ref" data-id="${DEAD_REF}">Outer Title</span></span></div>` +
    `<div class="callout-content"><div data-node-id="${CHILD_ID}" data-type="NodeParagraph"><div contenteditable="true">` +
    `<span data-type="block-ref" data-id="${DEAD_2}">Inner Body</span></div></div></div></div>`;

  let seqDom =
    `<div data-node-id="${SEQ_BG_ID}" data-type="NodeParagraph"><div contenteditable="true">` +
    `<span data-type="block-ref" data-id="${DEAD_REF}">First</span> | ` +
    `<span data-type="block-ref" data-id="${DEAD_2}">  Second  </span> | ` +
    `<span data-type="block-ref strong" data-id="${DEAD_3}">Third Bold</span>` +
    `</div></div>`;

  // Simulate SiYuan kernel degradeCrossBoundaryBlockRefs on every /api/block/updateBlock
  const simulateKernelDegrade = html => {
    const parsed = parseHtmlRoot(html);
    for (const span of Array.from(parsed.querySelectorAll("span[data-type]"))) {
      const tokens = (span.getAttribute("data-type") ?? "").trim().split(/\s+/).filter(Boolean);
      if (tokens.includes("block-ref")) {
        span.removeAttribute("data-id");
        span.removeAttribute("data-subtype");
        span.setAttribute("data-type", tokens.filter(t => t !== "block-ref").join(" "));
        span.textContent = (span.textContent ?? "").trim();
      }
    }
    return parsed.innerHTML;
  };

  const updateCalls = [];
  const kernel = {
    async post(url, payload) {
      if (url === "/api/block/getBlockInfo") return { code: 0, data: { rootID: DOC_A, box: BOX_OPEN } };
      if (url === "/api/attr/batchGetBlockAttrs") return { code: 0, data: {} };
      if (url === "/api/block/getBlockDOM") {
        if (payload.id === CALLOUT_ID) return { code: 0, data: { id: CALLOUT_ID, dom: calloutDom } };
        if (payload.id === SEQ_BG_ID) return { code: 0, data: { id: SEQ_BG_ID, dom: seqDom } };
        throw new Error(`Unexpected getBlockDOM for ${payload.id}`);
      }
      if (url === "/api/block/updateBlock") {
        updateCalls.push(payload);
        const degraded = simulateKernelDegrade(payload.data);
        if (payload.id === CALLOUT_ID) calloutDom = degraded;
        if (payload.id === SEQ_BG_ID) seqDom = degraded;
        return { code: 0, data: [] };
      }
      throw new Error(`Unexpected call: ${url}`);
    },
  };

  const unlinker = new PlainTextUnlinker({ kernel, listOpenEditors: () => [] });
  const base = { convertible: true, boxID: BOX_OPEN, rootID: DOC_A, docTitle: "Doc", docHPath: "/Doc" };

  // 1. Container + child batch coalesces into ONE updateBlock(CALLOUT_ID) with zero `<span data-type="">` left behind
  const batchRes = await unlinker.convertToPlainText([
    { ...base, key: "co-1", kind: "broken-ref", blockID: CALLOUT_ID, occurrenceIndex: 0, targetID: DEAD_REF, anchorText: "Outer Title", displayAnchor: "Outer Title" },
    { ...base, key: "co-2", kind: "broken-ref", blockID: CHILD_ID, occurrenceIndex: 0, targetID: DEAD_2, anchorText: "Inner Body", displayAnchor: "Inner Body" },
  ]);
  assert.equal(batchRes.converted, 2);
  assert.equal(batchRes.conflict, 0);
  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0].id, CALLOUT_ID);
  assert.doesNotMatch(calloutDom, /<span data-type=/);

  // 2. Sequential single-item clicks on inactive block after kernel auto-degradation
  let seqItems = [
    { ...base, key: "s1", kind: "broken-ref", blockID: SEQ_BG_ID, occurrenceIndex: 0, targetID: DEAD_REF, anchorText: "First", displayAnchor: "First" },
    { ...base, key: "s2", kind: "broken-ref", blockID: SEQ_BG_ID, occurrenceIndex: 1, targetID: DEAD_2, anchorText: "  Second  ", displayAnchor: "Second" },
    { ...base, key: "s3", kind: "broken-ref", blockID: SEQ_BG_ID, occurrenceIndex: 2, targetID: DEAD_3, anchorText: "Third Bold", displayAnchor: "Third Bold" },
  ];
  while (seqItems.length > 0) {
    const res = await unlinker.convertToPlainText([seqItems[0]]);
    assert.equal(res.converted, 1);
    assert.equal(res.conflict, 0);
    seqItems = removeConvertedItems(seqItems, res.convertedKeys);
  }
  assert.doesNotMatch(seqDom, /data-type=""/);
  assert.equal(
    seqDom,
    `<div data-node-id="${SEQ_BG_ID}" data-type="NodeParagraph"><div contenteditable="true">First | Second | <span data-type="strong">Third Bold</span></div></div>`,
  );
});

test("PlainTextUnlinker ignores read-only NodeBlockQueryEmbed preview blocks when locating mounted blocks", async () => {
  const EMBED_ID = "20260410000040-embd040";
  const TARGET_BLOCK = "20260410000041-real041";

  // Scenario A: TARGET_BLOCK only appears inside .protyle-wysiwyg__embed (real block scrolled out of virtual viewport)
  const docWithEmbedOnly = parseHtmlRoot(
    `<div data-node-id="${EMBED_ID}" data-type="NodeBlockQueryEmbed"><div class="protyle-wysiwyg__embed">` +
      `<div data-node-id="${TARGET_BLOCK}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="block-ref" data-id="${DEAD_REF}">Preview Ref</span></div></div>` +
      `</div></div>`,
  );
  let kernelUpdates = 0;
  const editorEmbedOnly = {
    protyle: {
      block: { rootID: DOC_A },
      notebookId: BOX_OPEN,
      wysiwyg: {
        element: {
          isConnected: true,
          addEventListener() {},
          contains: () => true,
          getAttribute: () => null,
          querySelectorAll: sel => (sel === "[data-node-id]" ? Array.from(docWithEmbedOnly.querySelectorAll("[data-node-id]")) : []),
        },
      },
    },
    updateTransactionElement() {
      throw new Error("must not run transaction on embed preview");
    },
  };

  const item = {
    key: "emb-1",
    kind: "broken-ref",
    convertible: true,
    boxID: BOX_OPEN,
    rootID: DOC_A,
    docTitle: "Doc",
    docHPath: "/Doc",
    blockID: TARGET_BLOCK,
    occurrenceIndex: 0,
    targetID: DEAD_REF,
    anchorText: "Preview Ref",
    displayAnchor: "Preview Ref",
  };

  const unlinkerFallback = new PlainTextUnlinker({
    kernel: {
      async post(url) {
        if (url === "/api/block/getBlockInfo") return { code: 0, data: { rootID: DOC_A, box: BOX_OPEN } };
        if (url === "/api/attr/batchGetBlockAttrs") return { code: 0, data: {} };
        if (url === "/api/block/getBlockDOM") {
          return {
            code: 0,
            data: {
              id: TARGET_BLOCK,
              dom: `<div data-node-id="${TARGET_BLOCK}" data-type="NodeParagraph"><div contenteditable="true"><span data-type="block-ref" data-id="${DEAD_REF}">Preview Ref</span></div></div>`,
            },
          };
        }
        if (url === "/api/block/updateBlock") {
          kernelUpdates += 1;
          return { code: 0, data: [] };
        }
        throw new Error(`Unexpected ${url}`);
      },
    },
    listOpenEditors: () => [editorEmbedOnly],
  });

  const resFallback = await unlinkerFallback.convertToPlainText([item]);
  assert.equal(resFallback.converted, 1);
  assert.equal(kernelUpdates, 1);
  assert.match(docWithEmbedOnly.outerHTML, /data-type="block-ref"/, "embed preview DOM untouched");

  // Scenario B: Both embed preview AND real editable block are mounted -> skips preview and updates real block
  const docWithBoth = parseHtmlRoot(
    `<div data-node-id="${EMBED_ID}" data-type="NodeBlockQueryEmbed"><div class="protyle-wysiwyg__embed">` +
      `<div data-node-id="${TARGET_BLOCK}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="block-ref" data-id="${DEAD_REF}">Preview Ref</span></div></div>` +
      `</div></div>` +
      `<div data-node-id="${TARGET_BLOCK}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="block-ref" data-id="${DEAD_REF}">Preview Ref</span></div></div>`,
  );
  const mountedNodes = Array.from(docWithBoth.querySelectorAll("[data-node-id]"));
  const txTargets = [];
  const editorBoth = {
    protyle: {
      block: { rootID: DOC_A },
      notebookId: BOX_OPEN,
      wysiwyg: {
        element: {
          isConnected: true,
          addEventListener() {},
          contains: () => true,
          getAttribute: () => null,
          querySelectorAll: sel => (sel === "[data-node-id]" ? mountedNodes : []),
        },
      },
    },
    updateTransactionElement(el) {
      txTargets.push(el);
    },
  };
  const unlinkerMounted = new PlainTextUnlinker({
    kernel: { async post() { throw new Error("must use mounted real block"); } },
    listOpenEditors: () => [editorBoth],
  });
  const resMounted = await unlinkerMounted.convertToPlainText([item]);
  assert.equal(resMounted.converted, 1);
  assert.equal(txTargets.length, 1);
  assert.equal(txTargets[0], mountedNodes[2]);
});

test("resolveDocumentMetadata appends explicit LIMIT per batch and document scan propagates getBlockInfo failures", async () => {
  const sqlStmts = [];
  const docIDs = Array.from({ length: 205 }, (_, i) => `20260410000999-doc${String(i).padStart(4, "0")}`);
  const metaMap = await resolveDocumentMetadata(
    {
      async post(url, payload) {
        if (url === "/api/query/sql") {
          sqlStmts.push(payload.stmt);
          return {
            code: 0,
            data: docIDs
              .filter(id => payload.stmt.includes(`'${id}'`))
              .map(id => ({ id, box: BOX_OPEN, content: `Title ${id}`, hpath: `/Title ${id}` })),
          };
        }
        throw new Error(`Unexpected ${url}`);
      },
    },
    docIDs,
    new Map(),
  );
  assert.equal(metaMap.size, 205);
  assert.equal(sqlStmts.length, 2);
  assert.match(sqlStmts[0], /LIMIT 200$/);
  assert.match(sqlStmts[1], /LIMIT 5$/);

  // Single-document scan must propagate getBlockInfo error instead of falsely reporting healthy
  const failingScanner = new LinkHealthScanner({
    kernel: {
      async post(url) {
        if (url === "/api/notebook/lsNotebooks") {
          return { code: 0, data: { notebooks: [{ id: BOX_OPEN, name: "Open", closed: false, encrypted: false }] } };
        }
        if (url === "/api/block/getBlockInfo") {
          throw new Error("block [20260410000001-docaaaa] not found");
        }
        throw new Error(`Should not proceed to ${url} when getBlockInfo fails`);
      },
    },
  });
  await assert.rejects(
    () => failingScanner.scan({ scope: "document", rootID: DOC_A }),
    /not found/,
  );
});
