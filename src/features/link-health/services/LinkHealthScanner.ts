import { isAbortError } from "../../../core/feedback/UiFeedback.ts";
import { flushProtyleTransactions } from "../../../core/host/ProtyleAdapter.ts";
import type {
  BrokenReferenceItem,
  NotebookSummary,
  ScanRequest,
  ScanResult,
  WorkspaceNotebookNotice,
} from "../model/types.ts";
import { extractDocumentOrBlockReferences, parseHtmlRoot } from "../policy/dom.ts";
import { isValidBlockId } from "../policy/uri.ts";
import {
  appendNonInlineBrokenSqlRows,
  buildItemsFromExtractedDom,
} from "./scannerItemBuilder.ts";
import {
  checkBlocksExistMap,
  escapeSqlLiteral,
  fetchBlockDOMsBatch,
  listWorkspaceNotebooks,
  querySqlPaginated,
  resolveSingleDocBoxAndMeta,
  throwIfAborted,
  type ScannerKernel,
  type SqlRefRow,
} from "./scannerKernelIO.ts";
import { runTwoStageSqlAndKernelScan } from "./sqlWorkspaceScan.ts";

export type { ScannerKernel };

export class MissingTargetDocumentError extends Error {
  constructor() {
    super("No active document available for document-scoped link health check");
    this.name = "MissingTargetDocumentError";
  }
}

export class LinkHealthScanner {
  private readonly kernel: ScannerKernel;
  private readonly listOpenEditors: () => unknown[];

  constructor(options: { kernel: ScannerKernel; listOpenEditors?: () => unknown[] }) {
    this.kernel = options.kernel;
    this.listOpenEditors = options.listOpenEditors ?? (() => []);
  }

  listNotebooks(signal?: AbortSignal): Promise<{
    notebooks: NotebookSummary[];
    boxDocEnabled: boolean;
    notice: WorkspaceNotebookNotice;
  }> {
    return listWorkspaceNotebooks(this.kernel, signal);
  }

  async scan(request: ScanRequest, signal?: AbortSignal): Promise<ScanResult> {
    throwIfAborted(signal);
    for (const editor of this.listOpenEditors()) {
      await flushProtyleTransactions(editor).catch(() => undefined);
    }
    throwIfAborted(signal);

    const { notebooks, boxDocEnabled, notice } = await this.listNotebooks(signal);
    const openNotebooks = notebooks.filter(nb => !nb.closed);

    if (request.scope === "document") {
      if (!isValidBlockId(request.rootID)) {
        throw new MissingTargetDocumentError();
      }
      return this.scanSingleDocument(request.rootID, notebooks, openNotebooks, notice, signal);
    }

    if (request.scope === "notebook") {
      const selected =
        openNotebooks.find(nb => nb.id === request.notebookID) ?? openNotebooks[0];
      if (!selected) {
        return {
          scope: "notebook",
          targetNotebookID: request.notebookID,
          notebooks: openNotebooks,
          items: [],
          notice,
        };
      }
      const items = selected.encrypted
        ? await this.scanEncryptedNotebook(selected, boxDocEnabled, signal)
        : await runTwoStageSqlAndKernelScan(this.kernel, selected.id, openNotebooks, signal);
      return {
        scope: "notebook",
        targetNotebookID: selected.id,
        notebooks: openNotebooks,
        items,
        notice,
      };
    }

    const items = await runTwoStageSqlAndKernelScan(this.kernel, undefined, openNotebooks, signal);
    return {
      scope: "workspace",
      notebooks: openNotebooks,
      items,
      notice,
    };
  }

  private async scanSingleDocument(
    rootID: string,
    allNotebooks: readonly NotebookSummary[],
    openNotebooks: readonly NotebookSummary[],
    notice: WorkspaceNotebookNotice,
    signal?: AbortSignal,
  ): Promise<ScanResult> {
    const docMeta = await resolveSingleDocBoxAndMeta(
      this.kernel,
      this.listOpenEditors(),
      rootID,
      allNotebooks,
      signal,
    );
    const nb = allNotebooks.find(n => n.id === docMeta.boxID);

    const domRes = await this.kernel.post<{ id?: string; dom?: string }>(
      "/api/block/getBlockDOM",
      docMeta.boxID ? { id: rootID, notebook: docMeta.boxID } : { id: rootID },
      { signal },
    );
    const domHtml = typeof domRes.data?.dom === "string" ? domRes.data.dom : "";
    const extracted = domHtml
      ? extractDocumentOrBlockReferences(parseHtmlRoot(domHtml))
      : { inlineSpans: [], embeds: [] };

    let sqlNonInlineRefs: SqlRefRow[] = [];
    if (!nb?.encrypted) {
      await this.kernel.post("/api/sqlite/flushTransaction", {}, { signal });
      sqlNonInlineRefs = await querySqlPaginated<SqlRefRow>(
        this.kernel,
        `SELECT r.id, r.block_id, r.root_id, r.box, r.path, r.def_block_id, r.content, r.markdown, r.type ` +
          `FROM refs r WHERE r.root_id = '${escapeSqlLiteral(rootID)}' AND r.type IN ('query_embed', 'av') ` +
          `AND NOT EXISTS (SELECT 1 FROM blocks d WHERE d.id = r.def_block_id) ORDER BY r.block_id, r.id`,
        signal,
      );
    }

    const candidateIDs = new Set<string>();
    for (const span of extracted.inlineSpans) {
      if (isValidBlockId(span.targetID)) candidateIDs.add(span.targetID);
    }
    for (const embed of extracted.embeds) {
      if (isValidBlockId(embed.targetID)) candidateIDs.add(embed.targetID);
    }
    for (const row of sqlNonInlineRefs) {
      if (isValidBlockId(row.def_block_id)) candidateIDs.add(row.def_block_id);
      if (isValidBlockId(row.block_id)) candidateIDs.add(row.block_id);
    }

    const existsMap = await checkBlocksExistMap(this.kernel, candidateIDs, signal);
    const items = buildItemsFromExtractedDom(
      extracted.inlineSpans,
      extracted.embeds,
      docMeta,
      rootID,
      existsMap,
    );
    appendNonInlineBrokenSqlRows(
      items,
      sqlNonInlineRefs,
      existsMap,
      () => ({ rootID, meta: docMeta }),
      true,
    );

    return {
      scope: "document",
      targetRootID: rootID,
      targetDocTitle: docMeta.title,
      notebooks: openNotebooks,
      items,
      notice,
    };
  }

  private async scanEncryptedNotebook(
    notebook: NotebookSummary,
    globalBoxDocEnabled: boolean,
    signal?: AbortSignal,
  ): Promise<BrokenReferenceItem[]> {
    if (!notebook.unlocked) return [];
    const docs: Array<{ id: string; name: string; hpath: string }> = [];
    const queue: Array<{ path: string; hpathPrefix: string }> = [{ path: "/", hpathPrefix: "" }];
    const visited = new Set<string>();

    while (queue.length > 0) {
      throwIfAborted(signal);
      const current = queue.shift()!;
      if (visited.has(current.path)) continue;
      visited.add(current.path);

      const listRes = await this.kernel.post<{
        files?: Array<{ id?: string; path?: string; name?: string; subFileCount?: number }>;
      }>(
        "/api/filetree/listDocsByPath",
        {
          notebook: notebook.id,
          path: current.path,
          showHidden: true,
          ignoreMaxListHint: true,
          maxListCount: 10_000,
        },
        { signal },
      );

      for (const file of Array.isArray(listRes.data?.files) ? listRes.data!.files : []) {
        if (!file?.id || !file?.path) continue;
        const rawName = (file.name || file.id).replace(/\.sy$/i, "");
        const hpath = `${current.hpathPrefix}/${rawName}`;
        docs.push({ id: file.id, name: rawName, hpath });
        if ((file.subFileCount ?? 0) > 0) {
          queue.push({ path: file.path, hpathPrefix: hpath });
        }
      }
    }

    if ((notebook.boxDocEnabled || globalBoxDocEnabled) && !docs.some(d => d.id === notebook.id)) {
      try {
        const info = await this.kernel.post<{ rootID?: string; rootTitle?: string }>(
          "/api/block/getBlockInfo",
          { id: notebook.id, notebook: notebook.id },
          { signal },
        );
        if (info.data?.rootID === notebook.id) {
          const title = info.data.rootTitle || notebook.name;
          docs.unshift({ id: notebook.id, name: title, hpath: `/${title}` });
        }
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) throw error;
      }
    }

    if (docs.length === 0) return [];
    const docDoms = await fetchBlockDOMsBatch(
      this.kernel,
      docs.map(d => d.id),
      notebook.id,
      signal,
    );

    const perDocExtracted = new Map<
      string,
      { doc: { id: string; name: string; hpath: string }; extracted: ReturnType<typeof extractDocumentOrBlockReferences> }
    >();
    const candidateIDs = new Set<string>();

    for (const doc of docs) {
      const dom = docDoms.get(doc.id);
      if (!dom) continue;
      const extracted = extractDocumentOrBlockReferences(parseHtmlRoot(dom));
      perDocExtracted.set(doc.id, { doc, extracted });
      for (const span of extracted.inlineSpans) {
        if (isValidBlockId(span.targetID)) candidateIDs.add(span.targetID);
      }
      for (const embed of extracted.embeds) {
        if (isValidBlockId(embed.targetID)) candidateIDs.add(embed.targetID);
      }
    }

    const existsMap = await checkBlocksExistMap(this.kernel, candidateIDs, signal);
    const items: BrokenReferenceItem[] = [];

    for (const { doc, extracted } of perDocExtracted.values()) {
      items.push(
        ...buildItemsFromExtractedDom(
          extracted.inlineSpans,
          extracted.embeds,
          { boxID: notebook.id, title: doc.name, hpath: doc.hpath },
          doc.id,
          existsMap,
        ),
      );
    }

    return items;
  }
}
