# OmniKit · 引用健康检查技术设计文档 (Link Health DESIGN)

> **定位**：定义 `src/features/link-health/` 的模块职责划分、URI 与复合 `NodeTextMark` DOM 解析、两阶段混合扫描流水线、双路径安全纯文本改写器及侧边栏联动时序  
> **上游文档**：[PRD.md](PRD.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [CORE-PRD.md](../../CORE-PRD.md)

---

## 1. 模块目录结构与职责边界

```text
src/features/link-health/
├── registration.ts                     # defineFeature 注册项，声明 ID "link-health"、全端支持、settingsView 与 dockView
├── LinkHealthFeature.ts                # BaseFeature 子类，注册 topbar / doc-title / doc-tree 菜单并协调 Dock 激活或无 Dock 小窗弹窗回退
├── model/
│   ├── settings.ts                     # LinkHealthConfig 类型、默认值与 StoreCodec 校验器
│   └── types.ts                        # 扫描范围、五类失效引用模型、扫描结果、改写结果与协调器事件契约
├── policy/
│   ├── uri.ts                          # 思源 22 位块 ID 校验、siyuan:// URI 解析与查询嵌入单块 ID 提取纯函数
│   ├── htmlLite.ts                     # 轻量/原生 DOMParser 双兼容块 HTML DOM 树节点与解析器
│   ├── dom.ts                          # 行内引用提取、语义前导标记剥离、多标记 span 安全解包与转换后序号重排纯函数
│   └── report.ts                       # 按文档分组的结构化 Markdown 巡检报告生成器
├── services/
│   ├── LinkHealthCoordinator.ts        # 特性内菜单触发与巡检视图之间的扫描请求/状态协调存储
│   ├── scannerKernelIO.ts              # 笔记本枚举、SQL 分页查询、块存在性/DOM 批量拉取与文档元数据解析 IO 辅助函数
│   ├── scannerItemBuilder.ts           # DOM 提取结果与非行内 SQL 候选行转失效引用条目的纯数据组装器
│   ├── sqlWorkspaceScan.ts             # 工作区与常规笔记本两阶段 SQL 预筛 + 内核实时复核流水线
│   ├── LinkHealthScanner.ts            # 扫描主协调器（冲刷打开编辑器事务，分发单文档、加密笔记本与全库扫描）
│   ├── unlinkerDomMatcher.ts           # 打开编辑器真实块定位、目标与内核降级 span 匹配及祖先/后代块合并纯辅助模块
│   └── PlainTextUnlinker.ts            # 基于 withBlockWriteLease 的前台批量 Protyle 事务 + 后台 updateBlock 双路径安全解包器
└── ui/
    ├── LinkHealthSettingsPanel.svelte  # Svelte 5 设置卡片，实现 DraftParticipant 协议管理 defaultScope
    ├── LinkHealthDialogs.ts            # 批量转换二次确认弹窗、剪贴板回退文本框弹窗与无 Dock 窗口巡检面板回退弹窗（绑定作用域自动清理）
    ├── linkHealthViewHelpers.ts        # 当前活跃文档解析、跨端块定位跳转、分类过滤与通知/范围文案格式化辅助函数
    ├── LinkHealthHeaderControls.svelte # 巡检面板顶栏英雄卡片、扫描按钮、范围/笔记本选择器与状态提示条子组件
    ├── LinkHealthFilterBar.svelte      # 分类筛选胶囊栏与批量转纯文本/复制报告操作栏子组件
    ├── LinkHealthResultCard.svelte     # 单条失效引用结果卡片子组件（类型徽标、文档路径、定位跳转、单条转换）
    └── LinkHealthDock.svelte           # Svelte 5 统一巡检主视图（状态协调与扫描/改写/导出编排）
```

---

## 2. 数据结构与配置契约 (`model/`)

### 2.1 设置模型 (`model/settings.ts`)
```ts
export type LinkHealthScope = "document" | "notebook" | "workspace";

export interface LinkHealthConfig {
  defaultScope: LinkHealthScope;
}
```
- 默认值：`{ defaultScope: "workspace" }`，持久化于 `feature-link-health-settings.json`；
- `parseLinkHealthConfig` 严格校验纯对象与 `defaultScope` 取值集合（缺省时采用 `"workspace"`，非法类型或未知枚举值抛出校验错误以触发 `JsonStore` 恢复保护）。

### 2.2 失效引用与扫描结果模型 (`model/types.ts`)
```ts
export type BrokenReferenceKind =
  | "broken-ref"
  | "broken-link"
  | "malformed-link"
  | "broken-embed"
  | "broken-av-ref";

export type FilterCategory = "all" | "ref" | "link" | "embed-av";

export interface BrokenReferenceItem {
  readonly key: string;
  readonly kind: BrokenReferenceKind;
  readonly convertible: boolean;
  readonly boxID: string;
  readonly rootID: string;
  readonly docTitle: string;
  readonly docHPath: string;
  readonly blockID: string;
  /** 所属块内可转换同类行内标记（block-ref 或 siyuan:// a）的 0 基序号，仅 convertible 项使用 */
  readonly occurrenceIndex?: number;
  readonly targetID: string;
  readonly rawHref?: string;
  readonly anchorText: string;
  readonly displayAnchor: string;
}

export interface WorkspaceNotebookNotice {
  readonly closedCount: number;
  readonly encryptedCount: number;
}

export interface ScanResult {
  readonly scope: LinkHealthScope;
  readonly targetRootID?: string;
  readonly targetDocTitle?: string;
  readonly targetNotebookID?: string;
  readonly items: BrokenReferenceItem[];
  readonly notice: WorkspaceNotebookNotice;
}
```

---

## 3. 核心算法与宿主契约实现

### 3.1 `siyuan://` URI 与嵌入查询解析 (`policy/uri.ts`)
1. **块 ID 校验 (`isValidBlockId`)**：匹配思源标准 NodeID 正则 `/^\d{14}-[a-zA-Z0-9]{7}$/`；
2. **`siyuan://` 链接解析 (`parseSiyuanLink`)**：
   - 先检测原始 `data-href` 去除首尾空白前是否以 `/^\s*siyuan:\/\//i` 开头，非 `siyuan://` 协议链接返回 `{ isSiyuan: false }`（完全忽略 `http://`、`https://`、`mailto:`、`assets/` 等链接）；
   - 对 `siyuan://` 链接严格匹配 `/^siyuan:\/\/blocks\/(\d{14}-[a-zA-Z0-9]{7})(?:[?#][^\s]*)?$/`：
     - 匹配成功：返回 `{ isSiyuan: true, valid: true, targetID: match[1] }`；
     - 匹配失败（含前后或内部空白、多余路径段 `/child`、非法块 ID 或未知 host）：返回 `{ isSiyuan: true, valid: false }`（标记为 `malformed-link`）；
3. **查询嵌入单块 ID 提取 (`extractEmbedTargetBlockId`)**：
   - 针对单文档或已解锁加密笔记本直接解析 `[data-type="NodeBlockQueryEmbed"]` 块 DOM `data-content` 的场景，匹配标准单块嵌入查询 `/^\s*SELECT\s+\*\s+FROM\s+blocks\s+WHERE\s+id\s*=\s*['"](\d{14}-[a-zA-Z0-9]{7})['"]\s*;?\s*$/i`，与内核 `treenode.GetEmbedBlockRefID` 单块嵌入语义对齐。

### 3.2 行内引用 DOM 提取与复合标记解包 (`policy/dom.ts`)
1. **受保护区域、容器自有标题、富文本单元格与语义前导标记处理**：
   - 扫描块或整篇文档内 `span[data-type]` 时，同时满足以下规则：
     - 忽略 `.tabs-header` 页签栏 UI 控件内的元素；
     - `!isInsideProtectedContainer(span)`（排除 `PROTECTED_CONTAINER_SELECTOR`：代码块、嵌入块、属性视图、数学块、HTML 块、`pre`、`code` 等），且 `data-type` 按空白分词后的 token 集合不包含 `"code"`；
     - 通过 `span.closest("[data-node-id]")` 归属至最内层直接拥有者块（涵盖普通叶子块，以及拥有自有行内标题区的容器块如 `NodeCallout` 的 `.callout-title`、`NodeTabItem` 的 `.tab-item-title`）；当指定目标 `blockID` 解析或改写单块时，严格过滤 `span.closest("[data-node-id]") === targetBlockElement`，不跨层计入或触碰嵌套子块；
     - 位于富文本表格单元格预览容器 `[data-sy-table-cell-rich], .table__cell-rich` 内的失效引用与链接保留扫描展示与点击定位能力，标记为 `convertible: false`，不计入可转换项 `occurrenceIndex` 序号，也不参与纯文本解包匹配；
     - 读取与比对 `anchorText` 时统一剥离 Protyle 语义行内元素前导内部标记（`^[\u200b\u2060\ufeff]+`，对应 `inlineElementMarker.ts` 对 `code` / `kbd` / `tag` / `sup` / `sub` 注入的边界前缀）；
2. **复合 `NodeTextMark` 无损解包 (`unwrapReferenceSpan`)**：
   - 对照思源官方 `app/src/protyle/toolbar/util.ts` 与 `app/src/protyle/util/inlineElementMarker.ts` 行内标记契约：
   - 以剥离前导内部标记后的可见文本判定非空锚文本，为空时采用 `fallbackLabel`；
   - 从 `data-type` 空白分词列表中剔除目标标记（`"block-ref"` 或 `"a"`）：
     - **剩余 token 为空**：在原父节点处使用 `ownerDocument.createTextNode(resolvedText)` 原地替换该 `<span>`（前导内部标记已剥离）；
     - **存在剩余 token（例如 `"a strong"` → `"strong"` 或 `"a sup"` → `"sup"`）**：保留该 `<span>` 并执行 `span.setAttribute("data-type", remaining.join(" "))`；若剩余标记仍含语义行内标记（`kbd` / `tag` / `sup` / `sub`）则保留语义前导标记，若不含语义行内标记则剥离前导内部标记；按被移除的标记类型清理专属属性：
       - 移除 `"block-ref"` 时：`removeAttribute("data-id")`、`removeAttribute("data-subtype")`；
       - 移除 `"a"` 时：`removeAttribute("data-href")`、`removeAttribute("data-title")`；
3. **转换移除后的同块序号同步 (`removeConvertedItems`)**：
   - 当部分可转换项完成纯文本转换并从结果列表移除后，对同一 `(blockID, markType)` 分组内剩余的可转换项，按该组内已移除且原 `occurrenceIndex` 更小的项数递减其 `occurrenceIndex`，使同一块内连续逐条点击「转为纯文本」时始终与实时 DOM 序号对齐。

### 3.3 两阶段混合扫描流水线 (`services/LinkHealthScanner.ts`)

```mermaid
sequenceDiagram
    participant UI as LinkHealthDock / Menu
    participant Scanner as LinkHealthScanner
    participant Editors as Open Protyle Editors
    participant Kernel as SiYuan Kernel API

    UI->>Scanner: scan({ scope, rootID?, notebookID? }, signal)
    Scanner->>Editors: listEditorsSafe(getAllEditor) -> flushProtyleTransactions
    Scanner->>Kernel: POST /api/notebook/lsNotebooks
    alt scope === "document"
        Scanner->>Kernel: POST /api/block/getDocInfo (或 getBlockInfo) + /api/block/getBlockDOM { id: rootID, notebook }
        opt 所属笔记本非加密
            Scanner->>Kernel: POST /api/sqlite/flushTransaction + /api/query/sql (查询该 root_id 下 type='av' 的候选 refs)
        end
        Scanner->>Kernel: POST /api/block/checkBlocksExist { ids: candidateTargetIDs }
        Scanner-->>UI: 返回确认失效的文档内引用结果 + 工作区笔记本状态提示
    else scope === "notebook" (已解锁加密笔记本)
        Scanner->>Kernel: POST /api/filetree/listDocsByPath (BFS 遍历全部文档 + boxDoc 根块)
        Scanner->>Kernel: POST /api/block/getBlockDOMs { ids: docIDs, notebook: boxID }
        Scanner->>Kernel: POST /api/block/checkBlocksExist { ids: candidateTargetIDs }
        Scanner-->>UI: 返回该加密笔记本确认失效引用结果
    else scope === "workspace" 或普通已打开笔记本
        Scanner->>Kernel: POST /api/sqlite/flushTransaction
        Scanner->>Kernel: Stage 1A: POST /api/query/sql 分页查询 refs (NOT EXISTS in blocks)
        Scanner->>Kernel: Stage 1B: POST /api/query/sql 分页查询 spans (type 含 a 且 markdown 含 siyuan://)
        Scanner->>Kernel: Stage 2A: POST /api/block/checkBlocksExist 批量核验全部候选目标块 ID
        Scanner->>Kernel: Stage 2B: POST /api/block/getBlockDOMs 批量拉取候选行内源块实时 DOM
        Scanner->>Kernel: Stage 2C: 补充核验实时 DOM 中新发现的候选目标 ID + 批量解析所属文档标题/hpath
        Scanner-->>UI: 返回零误报失效引用列表 + 未打开/加密笔记本提示计数
    end
```

- **核验完备性细节**：
  1. Stage 1 SQL 分页步长设为 `512`，使用稳定排序与 `LIMIT / OFFSET` 循环拉取直至返回行数小于页长；
  2. Stage 2A 调用 `/api/block/checkBlocksExist`（每批最多 `200` 个合法格式 ID）对候选目标块做内核级实时存在性裁决；凡内核返回 `true` 的目标（包括刚写入尚未入 SQLite 索引的块、或位于当前已解锁加密笔记本内的目标块）全部剔除，杜绝假阳性；
  3. Stage 2B 对存在疑似失效行内引用或 `siyuan://` 链接的源块调用 `/api/block/getBlockDOMs`（每批 `50` 个块）解析真实 DOM，以实时 DOM 为唯一真相提取锚文本、出现序号并排除代码块/行内代码；若同一源块中同时存在未出现在 Stage 1 的其他 `block-ref` / `siyuan://` 目标 ID，追加一轮 `checkBlocksExist` 补齐核验；批量解析文档元数据的 `blocks` 查询显式携带 `LIMIT ${chunk.length}`，避免宿主默认 64 行截断；单文档范围 `resolveSingleDocBoxAndMeta` 在全部候选笔记本的 `getBlockInfo` 均失败时直接向上抛出真实异常；
  4. 对于 `query_embed` 与 `av` 候选行，额外通过 `checkBlocksExist` 确认源块 `block_id` 自身仍然存活（过滤 SQLite 尚未清理的已删源块残留索引）。

### 3.4 双路径安全纯文本改写器 (`services/PlainTextUnlinker.ts` & `services/unlinkerDomMatcher.ts`)
1. **按块聚合与有序块租约**：
   - 输入一个或多个 `BrokenReferenceItem`（自动过滤 `convertible === true` 项），按 `${boxID}/${blockID}` 分组；
   - 单块或同批合并的多块统一按字典序依次进入 `withBlockWriteLease(boxID, blockID, signal, ...)` 临界区，确保跨特性无死锁互斥；
2. **路径 A —— 前台打开编辑器批量事务路径**：
   - 在 `listEditorsSafe(getAllEditor)` 中查找 `wysiwyg` 已连接且包含目标块 `[data-node-id="${blockID}"]` 的编辑器实例，跳过位于嵌入查询预览容器（`.protyle-wysiwyg__embed` 或外层 `[data-type="NodeBlockQueryEmbed"]`）内的只读预览副本；
   - 若命中打开编辑器：
     - 调用 `isProtyleReadOnly(editor, blockElement)` 检查只读状态；若为只读，该组记为 `"readonly"` 跳过；
     - 若 `blockElement` 包含 `[data-sy-table-virtual-rows]`（大表格屏外虚拟行占位节点），跳过前台 DOM 路径并回落至路径 B 后台完整块 DOM 路径；
     - 提交事务前若 `protyle.element.inert === true`（宿主正处于上一笔引用移除异步预检态），按 `25ms` 间隔轮询等待至多 `2500ms`（响应 `signal` 立即中止）；
     - 对挂载于**同一**可编辑 Protyle 实例的所有目标块，先统一完成目标 `<span>` 匹配（无任何匹配项的块记为 `"conflict"`，改写前零 DOM 变更）；
     - 合并存在祖先/后代包含关系的嵌套挂载块（如 `NodeCallout` 与其 `.callout-content` 内的子块），仅提取最顶层互不重叠的 `Element[]`：当涉及多个块（或含祖先/后代合并）且宿主实例支持 `runner.updateBatchTransaction` 时，通过单次 `runner.updateBatchTransaction(topElements, cb)` 在回调内一并解包顶层块及合并后代块的全部匹配 `<span>`，生成单次宿主预检与单步 `Ctrl+Z` 撤销事务；仅单块非嵌套或无 `updateBatchTransaction` 时回退至 `runner.updateTransactionElement(blockElement, oldHTML)`；
3. **路径 B —— 后台内核 `updateBlock` 路径**：
   - 当目标块未挂载于任何打开编辑器（或挂载块含大表格虚拟行）时：
     - 调用 `POST /api/block/getBlockInfo` 核验 `rootID`（及已知 `boxID`）未发生漂移；
     - 调用 `POST /api/attr/batchGetBlockAttrs` 核验文档与块均未设置 `custom-sy-readonly === "true"`；
     - 调用 `POST /api/block/getBlockDOM` 读取最新块 DOM，定位目标块 `[data-node-id="${blockID}"]` 并执行 `isProtyleReadOnly(undefined, parsedBlock)` 二次只读检查；
     - **容器与后代块单次合并写回**：若拉取的外层容器块 DOM 内包含当前批次其他待处理后台分组的后代块 `[data-node-id]`，在获取后代块写租约并核验只读属性后，直接在外层容器 `parsedBlock` 内一并匹配并解包后代块的目标项，在单次 `updateBlock` 调用中原子提交并标记后代分组已完成；
     - **内核自动降级 `block-ref` 兼容匹配**：当匹配 `broken-ref` 目标未命中原 `<span data-type="block-ref" data-id="...">` 时（因思源内核 `degradeCrossBoundaryBlockRefs` 在前序同块或父块写回时已原地剥离失效 `block-ref`），继续在该块直接拥有的可转换 `<span>` 中匹配：若命中无 `data-id`/`data-href` 且归一化去空白文本一致的 `<span data-type="">` 空标记节点则将其解包为纯文本并写回；若块内已无 `data-id="${targetID}"` 且命中不含 `block-ref`/`a` 的复合保留样式节点（如 `<span data-type="strong">`）且归一化去空白文本一致，则直接判定为已完成转换（`"converted"`）；
     - 存在 DOM 解包变更时剥离 `parent-heading` 渲染态属性后调用 `POST /api/block/updateBlock`（`{ dataType: "dom", data: serializedDOM, id: blockID }`）；捕获 `KernelRequestError` 且 `getKernelOutcome(error) === "unknown"` 时整组标记为 `"unknown"` 并严禁自动重试。

### 3.5 程序化 Dock 激活、无 Dock 窗口回退与菜单协调 (`registerDock.ts`, `LinkHealthFeature.ts` & `LinkHealthCoordinator.ts`)
1. **Core 侧 `registerDock.ts` 契约**：
   - `DockHandle.activate(viewId: string): boolean` 将内部 `selectedID` 设为 `viewId`、触发 `render()` 并按前端平台展开宿主侧边栏（存在宿主侧边栏并成功展开时返回 `true`，在 `desktop-window` 独立小窗等无侧边栏窗口中返回 `false`）：
     - 桌面布局端：计算宿主 Dock 类型键 `dockType = `${plugin.name}${options.type}``，从 `window.siyuan?.layout` 的 `leftDock` / `rightDock` / `bottomDock` 中查找 `dock?.data?.[dockType]` 所属侧栏，调用 `dock.toggleModel?.(dockType, true, false)`，并在 `dock.isFloating?.()` 为真时调用 `dock.showDock?.()`；
     - 移动端：定位 `[data-type="sidebar-${dockType}-tab"]` 所在的 `.side-panel`，收起另一侧抽屉，在 `.side-mask` 存在时移除 `fn__none` 并通过 `++window.siyuan.zIndex` 依次提升 `.side-mask` 与目标 `.side-panel` 的 `zIndex`，展开当前抽屉（`style.transform = "translateX(0px)"`）并向顶栏容器派发 `CustomEvent("click", { detail: dockType })`；
   - `OmniKitPlugin` 在构造 `featureContext` 时注入 `activateDockView: viewId => this.dock?.activate(viewId) ?? false`；
2. **特性内协调器与无 Dock 窗口弹窗回退 (`LinkHealthCoordinator.ts` & `LinkHealthFeature.ts`)**：
   - 维护最近一次外部触发请求 `{ requestId, scope, rootID?, notebookID? }` 与订阅监听器；
   - 菜单点击后先写入待执行扫描请求，再调用 `context.activateDockView?.("link-health")`：
     - 若宿主存在 Dock（返回 `true`）：未挂载时由宿主展开侧边栏触发 `init()` 挂载 `LinkHealthDock.svelte` 并在 `onMount` 消费待执行请求；已挂载时由订阅回调取消上一轮 `AbortController` 并启动新扫描；
     - 若当前窗口无宿主 Dock（返回 `false`，如 `desktop-window` 独立文档小窗）：`LinkHealthFeature` 打开托管于 `FeatureScope` 的思源 `Dialog` 挂载 `LinkHealthDock.svelte`（若该回退弹窗已处于打开态则直接复用既有实例，由组件内订阅回调响应最新扫描请求）。
