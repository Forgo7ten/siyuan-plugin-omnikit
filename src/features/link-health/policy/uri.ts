const SIYUAN_BLOCK_ID_RE = /^\d{14}-[a-zA-Z0-9]{7}$/;
const SIYUAN_SCHEME_PREFIX_RE = /^\s*siyuan:\/\//i;
const SIYUAN_BLOCK_URI_RE = /^siyuan:\/\/blocks\/(\d{14}-[a-zA-Z0-9]{7})(?:[?#][^\s]*)?$/;
const SINGLE_BLOCK_EMBED_SQL_RE =
  /^\s*SELECT\s+\*\s+FROM\s+blocks\s+WHERE\s+id\s*=\s*['"](\d{14}-[a-zA-Z0-9]{7})['"]\s*;?\s*$/i;

export type ParsedSiyuanLink =
  | { readonly isSiyuan: false }
  | { readonly isSiyuan: true; readonly valid: true; readonly targetID: string }
  | { readonly isSiyuan: true; readonly valid: false };

export function isValidBlockId(value: string | null | undefined): value is string {
  return typeof value === "string" && SIYUAN_BLOCK_ID_RE.test(value);
}

export function parseSiyuanLink(href: string | null | undefined): ParsedSiyuanLink {
  if (typeof href !== "string" || !SIYUAN_SCHEME_PREFIX_RE.test(href)) {
    return { isSiyuan: false };
  }
  const match = SIYUAN_BLOCK_URI_RE.exec(href);
  if (!match) {
    return { isSiyuan: true, valid: false };
  }
  return {
    isSiyuan: true,
    valid: true,
    targetID: match[1]!,
  };
}

export function extractEmbedTargetBlockId(stmt: string | null | undefined): string | undefined {
  if (typeof stmt !== "string") return undefined;
  const decoded = stmt
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
  return SINGLE_BLOCK_EMBED_SQL_RE.exec(decoded)?.[1];
}
