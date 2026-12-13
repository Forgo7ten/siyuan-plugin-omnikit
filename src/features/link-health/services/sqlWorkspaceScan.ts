import type { BrokenReferenceItem, NotebookSummary } from "../model/types.ts";
import { extractDocumentOrBlockReferences, parseHtmlRoot } from "../policy/dom.ts";
import { isValidBlockId, parseSiyuanLink } from "../policy/uri.ts";
import {
  appendNonInlineBrokenSqlRows,
  buildItemsFromExtractedDom,
  extractSingleMarkdownSiyuanHref,
} from "./scannerItemBuilder.ts";
import {
  checkBlocksExistMap,
  escapeSqlLiteral,
  fetchBlockDOMsBatch,
  querySqlPaginated,
  resolveDocumentMetadata,
  type ScannerKernel,
  type SqlRefRow,
  type SqlSpanRow,
} from "./scannerKernelIO.ts";

export async function runTwoStageSqlAndKernelScan(
  kernel: ScannerKernel,
  filterBoxID: string | undefined,
  openNotebooks: readonly NotebookSummary[],
  signal?: AbortSignal,
): Promise<BrokenReferenceItem[]> {
  await kernel.post("/api/sqlite/flushTransaction", {}, { signal });

  const refBoxWhere = filterBoxID ? ` AND r.box = '${escapeSqlLiteral(filterBoxID)}'` : "";
  const spanBoxWhere = filterBoxID ? ` AND s.box = '${escapeSqlLiteral(filterBoxID)}'` : "";

  const [refRows, spanRows] = await Promise.all([
    querySqlPaginated<SqlRefRow>(
      kernel,
      `SELECT r.id, r.block_id, r.root_id, r.box, r.path, r.def_block_id, r.content, r.markdown, r.type ` +
        `FROM refs r WHERE NOT EXISTS (SELECT 1 FROM blocks d WHERE d.id = r.def_block_id)${refBoxWhere} ` +
        `ORDER BY r.root_id, r.block_id, r.id`,
      signal,
    ),
    querySqlPaginated<SqlSpanRow>(
      kernel,
      `SELECT s.id, s.block_id, s.root_id, s.box, s.path, s.content, s.markdown, s.type ` +
        `FROM spans s WHERE (' ' || s.type || ' ') LIKE '% a %' ` +
        `AND (' ' || s.type || ' ') NOT LIKE '% code %' ` +
        `AND LOWER(s.markdown) LIKE '%siyuan://%'${spanBoxWhere} ` +
        `ORDER BY s.root_id, s.block_id, s.id`,
      signal,
    ),
  ]);

  const openBoxSet = new Set(openNotebooks.map(nb => nb.id));
  const isAllowedBox = (box?: string): boolean => !box || openBoxSet.size === 0 || openBoxSet.has(box);

  const stage1TargetIDs = new Set<string>();
  for (const row of refRows) {
    if (!isAllowedBox(row.box)) continue;
    if (isValidBlockId(row.def_block_id)) stage1TargetIDs.add(row.def_block_id);
    if ((row.type === "query_embed" || row.type === "av") && isValidBlockId(row.block_id)) {
      stage1TargetIDs.add(row.block_id);
    }
  }

  const preParsedSpans: Array<{ row: SqlSpanRow; unambiguousValidTargetID?: string }> = [];
  for (const row of spanRows) {
    if (!isAllowedBox(row.box)) continue;
    const singleHref = extractSingleMarkdownSiyuanHref(row.markdown ?? "");
    if (singleHref) {
      const parsed = parseSiyuanLink(singleHref);
      if (parsed.isSiyuan && parsed.valid) {
        stage1TargetIDs.add(parsed.targetID);
        preParsedSpans.push({ row, unambiguousValidTargetID: parsed.targetID });
        continue;
      }
    }
    preParsedSpans.push({ row });
  }

  const existsMap = await checkBlocksExistMap(kernel, stage1TargetIDs, signal);

  const candidateInlineBlocks = new Map<string, { boxID: string; rootID: string }>();
  const fallbackBoxByRoot = new Map<string, string>();
  const nonInlineBrokenRows: SqlRefRow[] = [];

  for (const row of refRows) {
    if (!isAllowedBox(row.box)) continue;
    const blockID = row.block_id ?? "";
    const rootID = row.root_id ?? "";
    const boxID = row.box ?? "";
    const defID = row.def_block_id ?? "";
    if (!blockID || !rootID || !defID) continue;
    if (isValidBlockId(defID) && existsMap.get(defID) === true) continue;

    if (boxID) fallbackBoxByRoot.set(rootID, boxID);
    if (row.type === "query_embed" || row.type === "av") {
      if (isValidBlockId(blockID) && existsMap.get(blockID) === false) continue;
      nonInlineBrokenRows.push(row);
    } else {
      candidateInlineBlocks.set(blockID, { boxID, rootID });
    }
  }

  for (const { row, unambiguousValidTargetID } of preParsedSpans) {
    if (unambiguousValidTargetID && existsMap.get(unambiguousValidTargetID) === true) {
      continue;
    }
    const blockID = row.block_id ?? "";
    const rootID = row.root_id ?? "";
    const boxID = row.box ?? "";
    if (!blockID || !rootID) continue;
    if (boxID) fallbackBoxByRoot.set(rootID, boxID);
    candidateInlineBlocks.set(blockID, { boxID, rootID });
  }

  const candidateBlockIDs = [...candidateInlineBlocks.keys()];
  const blockDoms =
    candidateBlockIDs.length > 0
      ? await fetchBlockDOMsBatch(kernel, candidateBlockIDs, undefined, signal)
      : new Map<string, string>();

  const perBlockExtracted = new Map<
    string,
    {
      boxID: string;
      rootID: string;
      extracted: ReturnType<typeof extractDocumentOrBlockReferences>;
    }
  >();
  const supplementalTargetIDs = new Set<string>();

  for (const [blockID, owner] of candidateInlineBlocks) {
    const dom = blockDoms.get(blockID);
    if (!dom) continue;
    const extracted = extractDocumentOrBlockReferences(parseHtmlRoot(dom), blockID);
    perBlockExtracted.set(blockID, { ...owner, extracted });
    for (const span of extracted.inlineSpans) {
      if (isValidBlockId(span.targetID) && !existsMap.has(span.targetID)) {
        supplementalTargetIDs.add(span.targetID);
      }
    }
  }

  if (supplementalTargetIDs.size > 0) {
    await checkBlocksExistMap(kernel, supplementalTargetIDs, signal, existsMap);
  }

  const affectedRootIDs = new Set<string>();
  for (const row of nonInlineBrokenRows) {
    if (row.root_id) affectedRootIDs.add(row.root_id);
  }
  for (const { rootID } of perBlockExtracted.values()) {
    affectedRootIDs.add(rootID);
  }
  const docMetaMap = await resolveDocumentMetadata(
    kernel,
    [...affectedRootIDs],
    fallbackBoxByRoot,
    signal,
  );

  const items: BrokenReferenceItem[] = [];
  for (const [, { boxID, rootID, extracted }] of perBlockExtracted) {
    const meta = docMetaMap.get(rootID) ?? { boxID, title: rootID, hpath: `/${rootID}` };
    items.push(
      ...buildItemsFromExtractedDom(
        extracted.inlineSpans,
        [],
        { boxID: meta.boxID || boxID, title: meta.title, hpath: meta.hpath },
        rootID,
        existsMap,
      ),
    );
  }

  appendNonInlineBrokenSqlRows(items, nonInlineBrokenRows, existsMap, row => {
    const rootID = row.root_id!;
    const meta = docMetaMap.get(rootID) ?? {
      boxID: row.box ?? "",
      title: rootID,
      hpath: `/${rootID}`,
    };
    return { rootID, meta };
  });

  return items;
}
