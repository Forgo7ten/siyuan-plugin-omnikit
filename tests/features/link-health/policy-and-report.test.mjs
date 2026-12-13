import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultLinkHealthConfig,
  linkHealthSettingsCodec,
  parseLinkHealthConfig,
} from "../../../src/features/link-health/model/settings.ts";
import {
  extractEmbedTargetBlockId,
  isValidBlockId,
  parseSiyuanLink,
} from "../../../src/features/link-health/policy/uri.ts";
import {
  extractDocumentOrBlockReferences,
  parseHtmlRoot,
  parseLeafBlockFromHtml,
  removeConvertedItems,
  unwrapReferenceSpan,
} from "../../../src/features/link-health/policy/dom.ts";
import {
  buildScanReportMeta,
  formatLinkHealthMarkdownReport,
  formatScanReportScopeLabel,
  resolveScanTargetState,
} from "../../../src/features/link-health/policy/report.ts";

const VALID_ID = "20260410120000-abcdef1";
const DEAD_ID = "20260410120000-dead999";

test("link-health settings codec validates defaultScope and provides workspace default", () => {
  assert.deepEqual(defaultLinkHealthConfig(), { defaultScope: "workspace" });
  assert.deepEqual(linkHealthSettingsCodec.parse({}), { defaultScope: "workspace" });
  assert.deepEqual(parseLinkHealthConfig({ defaultScope: "document" }), { defaultScope: "document" });
  assert.deepEqual(parseLinkHealthConfig({ defaultScope: "notebook" }), { defaultScope: "notebook" });
  assert.throws(() => parseLinkHealthConfig(null), /expected an object/);
  assert.throws(() => parseLinkHealthConfig([]), /expected an object/);
  assert.throws(() => parseLinkHealthConfig({ defaultScope: "invalid" }), /defaultScope must be/);
});

test("parseSiyuanLink distinguishes external URLs, valid siyuan://blocks URIs, and malformed URIs", () => {
  assert.equal(isValidBlockId(VALID_ID), true);
  assert.equal(isValidBlockId("short-id"), false);

  assert.deepEqual(parseSiyuanLink("https://example.com/siyuan://blocks/" + VALID_ID), { isSiyuan: false });
  assert.deepEqual(parseSiyuanLink("assets/demo.png"), { isSiyuan: false });

  assert.deepEqual(parseSiyuanLink(`siyuan://blocks/${VALID_ID}`), {
    isSiyuan: true,
    valid: true,
    targetID: VALID_ID,
  });
  assert.deepEqual(parseSiyuanLink(`siyuan://blocks/${VALID_ID}?focus=1&avViewID=v1#sec`), {
    isSiyuan: true,
    valid: true,
    targetID: VALID_ID,
  });

  for (const bad of [
    "siyuan://",
    "siyuan://blocks/",
    "siyuan://blocks/not-valid-id",
    `siyuan://blocks/${VALID_ID}/extra`,
    `siyuan://blocks/${VALID_ID} trailing`,
    `SIYUAN://other/${VALID_ID}`,
  ]) {
    assert.deepEqual(parseSiyuanLink(bad), { isSiyuan: true, valid: false }, `expected malformed for ${bad}`);
  }

  assert.equal(
    extractEmbedTargetBlockId(`SELECT * FROM blocks WHERE id = '${DEAD_ID}'`),
    DEAD_ID,
  );
  assert.equal(
    extractEmbedTargetBlockId(`SELECT * FROM blocks WHERE content LIKE '%test%'`),
    undefined,
  );
});

test("extractDocumentOrBlockReferences extracts live inline spans & embeds while excluding code and protected containers", () => {
  const pBlock = "20260410120001-para001";
  const codeBlock = "20260410120002-code002";
  const embedBlock = "20260410120003-embd003";

  const html = [
    `<div data-node-id="${pBlock}" data-type="NodeParagraph"><div contenteditable="true">`,
    `Normal <span data-type="block-ref" data-subtype="s" data-id="${DEAD_ID}">Dead Ref</span> `,
    `Inline code <span data-type="code">((${DEAD_ID} 'in code'))</span> `,
    `Code-styled link <span data-type="a code" data-href="siyuan://blocks/${DEAD_ID}">code link</span> `,
    `Valid link <span data-type="a strong" data-href="siyuan://blocks/${VALID_ID}?focus=1">Bold Link</span> `,
    `Malformed <span data-type="a" data-href="siyuan://blocks/broken">Bad URI</span> `,
    `External <span data-type="a" data-href="https://b3log.org">Web</span>`,
    `</div></div>`,
    `<div data-node-id="${codeBlock}" data-type="NodeCodeBlock"><div class="hljs"><span data-type="block-ref" data-id="${DEAD_ID}">Inside CodeBlock</span></div></div>`,
    `<div data-node-id="${embedBlock}" data-type="NodeBlockQueryEmbed" data-content="SELECT * FROM blocks WHERE id = '${DEAD_ID}'"><div class="protyle-wysiwyg__embed"><span data-type="block-ref" data-id="${DEAD_ID}">Rendered Embed Child</span></div></div>`,
  ].join("");

  const { inlineSpans, embeds } = extractDocumentOrBlockReferences(parseHtmlRoot(html));
  assert.equal(inlineSpans.length, 3);
  assert.equal(inlineSpans[0].markType, "block-ref");
  assert.equal(inlineSpans[0].targetID, DEAD_ID);
  assert.equal(inlineSpans[0].anchorText, "Dead Ref");
  assert.equal(inlineSpans[0].occurrenceIndex, 0);

  assert.equal(inlineSpans[1].markType, "a");
  assert.equal(inlineSpans[1].targetID, VALID_ID);
  assert.equal(inlineSpans[1].malformedLink, false);
  assert.equal(inlineSpans[1].occurrenceIndex, 0);

  assert.equal(inlineSpans[2].markType, "a");
  assert.equal(inlineSpans[2].malformedLink, true);
  assert.equal(inlineSpans[2].rawHref, "siyuan://blocks/broken");
  assert.equal(inlineSpans[2].occurrenceIndex, 1);

  assert.deepEqual(embeds, [
    {
      blockID: embedBlock,
      targetID: DEAD_ID,
      rawSql: `SELECT * FROM blocks WHERE id = '${DEAD_ID}'`,
    },
  ]);
});

test("unwrapReferenceSpan unwraps single-mark spans to text and preserves combined formatting marks", () => {
  const blockID = "20260410120005-blk0005";
  const block = parseLeafBlockFromHtml(
    `<div data-node-id="${blockID}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="block-ref" data-id="${DEAD_ID}" data-subtype="s">Plain Anchor</span>` +
      ` and ` +
      `<span data-type="a strong" data-href="siyuan://blocks/${DEAD_ID}" data-title="Tip">Bold Anchor</span>` +
      ` and ` +
      `<span data-type="block-ref" data-id="${DEAD_ID}"></span>` +
      `</div></div>`,
    blockID,
  );
  assert.ok(block);

  const { inlineSpans } = extractDocumentOrBlockReferences(block, blockID);
  assert.equal(inlineSpans.length, 3);

  unwrapReferenceSpan(inlineSpans[0].element, "block-ref", DEAD_ID);
  unwrapReferenceSpan(inlineSpans[1].element, "a", `siyuan://blocks/${DEAD_ID}`);
  unwrapReferenceSpan(inlineSpans[2].element, "block-ref", DEAD_ID);

  assert.equal(
    block.outerHTML,
    `<div data-node-id="${blockID}" data-type="NodeParagraph"><div contenteditable="true">` +
      `Plain Anchor and <span data-type="strong">Bold Anchor</span> and ${DEAD_ID}` +
      `</div></div>`,
  );
});

test("formatLinkHealthMarkdownReport groups items by document and annotates manual items", () => {
  const report = formatLinkHealthMarkdownReport(
    [
      {
        key: "k1",
        kind: "broken-ref",
        convertible: true,
        boxID: "box1",
        rootID: "doc1",
        docTitle: "Notes",
        docHPath: "/Project/Notes",
        blockID: "blk1",
        occurrenceIndex: 0,
        targetID: DEAD_ID,
        anchorText: "Old Target",
        displayAnchor: "Old Target",
      },
      {
        key: "k2",
        kind: "broken-embed",
        convertible: false,
        boxID: "box1",
        rootID: "doc1",
        docTitle: "Notes",
        docHPath: "/Project/Notes",
        blockID: "blk2",
        targetID: DEAD_ID,
        anchorText: "",
        displayAnchor: DEAD_ID,
      },
    ],
    {
      title: "Link Health",
      scopeLabel: "Scope: All open notebooks",
      totalLabel: "Broken items: 2 total",
      kindLabels: {
        "broken-ref": "Block ref",
        "broken-link": "Broken link",
        "malformed-link": "Malformed URI",
        "broken-embed": "Embed block",
        "broken-av-ref": "DB ref",
      },
      manualHint: "Manual action required",
    },
  );

  assert.match(report, /## \/Project\/Notes/);
  assert.match(report, /- \[Block ref\] \*\*Old Target\*\* → `20260410120000-dead999` \(block: `blk1`\)/);
  assert.match(report, /\(Manual action required\)/);
});

test("extractDocumentOrBlockReferences handles rich table cells, Callout/Tab titles, .tabs-header exclusion, and semantic inline markers", () => {
  const tableID = "20260410120010-tbl0001";
  const calloutID = "20260410120011-cal0001";
  const calloutChildID = "20260410120012-calch01";
  const tabsID = "20260410120013-tabs001";
  const tabItemID = "20260410120014-tabit01";
  const tabChildID = "20260410120015-tabch01";

  const html = [
    `<div data-node-id="${tableID}" data-type="NodeTable"><div contenteditable="true"><table><tbody>`,
    `<tr><td data-sy-table-cell-rich="eyJzcGVjIjoxfQ"><div class="table__cell-rich" contenteditable="false"><span data-type="block-ref" data-id="${DEAD_ID}">Rich Cell Ref</span></div></td>`,
    `<td><span data-type="block-ref" data-id="${DEAD_ID}">\u2060Normal Cell Ref</span></td></tr>`,
    `</tbody></table></div></div>`,
    `<div data-node-id="${calloutID}" data-type="NodeCallout">`,
    `<div class="callout-info"><span class="callout-title" contenteditable="true"><span data-type="block-ref" data-id="${DEAD_ID}">Callout Title Ref</span></span></div>`,
    `<div class="callout-content"><div data-node-id="${calloutChildID}" data-type="NodeParagraph"><div contenteditable="true"><span data-type="block-ref" data-id="${DEAD_ID}">Callout Child Ref</span></div></div></div>`,
    `</div>`,
    `<div data-node-id="${tabsID}" data-type="NodeTabs">`,
    `<div class="tabs-header protyle-action"><button class="tabs-tab"><span data-type="block-ref" data-id="${DEAD_ID}">Chrome Tab Header</span></button></div>`,
    `<div data-node-id="${tabItemID}" data-type="NodeTabItem">`,
    `<div class="tab-item-info" contenteditable="false"><span class="tab-item-title callout-title" contenteditable="true"><span data-type="a sup" data-href="siyuan://blocks/${DEAD_ID}">\u2060Tab Title Sup</span></span></div>`,
    `<div class="tab-item-content"><div data-node-id="${tabChildID}" data-type="NodeParagraph"><div contenteditable="true"><span data-type="a" data-href="siyuan://blocks/${DEAD_ID}">Tab Body Link</span></div></div></div>`,
    `</div></div>`,
  ].join("");

  const { inlineSpans } = extractDocumentOrBlockReferences(parseHtmlRoot(html));
  assert.deepEqual(
    inlineSpans.map(s => ({
      blockID: s.blockID,
      anchorText: s.anchorText,
      convertible: s.convertible,
      occurrenceIndex: s.occurrenceIndex,
    })),
    [
      { blockID: tableID, anchorText: "Rich Cell Ref", convertible: false, occurrenceIndex: undefined },
      { blockID: tableID, anchorText: "Normal Cell Ref", convertible: true, occurrenceIndex: 0 },
      { blockID: calloutID, anchorText: "Callout Title Ref", convertible: true, occurrenceIndex: 0 },
      { blockID: calloutChildID, anchorText: "Callout Child Ref", convertible: true, occurrenceIndex: 0 },
      { blockID: tabItemID, anchorText: "Tab Title Sup", convertible: true, occurrenceIndex: 0 },
      { blockID: tabChildID, anchorText: "Tab Body Link", convertible: true, occurrenceIndex: 0 },
    ],
  );

  // Single-block parse & extract on NodeCallout returns only its own title span, never child block spans
  const calloutBlock = parseLeafBlockFromHtml(html, calloutID);
  assert.ok(calloutBlock);
  const calloutOnly = extractDocumentOrBlockReferences(calloutBlock, calloutID);
  assert.equal(calloutOnly.inlineSpans.length, 1);
  assert.equal(calloutOnly.inlineSpans[0].anchorText, "Callout Title Ref");
});

test("unwrapReferenceSpan handles Protyle leading semantic inline markers cleanly", () => {
  const blockID = "20260410120016-sem0001";
  const block = parseLeafBlockFromHtml(
    `<div data-node-id="${blockID}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="a sup" data-href="siyuan://blocks/${DEAD_ID}">\u2060SupLink</span> ` +
      `<span data-type="block-ref strong" data-id="${DEAD_ID}">\u2060BoldRef</span> ` +
      `<span data-type="a" data-href="siyuan://blocks/${DEAD_ID}">\u200bPlainLink</span> ` +
      `<span data-type="block-ref" data-id="${DEAD_ID}">\u200b\ufeff</span>` +
      `</div></div>`,
    blockID,
  );
  assert.ok(block);
  const { inlineSpans } = extractDocumentOrBlockReferences(block, blockID);
  unwrapReferenceSpan(inlineSpans[0].element, "a", DEAD_ID);
  unwrapReferenceSpan(inlineSpans[1].element, "block-ref", DEAD_ID);
  unwrapReferenceSpan(inlineSpans[2].element, "a", DEAD_ID);
  unwrapReferenceSpan(inlineSpans[3].element, "block-ref", DEAD_ID);

  assert.equal(
    block.outerHTML,
    `<div data-node-id="${blockID}" data-type="NodeParagraph"><div contenteditable="true">` +
      `<span data-type="sup">\u2060SupLink</span> ` +
      `<span data-type="strong">BoldRef</span> ` +
      `PlainLink ` +
      `${DEAD_ID}` +
      `</div></div>`,
  );
});

test("removeConvertedItems shifts occurrenceIndex on remaining items in the same (blockID, markType) group", () => {
  const base = {
    convertible: true,
    boxID: "box1",
    rootID: "doc1",
    docTitle: "Doc",
    docHPath: "/Doc",
    targetID: DEAD_ID,
    anchorText: "A",
    displayAnchor: "A",
  };
  const items = [
    { ...base, key: "r0", kind: "broken-ref", blockID: "b1", occurrenceIndex: 0 },
    { ...base, key: "r1", kind: "broken-ref", blockID: "b1", occurrenceIndex: 1 },
    { ...base, key: "r2", kind: "broken-ref", blockID: "b1", occurrenceIndex: 2 },
    { ...base, key: "a0", kind: "broken-link", blockID: "b1", occurrenceIndex: 0, rawHref: "siyuan://blocks/" + DEAD_ID },
    { ...base, key: "a1", kind: "malformed-link", blockID: "b1", occurrenceIndex: 1, rawHref: "siyuan://blocks/bad" },
    { ...base, key: "other", kind: "broken-ref", blockID: "b2", occurrenceIndex: 1 },
  ];

  const afterFirst = removeConvertedItems(items, new Set(["r0", "a0"]));
  assert.deepEqual(
    afterFirst.map(i => ({ key: i.key, occurrenceIndex: i.occurrenceIndex })),
    [
      { key: "r1", occurrenceIndex: 0 },
      { key: "r2", occurrenceIndex: 1 },
      { key: "a1", occurrenceIndex: 0 },
      { key: "other", occurrenceIndex: 1 },
    ],
  );
});

test("resolveScanTargetState and ScanReportMeta separate menu-pinned doc from live tab and freeze report scope header", () => {
  const PINNED_DOC = "20260410120020-pindoc1";
  const LIVE_DOC = "20260410120021-livedoc";
  let activeEditorDoc = LIVE_DOC;

  // 1. Explicit doc-tree menu trigger pins rootID; Rescan keeps pinned doc even if active tab changes or closes
  const menuState = resolveScanTargetState({
    selectedScope: "workspace",
    pinnedDocumentRootID: undefined,
    explicitRequest: { scope: "document", rootID: PINNED_DOC },
    resolveActiveDocumentRootID: () => activeEditorDoc,
  });
  assert.deepEqual(menuState, {
    scope: "document",
    pinnedDocumentRootID: PINNED_DOC,
    rootID: PINNED_DOC,
  });

  activeEditorDoc = undefined;
  const rescanPinned = resolveScanTargetState({
    selectedScope: menuState.scope,
    pinnedDocumentRootID: menuState.pinnedDocumentRootID,
    resolveActiveDocumentRootID: () => activeEditorDoc,
  });
  assert.equal(rescanPinned.rootID, PINNED_DOC);
  assert.equal(rescanPinned.pinnedDocumentRootID, PINNED_DOC);

  // 2. Manual scope switch clears pinnedDocumentRootID -> live active tab used, or undefined when all tabs closed
  activeEditorDoc = LIVE_DOC;
  const manualLive = resolveScanTargetState({
    selectedScope: "document",
    pinnedDocumentRootID: undefined,
    resolveActiveDocumentRootID: () => activeEditorDoc,
  });
  assert.equal(manualLive.rootID, LIVE_DOC);
  assert.equal(manualLive.pinnedDocumentRootID, undefined);

  activeEditorDoc = undefined;
  const manualNoTab = resolveScanTargetState({
    selectedScope: "document",
    pinnedDocumentRootID: undefined,
    resolveActiveDocumentRootID: () => activeEditorDoc,
  });
  assert.equal(manualNoTab.rootID, undefined);

  // 3. Report metadata snapshots completed scan scope rather than un-executed dropdown changes
  const t = key =>
    ({
      "linkHealth.scope.workspace": "整个工作区",
      "linkHealth.scope.notebook": "指定笔记本",
      "linkHealth.scope.document": "当前文档",
    })[key] ?? key;

  const meta = buildScanReportMeta({
    scope: "notebook",
    targetNotebookID: "nb-1",
    notebooks: [
      { id: "nb-1", name: "Engineering", closed: false, encrypted: false, unlocked: true, boxDocEnabled: false },
      { id: "nb-2", name: "Archive", closed: false, encrypted: false, unlocked: true, boxDocEnabled: false },
    ],
  });
  assert.equal(formatScanReportScopeLabel(meta, t), "指定笔记本 (Engineering)");
});
