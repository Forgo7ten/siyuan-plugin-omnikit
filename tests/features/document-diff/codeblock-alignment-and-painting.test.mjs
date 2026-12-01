import { test } from "node:test";
import assert from "node:assert/strict";
import { extractBlockDomUnits } from "../../../src/features/document-diff/model/BlockDomExtractor.ts";
import { alignUnits } from "../../../src/features/document-diff/model/DiffEngine.ts";
import { DiffPainter } from "../../../src/features/document-diff/runtime/DiffPainter.ts";

class DomTextNode {
  constructor(data) {
    this.nodeType = 3;
    this.data = String(data);
    this.parentElement = null;
  }
  get textContent() {
    return this.data;
  }
}

class DomElemNode {
  constructor(tagName = "DIV", attrs = {}) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.attrs = new Map(Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), String(v)]));
    this.childNodes = [];
    this.parentElement = null;
    this.isConnected = true;
    this._rect = { left: 0, top: 0, right: 500, bottom: 300, width: 500, height: 300 };
    const styleStore = {};
    this.style = new Proxy(styleStore, {
      get(target, prop) {
        if (prop === "setProperty") {
          return (k, v) => {
            target[k] = v;
          };
        }
        return target[prop] ?? "";
      },
      set(target, prop, value) {
        target[prop] = value;
        return true;
      },
    });
  }

  get children() {
    return this.childNodes.filter(n => n.nodeType === 1);
  }

  get className() {
    return this.attrs.get("class") ?? "";
  }

  set className(val) {
    this.attrs.set("class", String(val));
  }

  get textContent() {
    return this.childNodes.map(c => c.textContent ?? "").join("");
  }

  set textContent(val) {
    this.childNodes = val ? [new DomTextNode(String(val))] : [];
    for (const c of this.childNodes) c.parentElement = this;
  }

  hasAttribute(name) {
    return this.attrs.has(name.toLowerCase());
  }

  getAttribute(name) {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }

  setAttribute(name, val) {
    this.attrs.set(name.toLowerCase(), String(val));
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node.parentElement) node.remove?.();
      node.parentElement = this;
      node.isConnected = this.isConnected;
      this.childNodes.push(node);
    }
  }

  replaceChildren(...nodes) {
    this.childNodes = [];
    this.append(...nodes);
  }

  remove() {
    if (this.parentElement) {
      const idx = this.parentElement.childNodes.indexOf(this);
      if (idx >= 0) this.parentElement.childNodes.splice(idx, 1);
      this.parentElement = null;
    }
    this.isConnected = false;
  }

  matches(selector) {
    for (const raw of selector.split(",")) {
      const s = raw.trim();
      if (!s) continue;
      if (s.startsWith(".") && (this.attrs.get("class") ?? "").split(/\s+/).includes(s.slice(1))) {
        return true;
      }
      const exact = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(s);
      if (exact && this.getAttribute(exact[1]) === exact[2]) return true;
      const word = /^\[([a-zA-Z0-9_-]+)~="([^"]+)"\]$/.exec(s);
      if (word && (this.getAttribute(word[1]) ?? "").split(/\s+/).includes(word[2])) return true;
      const hasAttr = /^\[([a-zA-Z0-9_-]+)\]$/.exec(s);
      if (hasAttr && this.hasAttribute(hasAttr[1])) return true;
      if (this.tagName === s.toUpperCase()) return true;
    }
    return false;
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches?.(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = el => {
      for (const child of el.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  getBoundingClientRect() {
    return this._rect;
  }
}

function readRangeText(range) {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  if (startContainer === endContainer) {
    return startContainer.data.slice(startOffset, endOffset);
  }
  // Collect all text nodes under common root in order
  let root = startContainer;
  while (root.parentElement) root = root.parentElement;
  const textNodes = [];
  const walk = n => {
    if (n.nodeType === 3) textNodes.push(n);
    else for (const c of n.childNodes ?? []) walk(c);
  };
  walk(root);
  let collecting = false;
  let result = "";
  for (const tn of textNodes) {
    if (tn === startContainer) {
      collecting = true;
      result += tn.data.slice(startOffset);
    } else if (tn === endContainer) {
      result += tn.data.slice(0, endOffset);
      break;
    } else if (collecting) {
      result += tn.data;
    }
  }
  return result;
}

function computeMockRangeRect(range, lineHeight = 22) {
  const startNode = range.startContainer;
  if (!startNode) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  let editable = startNode.parentElement;
  while (editable && editable.getAttribute?.("contenteditable") !== "true") {
    editable = editable.parentElement;
  }
  const hljs = editable?.closest?.(".hljs");
  const block = editable?.closest?.("[data-node-id]");
  if (!editable || !hljs || !block) {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  let lineIndex = 0;
  let done = false;
  const walk = node => {
    if (done) return;
    if (node.nodeType === 3) {
      const end = node === startNode ? range.startOffset : node.data.length;
      for (let i = 0; i < end; i++) {
        if (node.data[i] === "\n") lineIndex++;
      }
      if (node === startNode) done = true;
      return;
    }
    for (const child of node.childNodes ?? []) walk(child);
  };
  walk(editable);
  const baseTop = (editable._rect?.top ?? hljs._rect.top + 16) + lineIndex * lineHeight;
  return {
    left: block._rect.left + 14,
    top: baseTop + 3,
    right: block._rect.left + 14,
    bottom: baseTop + 19,
    width: 0,
    height: 16,
  };
}

function withHighlightDomEnv(fn, options = {}) {
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  const prevCSS = globalThis.CSS;
  const prevHighlight = globalThis.Highlight;
  const prevGetComputedStyle = globalThis.getComputedStyle;

  const registry = new Map();
  globalThis.Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };
  globalThis.Highlight = class MockHighlight {
    constructor() {
      this.ranges = [];
    }
    add(r) {
      this.ranges.push(r);
    }
    clear() {
      this.ranges.length = 0;
    }
  };
  globalThis.CSS = { highlights: registry };
  if (options.enableLineRects) {
    const lh = options.lineHeight ?? 22;
    globalThis.getComputedStyle = () => ({ lineHeight: `${lh}px` });
  }
  globalThis.document = {
    createElement: tag => new DomElemNode(tag),
    createRange() {
      const r = {
        startContainer: null,
        startOffset: 0,
        endContainer: null,
        endOffset: 0,
        setStart(node, offset) {
          this.startContainer = node;
          this.startOffset = offset;
        },
        setEnd(node, offset) {
          this.endContainer = node;
          this.endOffset = offset;
        },
      };
      if (options.enableLineRects) {
        r.getBoundingClientRect = () => computeMockRangeRect(r, options.lineHeight ?? 22);
      }
      return r;
    },
  };

  try {
    return fn(registry);
  } finally {
    globalThis.document = prevDoc;
    globalThis.Node = prevNode;
    globalThis.CSS = prevCSS;
    globalThis.Highlight = prevHighlight;
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
}

function buildLiveCodeBlock(id, lang, codeWithLiveTrailingNewline, top = 20, height = 160) {
  const block = new DomElemNode("DIV", { "data-node-id": id, "data-type": "NodeCodeBlock", class: "code-block" });
  block._rect = { left: 16, top, right: 480, bottom: top + height, width: 464, height };
  const action = new DomElemNode("DIV", { class: "protyle-action" });
  const langSpan = new DomElemNode("SPAN", { class: "protyle-action__language", contenteditable: "false" });
  langSpan.textContent = lang;
  action.append(langSpan);

  const hljs = new DomElemNode("DIV", { class: "hljs" });
  hljs._rect = { ...block._rect };
  const lineNums = new DomElemNode("DIV", { class: "protyle-linenumber__rows", contenteditable: "false" });
  lineNums.append(new DomElemNode("SPAN"), new DomElemNode("SPAN"));
  const editable = new DomElemNode("DIV", { contenteditable: "true" });
  editable._rect = {
    left: block._rect.left + 14,
    top: top + 16,
    right: block._rect.right - 14,
    bottom: top + height - 16,
    width: block._rect.width - 28,
    height: Math.max(22, height - 32),
  };
  // Split across multiple syntax-highlight `<span>` elements like SiYuan `highlightRender.ts`
  const mid = Math.floor(codeWithLiveTrailingNewline.length / 2);
  const s1 = new DomElemNode("SPAN", { class: "hljs-keyword" });
  s1.textContent = codeWithLiveTrailingNewline.slice(0, mid);
  const s2 = new DomElemNode("SPAN", { class: "hljs-title" });
  s2.textContent = codeWithLiveTrailingNewline.slice(mid);
  editable.append(s1, s2);
  hljs.append(lineNums, editable);
  block.append(action, hljs);
  return block;
}

function buildLiveParagraph(id, plainText, top = 200, height = 36) {
  const block = new DomElemNode("DIV", { "data-node-id": id, "data-type": "NodeParagraph", class: "p" });
  block._rect = { left: 16, top, right: 480, bottom: top + height, width: 464, height };
  const editable = new DomElemNode("DIV", { contenteditable: "true" });
  editable.textContent = plainText;
  block.append(editable);
  return block;
}

function buildPaintableProtyle(blocks) {
  const root = new DomElemNode("DIV", { class: "protyle" });
  root._rect = { left: 0, top: 0, right: 500, bottom: 1000, width: 500, height: 1000 };
  const content = new DomElemNode("DIV", { class: "protyle-content" });
  content._rect = root._rect;
  const wysiwyg = new DomElemNode("DIV", { class: "protyle-wysiwyg" });
  wysiwyg.append(...blocks);
  content.append(wysiwyg);
  root.append(content);
  return {
    element: root,
    contentElement: content,
    wysiwyg: { element: wysiwyg },
  };
}

function inspectPaintedSide(protyle, registry) {
  const overlay = protyle.element.children.find(c => c.className === "omnikit-document-diff-overlay");
  const boxes = (overlay?.children ?? []).map(box => ({
    borderInlineStart: box.style.borderInlineStart,
    backgroundColor: box.style["background-color"] || box.style.backgroundColor || "",
    top: box.style.top,
    height: box.style.height,
    animation: box.style.animation || "",
  }));
  let ranges = [];
  for (const [, hl] of registry) {
    if (hl.ranges.length > 0) {
      ranges = hl.ranges.map(readRangeText);
    }
  }
  return { boxes, ranges };
}

test("trailing blank line in code block next to modified paragraph does NOT whole-block fill and preserves paragraph inline diff", () => {
  const leftRoot = "20251012192403-rootlft";
  const rightRoot = "20261127002236-rootrgt";
  const leftCodeID = "20251012192403-a5quwfs";
  const leftParaID = "20251012192403-parleft";
  const rightCodeID = "20261127003412-8twcq3n";
  const rightParaID = "20261127003412-parrght";

  const codeBody = [
    "private Bundle mExtras;",
    "public @Nullable String getStringExtra(String name) {",
    "    return mExtras == null ? null : mExtras.getString(name);",
    "}",
  ].join("\n");

  // Left has an extra trailing blank line (`\n\n` in BlockDOM `.hljs`), Right has single `\n`
  const leftHtml = `
    <div data-node-id="${leftCodeID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${codeBody}\n\n</div></div></div>
    <div data-node-id="${leftParaID}" data-type="NodeParagraph"><div contenteditable="true">BaseBundle.getString：首先调用unparcel()，之后通过成员变量mMap中取出结果</div></div>
  `;
  const rightHtml = `
    <div data-node-id="${rightCodeID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${codeBody}\n</div></div></div>
    <div data-node-id="${rightParaID}" data-type="NodeParagraph"><div contenteditable="true">② BaseBundle.getString：首先调用 <code>unparcel()</code>，之后通过成员变量 <code>mMap</code> 中取出结果。</div></div>
  `;

  const leftExt = extractBlockDomUnits(leftRoot, leftHtml);
  const rightExt = extractBlockDomUnits(rightRoot, rightHtml);
  const diff = alignUnits(leftExt.units, rightExt.units);

  // All 4 code lines match strictly
  assert.equal(diff.matches.length, 4);

  withHighlightDomEnv(registry => {
    const leftProtyle = buildPaintableProtyle([
      buildLiveCodeBlock(leftCodeID, "java", `${codeBody}\n\n`, 20, 120),
      buildLiveParagraph(leftParaID, "BaseBundle.getString：首先调用unparcel()，之后通过成员变量mMap中取出结果", 160, 36),
    ]);
    const leftPainter = new DiffPainter(leftProtyle, "left");
    leftPainter.paint(diff, leftExt.units);
    const leftVisual = inspectPaintedSide(leftProtyle, registry);

    // Left code block (`top: 20px`) must ONLY have a 3px bar (`backgroundColor === ""`), NEVER whole-block `modified-fill`!
    const leftCodeBox = leftVisual.boxes.find(b => b.top === "20px");
    assert.ok(leftCodeBox, "Left code block shows 3px bar for trailing blank line difference");
    assert.equal(leftCodeBox.backgroundColor, "", "Left code block must NOT have whole-block red background fill");
    assert.equal(leftVisual.ranges.length, 0, "Left has only deletions of zero chars relative to right paragraph insertions");
    leftPainter.dispose();

    const rightProtyle = buildPaintableProtyle([
      buildLiveCodeBlock(rightCodeID, "java", `${codeBody}\n`, 20, 120),
      buildLiveParagraph(rightParaID, "② BaseBundle.getString：首先调用 unparcel()，之后通过成员变量 mMap 中取出结果。", 160, 36),
    ]);
    const rightPainter = new DiffPainter(rightProtyle, "right");
    rightPainter.paint(diff, rightExt.units);
    const rightVisual = inspectPaintedSide(rightProtyle, registry);

    // Right code block has 0 changes -> 0 overlay boxes!
    assert.equal(rightVisual.boxes.find(b => b.top === "20px"), undefined);
    // Right paragraph highlights ONLY the inserted fragments (`"② "`, spaces, `"。"`), NOT the entire paragraph!
    assert.deepEqual(rightVisual.ranges, ["② ", " ", " ", " ", "。"]);
    rightPainter.dispose();
  });
});

test("indentation shift inside paired code block aligns closing braces accurately without whole-line smear on default branch", () => {
  const leftCodeID = "20251012192403-52yt8ra";
  const rightCodeID = "20261127003412-ar3jp67";

  const leftCode = [
    "@Nullable",
    "    public final Object readValue(ClassLoader loader) {",
    "        switch (type) {",
    "        case VAL_NULL:",
    "            return null;",
    "\t\t// ...省略部分类型",
    "        default:",
    "            int off = dataPosition() - 4;",
    "            throw new RuntimeException(\"bad \" + off);",
    "        }",
    "    }",
    "",
  ].join("\n");

  const rightCode = [
    "@Nullable",
    "public final Object readValue(ClassLoader loader) {",
    "    switch (type) {",
    "    case VAL_NULL:",
    "        return null;",
    "        // ...省略部分类型",
    "    default:",
    "        int off = dataPosition() - 4;",
    "        throw new RuntimeException(\"bad \" + off);",
    "    }",
    "}",
  ].join("\n");

  const leftHtml = `<div data-node-id="${leftCodeID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${leftCode}\n</div></div></div>`;
  const rightHtml = `<div data-node-id="${rightCodeID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${rightCode}\n</div></div></div>`;

  const leftExt = extractBlockDomUnits("20251012192403-rootlft", leftHtml);
  const rightExt = extractBlockDomUnits("20261127002236-rootrgt", rightHtml);
  const diff = alignUnits(leftExt.units, rightExt.units);

  // Only line 0 (`@Nullable`) is strictly identical; left's outer `"    }"` (line 10) must NOT match right's inner `"    }"` (line 9)!
  assert.deepEqual(
    diff.matches.map(m => [m.leftIndex, m.rightIndex]),
    [[0, 0]],
  );

  withHighlightDomEnv(registry => {
    const leftProtyle = buildPaintableProtyle([
      buildLiveCodeBlock(leftCodeID, "java", `${leftCode}\n`, 20, 260),
    ]);
    const leftPainter = new DiffPainter(leftProtyle, "left");
    leftPainter.paint(diff, leftExt.units);
    const leftVisual = inspectPaintedSide(leftProtyle, registry);

    assert.equal(leftVisual.boxes.length, 1);
    assert.equal(leftVisual.boxes[0].backgroundColor, "", "No whole-block fill on readValue");
    // Every single highlighted range on Left must be pure whitespace (`"    "` or `"\t\t"`), never code tokens!
    assert.ok(leftVisual.ranges.length >= 9);
    for (const r of leftVisual.ranges) {
      assert.match(r, /^[ \t]+$/, `Expected whitespace-only inline diff on left, got ${JSON.stringify(r)}`);
    }
    leftPainter.dispose();

    const rightProtyle = buildPaintableProtyle([
      buildLiveCodeBlock(rightCodeID, "java", `${rightCode}\n`, 20, 260),
    ]);
    const rightPainter = new DiffPainter(rightProtyle, "right");
    rightPainter.paint(diff, rightExt.units);
    const rightVisual = inspectPaintedSide(rightProtyle, registry);

    assert.equal(rightVisual.boxes.length, 1);
    assert.equal(rightVisual.boxes[0].backgroundColor, "");
    // Right only had whitespace removed (except the tab->8 spaces comment line where spaces were inserted)
    for (const r of rightVisual.ranges) {
      assert.match(r, /^[ \t]+$/, `Expected only indentation spaces on right, got ${JSON.stringify(r)}`);
    }
    rightPainter.dispose();
  });
});

test("prevents cross-block brace matching from readSerializable into PUser and classifies moved chapters as left-only / right-only", () => {
  const leftSUserID = "20251012192403-vbmk2uk";
  const leftAnchorID = "20251012192403-anc0001";
  const leftReadSerID = "20251012192403-9mab82d";

  const rightAnchorID = "20261127003412-anc0002";
  const rightReadSerID = "20261127003412-wa85qdk";
  const rightSUserID = "20261127003412-lid29mb";
  const rightPUserID = "20261127003412-ljulvyw";

  const sUserCode = [
    "public class SUser implements Serializable {",
    "    public SUser() {",
    "",
    "    }",
    "}",
  ].join("\n");

  const pUserCode = [
    "public class PUser implements Parcelable {",
    "    public PUser createFromParcel(Parcel in) {",
    "        return new PUser(in);",
    "    }",
    "",
    "    public PUser() {",
    "    }",
    "",
  ].join("\n");

  const leftReadSer = [
    "private final Serializable readSerializable(final ClassLoader loader) {",
    "        ObjectInputStream ois = new ObjectInputStream(bais) {",
    "            protected Class<?> resolveClass() {",
    "                return null;",
    "            }",
    "        };",
    "        if (name == null) {",
    "            return null;",
    "        }",
    "    }",
    "",
  ].join("\n");

  const rightReadSer = [
    "private final Serializable readSerializable(final ClassLoader loader) {",
    "    ObjectInputStream ois = new ObjectInputStream(bais) {",
    "        protected Class<?> resolveClass() {",
    "            return null;",
    "        }",
    "    };",
    "    if (name == null) {",
    "        return null;",
    "    }",
    "}",
  ].join("\n");

  // Left: list-nested SUser BEFORE matched anchor, then readSerializable at end.
  const leftHtml = `
    <div data-node-id="20251012192403-list001" data-type="NodeList" data-subtype="u">
      <div data-node-id="20251012192403-item001" data-type="NodeListItem" data-subtype="u" data-marker="*">
        <div data-node-id="${leftSUserID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${sUserCode}\n</div></div></div>
      </div>
    </div>
    <div data-node-id="${leftAnchorID}" data-type="NodeHeading" data-subtype="h2"><div contenteditable="true">漏洞原理</div></div>
    <div data-node-id="${leftReadSerID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${leftReadSer}\n</div></div></div>
  `;

  // Right: matched anchor, then readSerializable, then moved top-level SUser and PUser at end.
  const rightHtml = `
    <div data-node-id="${rightAnchorID}" data-type="NodeHeading" data-subtype="h2"><div contenteditable="true">漏洞原理</div></div>
    <div data-node-id="${rightReadSerID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${rightReadSer}\n</div></div></div>
    <div data-node-id="${rightSUserID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${sUserCode}\n</div></div></div>
    <div data-node-id="${rightPUserID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${pUserCode}\n</div></div></div>
  `;

  const leftExt = extractBlockDomUnits("20251012192403-rootlft", leftHtml);
  const rightExt = extractBlockDomUnits("20261127002236-rootrgt", rightHtml);
  const diff = alignUnits(leftExt.units, rightExt.units);

  // 1. `readSerializable` on Left must NEVER match any line in `PUser` or `SUser` on Right!
  const rightTargetsForReadSer = new Set(
    diff.matches.filter(m => m.leftBlockID === leftReadSerID).map(m => m.rightBlockID),
  );
  assert.deepEqual([...rightTargetsForReadSer], [rightReadSerID]);

  // 2. Early SUser on Left is `left-only` ("删除"); ReadSerializable is `modified`; trailing SUser+PUser on Right is `right-only` ("新增")!
  assert.equal(diff.counts.removed, 1);
  assert.equal(diff.counts.modified, 1);
  assert.equal(diff.counts.added, 1);
  assert.equal(diff.hunks[0].kind, "left-only");
  assert.equal(diff.hunks[1].kind, "modified");
  assert.equal(diff.hunks[1].pairedUnits?.length, 9, "All 9 indented lines including `}` before `};` pair 1:1");
  assert.equal(diff.hunks[2].kind, "right-only");

  // 3. Verify `DiffPainter` paints trailing `SUser` and `PUser` cleanly as `only` (no missing brace lines, no double-tinting)
  withHighlightDomEnv(registry => {
    const rightProtyle = buildPaintableProtyle([
      buildLiveCodeBlock(rightReadSerID, "java", `${rightReadSer}\n`, 20, 140),
      buildLiveCodeBlock(rightSUserID, "java", `${sUserCode}\n`, 180, 120),
      buildLiveCodeBlock(rightPUserID, "java", `${pUserCode}\n`, 320, 180),
    ]);
    const rightPainter = new DiffPainter(rightProtyle, "right");
    rightPainter.paint(diff, rightExt.units);
    const rightVisual = inspectPaintedSide(rightProtyle, registry);

    const sUserBox = rightVisual.boxes.find(b => b.top === "180px");
    const pUserBox = rightVisual.boxes.find(b => b.top === "320px");
    assert.ok(sUserBox?.borderInlineStart.includes("var(--b3-theme-success)"));
    assert.ok(pUserBox?.borderInlineStart.includes("var(--b3-theme-success)"));
    assert.equal(rightVisual.ranges.length, 0, "No duplicate CSS.highlights ranges on whole-block right-only code blocks");
    rightPainter.dispose();
  });
});

test("retains whole-block weak fill for pure code-language or heading-level format changes when text is identical", () => {
  const leftID = "20260601000001-codefmt";
  const rightID = "20260602000001-codefmt";
  const leftHtml = `<div data-node-id="${leftID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">ts</span></div><div class="hljs"><div contenteditable="true">const x = 1;\n</div></div></div>`;
  const rightHtml = `<div data-node-id="${rightID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">js</span></div><div class="hljs"><div contenteditable="true">const x = 1;\n</div></div></div>`;

  const leftExt = extractBlockDomUnits("20260601000000-rootlft", leftHtml);
  const rightExt = extractBlockDomUnits("20260602000000-rootrgt", rightHtml);
  const diff = alignUnits(leftExt.units, rightExt.units);

  assert.equal(diff.counts.modified, 1);

  withHighlightDomEnv(registry => {
    const leftProtyle = buildPaintableProtyle([
      buildLiveCodeBlock(leftID, "ts", "const x = 1;\n", 20, 60),
    ]);
    const leftPainter = new DiffPainter(leftProtyle, "left");
    leftPainter.paint(diff, leftExt.units);
    const leftVisual = inspectPaintedSide(leftProtyle, registry);

    assert.equal(leftVisual.boxes.length, 1);
    assert.ok(
      leftVisual.boxes[0].backgroundColor.includes("12%"),
      "Pure code language change without text diff retains 12% weak fill so format diff remains visible",
    );
    assert.equal(leftVisual.ranges.length, 0);
    leftPainter.dispose();
  });
});

test("code block differing only by extra blank line (trailing or inner) highlights ONLY that single empty line row with side tone", () => {
  const leftRoot = "20261127002236-tn36wfm";
  const rightRoot = "20251012192403-pnfapmk";
  const leftCodeID = "20261127003412-9ev5d74";
  const rightCodeID = "20251012192403-8jfgau0";
  const leftParaID = "20261127003412-v13o5tu";
  const rightParaID = "20251012192403-tioejl0";

  const codeBody = [
    "private Bundle mExtras;",
    "public @Nullable String getStringExtra(String name) {",
    "    return mExtras == null ? null : mExtras.getString(name);",
    "}",
  ].join("\n");

  // 1. Merged `modified` hunk case: right code block has 1 extra trailing blank line AND next paragraph is modified
  const leftHtml = `
    <div data-node-id="${leftCodeID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${codeBody}\n</div></div></div>
    <div data-node-id="${leftParaID}" data-type="NodeParagraph"><div contenteditable="true">② BaseBundle.getString：首先调用 <code>unparcel()</code>。</div></div>
  `;
  const rightHtml = `
    <div data-node-id="${rightCodeID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">${codeBody}\n\n</div></div></div>
    <div data-node-id="${rightParaID}" data-type="NodeParagraph"><div contenteditable="true">BaseBundle.getString：首先调用unparcel()</div></div>
  `;

  const leftExt = extractBlockDomUnits(leftRoot, leftHtml);
  const rightExt = extractBlockDomUnits(rightRoot, rightHtml);
  const diff = alignUnits(leftExt.units, rightExt.units);
  assert.equal(diff.hunks.length, 1);
  assert.equal(diff.hunks[0].kind, "modified");

  withHighlightDomEnv(
    registry => {
      // Code block starts at `top = 20`, editable starts at `top + 16 = 36`, line 4 (5th row) is at `36 + 4 * 22 = 124px`
      const leftProtyle = buildPaintableProtyle([
        buildLiveCodeBlock(leftCodeID, "java", `${codeBody}\n`, 20, 160),
        buildLiveParagraph(leftParaID, "② BaseBundle.getString：首先调用 unparcel()。", 200, 36),
      ]);
      const leftPainter = new DiffPainter(leftProtyle, "left");
      leftPainter.paint(diff, leftExt.units, "all", diff.hunks[0].key);
      const leftVisual = inspectPaintedSide(leftProtyle, registry);
      assert.equal(leftVisual.boxes.find(b => b.top === "20px"), undefined, "Left code block has no diff box");
      assert.equal(leftVisual.boxes.length, 1, "Only left modified paragraph has an overlay box");
      assert.equal(leftVisual.boxes[0].top, "200px");
      leftPainter.dispose();

      const rightProtyle = buildPaintableProtyle([
        buildLiveCodeBlock(rightCodeID, "java", `${codeBody}\n\n`, 20, 160),
        buildLiveParagraph(rightParaID, "BaseBundle.getString：首先调用unparcel()", 200, 36),
      ]);
      const rightPainter = new DiffPainter(rightProtyle, "right");
      rightPainter.paint(diff, rightExt.units, "all", diff.hunks[0].key);
      const rightVisual = inspectPaintedSide(rightProtyle, registry);

      // Right must NOT have a whole-block box at `top: 20px`!
      assert.equal(
        rightVisual.boxes.find(b => b.top === "20px"),
        undefined,
        "Right code block must NOT be marked as whole-block modified",
      );
      const emptyLineBox = rightVisual.boxes.find(b => b.top === "124px");
      assert.ok(emptyLineBox, "Right code block paints a single-line box on trailing empty line (row index 4)");
      assert.equal(emptyLineBox.height, "22px");
      assert.ok(emptyLineBox.borderInlineStart.includes("var(--b3-theme-success)"));
      assert.ok(emptyLineBox.backgroundColor.includes("15%"));
      assert.match(emptyLineBox.animation, /omnikit-diff-focus-pulse/);
      rightPainter.dispose();
    },
    { enableLineRects: true, lineHeight: 22 },
  );

  // 2. Standalone partial-block `left-only` inner blank line (when extra blank line is on Left and surrounding lines match)
  const innerLeftHtml = `<div data-node-id="${leftCodeID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">int a = 1;\n\nreturn a;\n</div></div></div>`;
  const innerRightHtml = `<div data-node-id="${rightCodeID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">java</span></div><div class="hljs"><div contenteditable="true">int a = 1;\nreturn a;\n</div></div></div>`;
  const innerLeftExt = extractBlockDomUnits(leftRoot, innerLeftHtml);
  const innerRightExt = extractBlockDomUnits(rightRoot, innerRightHtml);
  const innerDiff = alignUnits(innerLeftExt.units, innerRightExt.units);
  assert.equal(innerDiff.hunks.length, 1);
  assert.equal(innerDiff.hunks[0].kind, "left-only");

  withHighlightDomEnv(
    registry => {
      const leftProtyle = buildPaintableProtyle([
        buildLiveCodeBlock(leftCodeID, "java", "int a = 1;\n\nreturn a;\n", 20, 120),
      ]);
      const leftPainter = new DiffPainter(leftProtyle, "left");
      leftPainter.paint(innerDiff, innerLeftExt.units);
      const leftVisual = inspectPaintedSide(leftProtyle, registry);

      // Row index 1 -> `36 + 1 * 22 = 58px`
      assert.equal(leftVisual.boxes.length, 1);
      assert.equal(leftVisual.boxes[0].top, "58px");
      assert.equal(leftVisual.boxes[0].height, "22px");
      assert.ok(leftVisual.boxes[0].borderInlineStart.includes("var(--b3-theme-error)"));
      assert.ok(leftVisual.boxes[0].backgroundColor.includes("15%"));
      leftPainter.dispose();
    },
    { enableLineRects: true, lineHeight: 22 },
  );
});

test("pure code-language change with inner blank line still retains whole-block weak fill when line rects are enabled", () => {
  const leftID = "20260601000002-codefmt";
  const rightID = "20260602000002-codefmt";
  const leftHtml = `<div data-node-id="${leftID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">ts</span></div><div class="hljs"><div contenteditable="true">const x = 1;\n\nconst y = 2;\n</div></div></div>`;
  const rightHtml = `<div data-node-id="${rightID}" data-type="NodeCodeBlock"><div class="protyle-action"><span class="protyle-action__language">js</span></div><div class="hljs"><div contenteditable="true">const x = 1;\n\nconst y = 2;\n</div></div></div>`;

  const leftExt = extractBlockDomUnits("20260601000000-rootlft", leftHtml);
  const rightExt = extractBlockDomUnits("20260602000000-rootrgt", rightHtml);
  const diff = alignUnits(leftExt.units, rightExt.units);

  withHighlightDomEnv(
    registry => {
      const rightProtyle = buildPaintableProtyle([
        buildLiveCodeBlock(rightID, "js", "const x = 1;\n\nconst y = 2;\n", 20, 120),
      ]);
      const rightPainter = new DiffPainter(rightProtyle, "right");
      rightPainter.paint(diff, rightExt.units);
      const rightVisual = inspectPaintedSide(rightProtyle, registry);

      assert.equal(rightVisual.boxes.length, 1);
      assert.equal(rightVisual.boxes[0].top, "20px");
      assert.ok(rightVisual.boxes[0].backgroundColor.includes("12%"));
      rightPainter.dispose();
    },
    { enableLineRects: true, lineHeight: 22 },
  );
});
