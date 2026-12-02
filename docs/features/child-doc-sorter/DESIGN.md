# OmniKit · 子文档排序与归集技术设计文档 (Child Doc Sorter DESIGN)

> **版本**：v1.0
> **状态**：正式设计（Approved）
> **对应需求规范**：[PRD.md](PRD.md)
> **适用目录**：`src/features/child-doc-sorter/` & `src/core/feedback/MenuRegistry.ts`

---

## 1. 模块分层与目录结构

`child-doc-sorter` 采用深模块分层设计，遵循 OmniKit 微内核单向依赖边界，不引入任何跨 Feature 引用，也不破坏 Core `JsonStore` 私有封装：

```text
src/features/child-doc-sorter/
├── ChildDocSorterFeature.ts              # 继承 BaseFeature，统筹生命周期、编辑器刷盘与依赖装配
├── registration.ts                       # defineFeature 声明元数据、settingsView 与惰性 reloadData 钩子
├── policy/
│   ├── settings.ts                       # ChildDocSorterConfig 类型、默认值与严格 StoreCodec 校验器
│   └── menuGate.ts                       # 块标菜单智能展示门禁与受保护块排除纯函数
├── store/
│   └── AutoSortRuleStore.ts              # 独立业务数据存储 (feature-child-doc-sorter-rules.json) 与 O(1) 内存索引
├── services/
│   ├── BlockMetaResolver.ts              # 统一深模块：批量只读 SQL + checkBlocksExist 预筛 + 加密库并发 getBlockInfo 降级
│   ├── AttributeViewExtractor.ts         # 数据库全视图主键提取器（过滤 groupHidden !== 0 隐藏组与游离行）
│   ├── BlockReferenceExtractor.ts        # 原生 DOMParser + Node AST 树遍历，批量 getBlockDOMs 融合块引用与数据库展开
│   └── ChildDocOrganizerService.ts       # 核心编排与按文档互斥调度器：自底向上移入、boxDoc/加密边界兼容、直接子文档排序与 effectiveSortMode 协调
├── actions/
│   ├── menuContributions.ts              # 文档标题、顶栏、文档树单选与块标菜单声明模块
│   └── outcomeNotice.ts                  # 手动操作精确通知文案生成器（区分移动、仅排序未命中、跨库受限等）
├── runtime/
│   └── AutoSortWatcher.ts                # ws-main 精准分流 + 编辑器 .av[data-av-id] 重绘监听 + 只读冷启动预热 + 500ms 防抖调度
└── ui/
    ├── ChildDocSorterSettingsPanel.svelte # Svelte 5 偏好草稿卡片（接入 DraftParticipant）
    └── AutoSortRulesSection.svelte        # 自动绑定规则管理子组件（增量缓存与子块可读摘要展示）
```

### 1.1 Core 层最小通用扩展
1. **声明式子菜单 (`src/core/feedback/MenuRegistry.ts`)**：
   - `OmniMenuItem` 通过可辨识联合区分叶子动作项（`OmniMenuActionItem`，含可选 `checked` 与 `run`）与子菜单组项（`OmniMenuSubmenuItem`，含 `submenu: readonly OmniMenuItem[]`，禁止同时携带 `run` 或 `checked`）；
   - `location !== "topbar"` 时仅对顶层菜单项自动补齐 `[OmniKit] ` 前缀，子菜单内部条目保持简洁，且叶子项点击统一核验 `entry.scope.active && isFeatureRunning(entry.owner)`。
2. **设置视图宿主上下文注入 (`SettingsManager.ts` / `FeatureRegistration.ts`)**：
   - `SettingsManager` 暴露只读 `plugin: Plugin` 引用，经 `SettingsRoot` -> `FeatureSettingsCard` 作为可选 `plugin?: Plugin` Prop 传给各特性的 `settingsView`，使主窗口与独立设置窗口（`body--settings`）均可按 `Plugin` 实例惰性访问业务数据存储，保持 `JsonStore` 内部封装不变。

---

## 2. 数据模型与持久化契约

### 2.1 功能配置 (`feature-child-doc-sorter-settings.json`)
```typescript
export type UnreferencedDocPosition = "bottom" | "top";

export interface ChildDocSorterConfig {
  schemaVersion: 1;
  unreferencedPosition: UnreferencedDocPosition;
  sameNotebookOnly: boolean;
  autoEnableCustomSortMode: boolean;
}
```

### 2.2 自动绑定业务存储 (`feature-child-doc-sorter-rules.json`)
```typescript
export type AutoSortTargetKind = "document" | "av" | "block";

export interface AutoSortRule {
  blockID: string;          // 思源标准块 ID (/^\d{14}-[a-zA-Z0-9]{7}$/)，唯一主键
  rootID: string;           // 最近确认所属的父文档根块 ID（targetKind === "document" 时恒等于 blockID）
  notebookID?: string;      // 最近确认所属的笔记本 ID，用于关闭/未解锁笔记本状态判读
  targetKind: AutoSortTargetKind;
  avID?: string;            // 当 targetKind === "av" 时记录关联的属性视图 ID
  updatedAt: number;        // 毫秒时间戳
}
```
- **惰性加载与 O(1) 内存索引**：通过 `WeakMap<Plugin, { store: AutoSortRuleStore; ready: Promise<void> }>` 按需在功能启用（`onEnable`）或打开设置面板时初始化；功能处于停用态且未打开设置时不读取磁盘；内部通过 `store.subscribe` 同步维护 `Map<string, AutoSortRule>`，令 `has()` / `get()` 为 O(1) 零拷贝读取。

---

## 3. 核心解析、提取与编排算法

### 3.1 统一块元数据与笔记本解析器 (`BlockMetaResolver.ts`)
收拢全模块对块身份、文档路径与可读摘要的查询逻辑，消除非文档块引用引发的 N+1 请求：
1. **按需存活预检（消除 SQLite 异步删除滞后）**：在设置面板规则状态查询与后台监听块存活核验（`verifyExistence: true`）场景下，先调用 1 次批量 `POST /api/block/checkBlocksExist` 对照思源内存块树过滤刚删除但尚未从 SQLite 异步移除的块 ID；
2. **分片只读 SQL 全类型查询**：按 64 条分片执行 `SELECT id, root_id, box, path, hpath, name, content, type FROM blocks WHERE id IN (...) LIMIT N`（**不加 `AND type = 'd'`**）；凡在 SQL 结果中出现的块（含普通段落 `p`、标题 `h`、列表 `l` 等）立即标记为已确认，直接跳过回退查询；
3. **批量判存预筛 + 受控并发降级（支持已解锁加密笔记本）**：对未出现在 SQLite 表中的剩余候选 ID（如加密笔记本内的文档/块或刚创建尚未完成异步索引的块），经批量 `/api/block/checkBlocksExist` 过滤已删除/未解锁 ID 后，以并发度 `4` 调用 `/api/block/getBlockInfo`（展示路径模式下按唯一 `rootID` 去重查询 `/api/filetree/getHPathByID`）；
4. **笔记本加密与可用性查询**：当涉及跨笔记本候选移动或设置面板路径与规则可用性格式化时，调用 1 次 `/api/notebook/lsNotebooks` 获取各笔记本 `{ id, name, closed, encrypted, unlocked }`，区分已确认删除的失效块与所属笔记本关闭/未解锁的暂不可用规则。

### 3.2 数据库全视图提取与 BlockDOM 树扫描 (`AttributeViewExtractor.ts` / `BlockReferenceExtractor.ts`)
1. **数据库主键提取**：
   - 调用 `/api/av/renderAttributeView`（`{ id: avID, blockID, page: 1, pageSize: 2147483647, createIfNotExist: false }`）；
   - 递归遍历 `view.groups` 时跳过 `typeof group.groupHidden === "number" && group.groupHidden !== 0` 的隐藏分组（保留 `groupFolded: true` 的折叠分组）；
   - 从 `rows[].cells[]`（表格、列表、日历）与 `cards[].values[]`（画廊、看板）中按序提取 `value.type === "block" && value.isDetached !== true` 的主键块 ID。
2. **BlockDOM 树遍历与批量拉取**：
   - 浏览器运行时优先使用原生 `DOMParser` 构建 DOM 树，Node 单测环境使用轻量无回溯 AST 解析器；深度优先遍历时直接跳过 `NodeCodeBlock`、`NodeMathBlock`、`NodeHTMLBlock`、`NodeBlockQueryEmbed`、`.protyle-wysiwyg__embed`、`.render-node` 等受保护子树，不受代码块内未闭合尖括号片段干扰；
   - 单文档与多块选区统一通过批量 `POST /api/block/getBlockDOMs`（`{ ids: chunk, notebook }`）读取持久化 DOM，确保加密笔记本正常返回内容；同轮操作共享 `avCache: Map<string, Promise<string[]>>`，且仅收集命中当前受限范围（`withinScope`）的 `scopedAvIDs` 回传给监听器。

### 3.3 编排服务与单文档串行互斥锁 (`ChildDocOrganizerService.ts`)

```mermaid
sequenceDiagram
    participant Caller as Menu (Manual) / AutoSortWatcher (Auto)
    participant Svc as ChildDocOrganizerService
    participant Protyle as Open Protyle Editors
    participant Kernel as SiYuan Kernel API

    Caller->>Svc: organizeDocument (shared per-doc mutex)
    opt 手动触发模式
        Svc->>Protyle: flushProtyleTransactions(matching open editors)
    end
    Svc->>Kernel: POST /api/sqlite/flushTransaction (单轮仅入口 1 次)
    Svc->>Kernel: BlockMetaResolver.resolveBlocksMeta([parentDocID])
    Svc->>Kernel: POST /api/block/getBlockDOMs { ids, notebook: parent.box }
    Svc->>Kernel: POST /api/av/renderAttributeView (共享 avCache 展开数据库)
    Svc->>Kernel: BlockMetaResolver.resolveBlocksMeta(candidateIDs)
    alt 允许移动外部文档 (move === true)
        Svc->>Svc: 排除自身、祖先、已有直接子文档、boxDoc 及跨加密孤岛项
        loop 按外部文档路径深度自底向上分轮 (先深层子文档后浅层父文档)
            Svc->>Kernel: POST /api/filetree/moveDocsByID { fromIDs: depthBatch, toID: parentDocID }
        end
    end
    Svc->>Kernel: POST /api/filetree/listDocsByPath { notebook, path: boxDoc ? "/" : parent.path, showHidden: true, maxListCount: 0 }
    Svc->>Svc: 提取 effectiveSortMode，按 unreferencedPosition 合成目标顺序并判定幂等性
    opt 顺序或排序权重变化
        Svc->>Kernel: POST /api/filetree/setSort { docSorts }
    end
    opt effectiveSortMode !== 6 且 autoEnableCustomSortMode === true
        alt 普通父文档
            Svc->>Kernel: POST /api/filetree/setDocSortMode { id: parentDocID, sortMode: 6 }
        else 笔记本文档 (boxDoc)
            Svc->>Kernel: POST /api/notebook/getNotebookConf & setNotebookConf (sortMode = 6)
        end
    end
    Svc-->>Caller: 返回 OrganizeSummary (含 movedCount, affectedCount, skippedCrossNotebookCount, customSortActive 等)
```

- **统一按父文档互斥队列**：`ChildDocOrganizerService` 内部维护 `inFlightByDoc: Map<string, Promise<unknown>>` 与 `pendingAutoCallbacks: Map<string, () => Promise<void>>`。手动调用发现目标文档正在执行时立即抛出类型化 `DocumentBusyError`；后台自动触发若遇同一文档正在执行（无论手动或自动），记录合并补跑槽位并在当前 Promise 结束后串行补跑一轮，空队列检测与释放锁在同一次同步轮次中原子完成。
- **笔记本文档（`boxDoc`）路径归一化**：当 `doc.id === doc.box` 时，`listDocsByPath` 的 `path` 参数归一化为 `"/"`，直接子文档路径匹配规则归一化为 `"/${childID}.sy"`；当 `boxDoc` 出现在其他父文档的候选引用列表中时，禁止移入以避免内核整批拒绝。

---

## 4. 块级自动移动并排序运行时 (`AutoSortWatcher.ts`)

### 4.1 细粒度索引与双通道变更捕获
1. **四维内存索引**：
   - `byBlockID: Map<string, AutoSortRule>`：匹配事务直接命中的绑定块（如切换数据库视图属性 `updateAttrs`、更新单个绑定块）；
   - `byRootID: Map<string, AutoSortRule[]>`：全量受管父文档索引（用于 `syncMergeResult`、`reloaddoc`、`reload`）；
   - `proseSensitiveRoots: Set<string>`：**仅收录包含 `"document"` 或 `"block"` 规则的父文档 ID**。`transactions` 的 `context.rootIDs` 与 `savedoc` 仅匹配该集合，从而确保仅绑定单个数据库块（`"av"`）时，用户在同文档普通段落打字零唤醒；
   - `byAvID: Map<string, AutoSortRule[]>` 与 `scopedAvToRoots: Map<string, Set<string>>`：匹配数据库事务 `op.avID` 及前端数据库重绘事件。
2. **编辑器数据库重绘监听（覆盖 `setAttrViewGroup` 等直连 REST 接口）**：
   - 通过 `getAllEditor()` 与 `loaded-protyle-static` / `loaded-protyle-dynamic` 事件，在存在活跃规则时对非轻量/非永久禁用编辑器（排除 `protyle.lite` 与 `disabled-forever="true"`）的 `.protyle-wysiwyg` 挂载 `MutationObserver`（`subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["data-render"]`），在 `destroy-protyle` 时断开观察器；
   - 在观察回调触发时实时执行 `ProtyleAdapter.isProtyleReadOnly` 拦截只读/锁定态编辑器（支持先只读打开文档后点击锁图标原地解锁编辑的场景，并兼容移动端可编辑态 `.protyle-wysiwyg[contenteditable="false"]`），同时排除查询嵌入块（`NodeBlockQueryEmbed` / `.protyle-wysiwyg__embed`）内的局部渲染；普通文字输入不触发属性观察回调；首次打开文档渲染数据库时 `oldValue === null` 自动忽略；仅当已渲染的 `.av[data-av-id]` 发生重绘（`data-render` 且 `oldValue === "true"`）且 `avID` 命中 `byAvID` / `scopedAvToRoots` 时，触发 `500ms` 防抖调度；同时在 `ws-main` 中忽略仅变更 `custom-sy-subdoc-sort-mode` 的 `updateAttrs` 操作以避免切换自定义排序模式自激重入。
3. **纯只读预热与挂载索引同步**：
   - `onEnable` 阶段及收到 `ws-main` `mount` / `databaseIndexCommit` 事件（覆盖解锁加密笔记本或打开已关闭笔记本后的异步 `indexBox` 完成时机）时，若仍存在未建立映射的 `"document"` / `"block"` 规则，仅使用只读 SQL（`type = 'av'`）与按需批量 `getBlockDOMs` 扫描提取受管范围内的 `data-av-id` 填充 `scopedAvToRoots`（手动局部块/单数据库操作不覆盖 `scopedAvToRoots`），不执行任何数据库全量渲染或文件树写入。

### 4.2 精准执行范围与跨文档迁移自愈
- 执行前通过 `BlockMetaResolver` 一次刷盘核验该 `rootID` 下所有规则块的存活与最新 `rootID`：已迁移至新父文档的子块自动更新 `AutoSortRuleStore` 并转发调度至新父文档；
- 按同父文档剩余有效规则动态选择最小开销提取范围：
  - 含 `"document"` 规则 -> `{ type: "document" }`；
  - 仅 1 条 `"av"` 规则 -> `{ type: "av", blockID, avID }`（免拉取父文档 DOM）；
  - 仅 1 条 `"block"` 规则 -> `{ type: "blocks", blockIDs: [blockID] }`（仅拉取该单块 DOM）；
  - 2 条及以上子块规则 -> `{ type: "restricted-doc-blocks", blockIDs }`（按父文档正文流顺序合并提取）。

---

## 5. 错误处理与测试矩阵

1. **类型化异常与精确反馈**：以 `DocumentNotFoundError`、`DocumentBusyError` 替代字符串比对；手动整理通知明确区分「已移动并排序」「仅完成排序」「已是最新顺序」「当前引用文档尚不是子文档（仅排序模式）」「受同笔记本限制未移动」及「解绑文档规则但仍存子块规则」；
2. **全链路单测覆盖**：
   - `MenuRegistry` 可辨识联合子菜单、顶栏去前缀与停用拦截；
   - `BlockMetaResolver` 对大量非文档块引用的零 N+1 单次 SQL 过滤、`checkBlocksExist` 预筛、加密笔记本并发回退与子块可读摘要提取；
   - `AttributeViewExtractor` 五种视图、多层分组、`groupHidden !== 0` 隐藏列跳过、`groupFolded` 保留与游离行过滤；
   - `BlockReferenceExtractor` 代码块内含伪标签不乱栈、批量 `getBlockDOMs` 携带 `notebook`、共享 `avCache` 及未绑定数据库隔离；
   - `ChildDocOrganizerService` 自底向上外部父子归集、`boxDoc` 排序与防移动、跨加密孤岛跳过、`effectiveSortMode` 与 `setDocSortMode` 局部切换及手动/自动共享互斥锁；
   - `ChildDocSorterFeature` 全部宿主菜单渲染与点击、前端编辑器 `flushProtyleTransactions` 刷盘、`AutoSortWatcher` 普通打字零误触、`.av` 重绘捕获与子块跨文档迁移自愈。
