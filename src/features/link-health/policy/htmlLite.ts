export interface DomNodeLike {
  readonly nodeType: number;
  textContent: string | null;
  parentElement: DomElementLike | null;
}

export interface DomElementLike extends DomNodeLike {
  readonly tagName: string;
  readonly childNodes: ArrayLike<DomNodeLike>;
  readonly outerHTML: string;
  readonly ownerDocument?: { createTextNode(data: string): DomNodeLike } | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  hasAttribute?(name: string): boolean;
  replaceWith?(...nodes: any[]): void;
  replaceChild?(newChild: any, oldChild: any): any;
  closest?(selector: string): DomElementLike | null;
  querySelector?(selector: string): DomElementLike | null;
  querySelectorAll?(selector: string): ArrayLike<DomElementLike>;
}

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

function decodeHtml(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, "\u00a0")
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&amp;/g, "&");
}

function encodeHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function encodeHtmlAttr(value: string): string {
  return encodeHtmlText(value).replace(/"/g, "&quot;");
}

export class LiteText implements DomNodeLike {
  readonly nodeType = 3;
  parentElement: LiteElement | null = null;
  textContent: string;
  constructor(text: string) {
    this.textContent = text;
  }
}

class LiteElement implements DomElementLike {
  readonly nodeType = 1;
  readonly tagName: string;
  parentElement: LiteElement | null = null;
  readonly childrenList: Array<LiteElement | LiteText> = [];
  private readonly attrs: Map<string, string>;
  readonly ownerDocument = {
    createTextNode: (data: string) => new LiteText(data),
  };

  constructor(tagName: string, attrs?: Map<string, string>) {
    this.tagName = tagName.toUpperCase();
    this.attrs = attrs ? new Map(attrs) : new Map();
  }

  get childNodes(): ArrayLike<DomNodeLike> {
    return this.childrenList;
  }

  get textContent(): string {
    return this.childrenList.map(child => child.textContent ?? "").join("");
  }

  set textContent(value: string | null) {
    for (const child of this.childrenList) child.parentElement = null;
    this.childrenList.length = 0;
    if (value) {
      this.append(new LiteText(value));
    }
  }

  append(node: LiteElement | LiteText): void {
    node.parentElement = this;
    this.childrenList.push(node);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name.toLowerCase(), String(value));
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name.toLowerCase());
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name.toLowerCase());
  }

  replaceChild(newChild: LiteElement | LiteText, oldChild: LiteElement | LiteText): LiteElement | LiteText {
    const idx = this.childrenList.indexOf(oldChild);
    if (idx >= 0) {
      oldChild.parentElement = null;
      newChild.parentElement = this;
      this.childrenList[idx] = newChild;
    }
    return oldChild;
  }

  replaceWith(node: LiteElement | LiteText): void {
    this.parentElement?.replaceChild(node, this);
  }

  private matchesPart(part: string): boolean {
    const trimmed = part.trim();
    if (!trimmed) return false;
    if (/^[a-zA-Z0-9-]+$/.test(trimmed)) {
      return this.tagName === trimmed.toUpperCase();
    }
    if (trimmed.startsWith(".")) {
      const classes = (this.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
      return classes.includes(trimmed.slice(1));
    }
    const attrExact = /^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/.exec(trimmed);
    if (attrExact) {
      return this.getAttribute(attrExact[1]!) === attrExact[2]!;
    }
    const attrWord = /^\[([a-zA-Z0-9_-]+)~="([^"]*)"\]$/.exec(trimmed);
    if (attrWord) {
      const tokens = (this.getAttribute(attrWord[1]!) ?? "").split(/\s+/).filter(Boolean);
      return tokens.includes(attrWord[2]!);
    }
    const attrBare = /^\[([a-zA-Z0-9_-]+)\]$/.exec(trimmed);
    if (attrBare) {
      return this.hasAttribute(attrBare[1]!);
    }
    const compound = /^([a-zA-Z0-9-]+)?((?:\[[^\]]+\])+)$/.exec(trimmed);
    if (compound) {
      if (compound[1] && this.tagName !== compound[1].toUpperCase()) return false;
      const clauses = compound[2]!.match(/\[[^\]]+\]/g) ?? [];
      return clauses.every(clause => this.matchesPart(clause));
    }
    return false;
  }

  matchesSelector(selector: string): boolean {
    return selector.split(",").some(part => this.matchesPart(part));
  }

  closest(selector: string): DomElementLike | null {
    let cur: LiteElement | null = this;
    while (cur) {
      if (cur.matchesSelector(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): DomElementLike[] {
    const out: DomElementLike[] = [];
    const visit = (node: LiteElement) => {
      for (const child of node.childrenList) {
        if (child.nodeType === 1) {
          const el = child as LiteElement;
          if (el.matchesSelector(selector)) out.push(el);
          visit(el);
        }
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): DomElementLike | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  get innerHTML(): string {
    return this.childrenList
      .map(child => (child.nodeType === 3 ? encodeHtmlText(child.textContent ?? "") : (child as LiteElement).outerHTML))
      .join("");
  }

  get outerHTML(): string {
    const lower = this.tagName.toLowerCase();
    const attrStr = [...this.attrs.entries()].map(([k, v]) => ` ${k}="${encodeHtmlAttr(v)}"`).join("");
    if (VOID_TAGS.has(lower)) {
      return `<${lower}${attrStr}>`;
    }
    return `<${lower}${attrStr}>${this.innerHTML}</${lower}>`;
  }
}

export function parseHtmlRoot(html: string): DomElementLike {
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(html, "text/html");
    return doc.body as unknown as DomElementLike;
  }
  const root = new LiteElement("BODY");
  const stack: LiteElement[] = [root];
  const tagRe = /<!--[\s\S]*?-->|<\/?([a-zA-Z0-9:-]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=>]+))?)*)\s*\/?>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(html)) !== null) {
    if (match.index > lastIndex) {
      const text = decodeHtml(html.slice(lastIndex, match.index));
      if (text) stack[stack.length - 1]!.append(new LiteText(text));
    }
    lastIndex = tagRe.lastIndex;
    const token = match[0];
    if (token.startsWith("<!--")) continue;
    const rawName = match[1]!;
    const upper = rawName.toUpperCase();
    const lower = rawName.toLowerCase();
    if (token.startsWith("</")) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i]!.tagName === upper) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const attrs = new Map<string, string>();
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=>]+)))?/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRe.exec(match[2] ?? "")) !== null) {
      attrs.set(attrMatch[1]!.toLowerCase(), decodeHtml(attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? ""));
    }
    const el = new LiteElement(upper, attrs);
    stack[stack.length - 1]!.append(el);
    if (!token.endsWith("/>") && !VOID_TAGS.has(lower)) {
      stack.push(el);
    }
  }
  if (lastIndex < html.length) {
    const rest = decodeHtml(html.slice(lastIndex));
    if (rest) stack[stack.length - 1]!.append(new LiteText(rest));
  }
  return root;
}
