# OmniKit · 快捷工具技术设计文档 (Quick Tools DESIGN)

> **定位**：定义 `src/features/quick-tools/` 的模块职责划分、选区过滤、异步菜单状态回填、内核块属性读写与二次核验闭环及异常处理细节  
> **上游文档**：[PRD.md](PRD.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [CORE-PRD.md](../../CORE-PRD.md)

---

## 1. 模块目录结构与职责边界

```text
src/features/quick-tools/
├── registration.ts                  # defineFeature 注册项，声明 ID "quick-tools"、全端支持与配置 StoreCodec
├── QuickToolsFeature.ts             # BaseFeature 子类，管理生命周期并按子工具开关分发菜单贡献
├── model/
│   └── settings.ts                  # QuickToolsConfig 类型、默认值与严格布尔校验器
├── tools/
│   └── docEditLock.ts               # 文档批量锁定/解锁编辑：选区提取、异步菜单状态回填与三步读写核验控制器
└── ui/
    └── QuickToolsSettingsPanel.svelte # Svelte 5 设置面板，实现 DraftParticipant 协议管理各子工具独立开关
```

### 1.1 模块分层与扩展约束
- **容器与子工具解耦**：`QuickToolsFeature` 仅负责读取实时 `QuickToolsConfig`、绑定 `FeatureScope` 并挂载各子工具注册函数；每个内置小工具封装为 `tools/` 下的独立无共享状态模块，后续新增快捷小工具只需在 `QuickToolsConfig` 增加布尔开关字段并在 `tools/` 下新增独立处理器；
- **纯内核属性驱动**：文档编辑锁完全通过 `KernelClient` 调用思源官方 REST 接口（`/api/attr/batchGetBlockAttrs` 与 `/api/attr/batchSetBlockAttrs`），不直接操作 `.sy` 文件，也不手动篡改已打开 `Protyle` 的 DOM（由思源内核 `pushBlockAttrs` WebSocket `transactions` 广播自动驱动全窗口编辑器同步）。

---

## 2. 配置数据结构与草稿协议 (`model/settings.ts` & `ui/QuickToolsSettingsPanel.svelte`)

```ts
export interface QuickToolsConfig {
  docEditLockEnabled: boolean;
}
```

- **默认值**：`{ docEditLockEnabled: true }`，对应持久化文件 `feature-quick-tools-settings.json`；
- **校验契约 (`parseQuickToolsConfig`)**：拒绝非纯对象输入；当 `docEditLockEnabled` 存在且不为 `boolean` 时抛出校验异常，缺省时回退默认值 `true`；
- **草稿协议 (`QuickToolsSettingsPanel.svelte`)**：通过 `registerDraft` 向 `SettingsRoot.svelte` 注册 `id: "quick-tools"` 草稿参与者，完整支持并发外部变更冲突检测（`SettingsConflictError`）与损坏只读恢复（`store.recoverWithBackup()`）。

---

## 3. 文档批量锁定/解锁编辑技术设计 (`tools/docEditLock.ts`)

### 3.1 宿主只读检查与文档树选区净化 (`extractDocLockTargets`)
每次 `open-menu-doctree` 触发 `doc-tree` 菜单渲染时，同步执行以下判定：
1. **子开关与宿主全局只读门禁**：
   - 实时读取 `getSettings().docEditLockEnabled`，为 `false` 时返回空菜单；
   - 检查宿主全局只读标志 `(globalThis as any).window?.siyuan?.config?.readonly === true`，为 `true` 时返回空菜单；
2. **有效可写文档 ID 提取**：
   - 基于 `MenuRouter` 传入的 `context.selectedDocumentIDs`（已排除普通笔记本节点并支持开启 `boxDocEnabled` 时的单选打开态笔记本文档根行）；
   - 若 `context.detail?.elements` 存在，遍历快照节点构建不可写节点黑名单集合：凡带有 `aria-disabled="true"` 或 `data-spec-too-new="true"` 的 `data-node-id` 均予以剔除；
   - 按首次出现顺序去重并校验块 ID 正则 `/^\d{14}-[a-zA-Z0-9]{7}$/`；
   - 仅保留当前高亮选中行对应的文档 ID，不查询或展开子文档列表；净化后目标数组为空时不挂载菜单项。

### 3.2 同步菜单挂载与 `onMount` 异步状态回填时序
思源 `emitOpenMenu("open-menu-doctree", ...)` 在同一调用栈内同步构建 `MenuItem` 并打开菜单。为兼顾同步注册要求与未加载 `.sy` 文档的真实锁定状态展示，借助 Core `MenuRegistry` 的 `OmniMenuActionItem.onMount(handle)` 钩子执行原地刷新：

```mermaid
sequenceDiagram
    participant Host as 思源 DocTree 右键菜单
    participant Registry as Core MenuRegistry
    participant Tool as docEditLock
    participant Kernel as SiYuan Kernel API

    Host->>Registry: emit("open-menu-doctree") 同步渲染
    Registry->>Tool: provider(context)
    Tool-->>Registry: 返回初始项 (icon="iconLock", label="锁定编辑", checked=false, disabled=true, onMount, run)
    Registry->>Host: host.addItem({ ..., disabled: true, bind })
    Host->>Registry: MenuItem 构造同步触发 bind(element)
    Registry->>Tool: onMount(handle)
    Tool->>Kernel: POST /api/attr/batchGetBlockAttrs { ids } (绑定 scope.signal)
    alt 查询成功且菜单节点仍挂载
        Kernel-->>Tool: { [id]: { "custom-sy-readonly"?: "true" | ... } }
        Tool->>Tool: 判定 allLocked = ids.every(id => data[id]?.["custom-sy-readonly"] === "true")
        alt allLocked === true
            Tool->>Registry: handle.update({ icon: "iconUnlock", label: "解锁编辑", checked: true, disabled: false })
        else 存在至少 1 篇未锁定
            Tool->>Registry: handle.update({ icon: "iconLock", label: "锁定编辑", checked: false, disabled: false })
        end
    else 查询异常且菜单节点仍挂载
        Tool->>Registry: handle.update({ icon: "iconLock", label: "锁定编辑", checked: false, disabled: false })
    end
```

- **点击意图锚定**：闭包内维护 `resolvedIntent: "lock" | "unlock" = "lock"`。预查询确认 `allLocked === true` 时将 `resolvedIntent` 设为 `"unlock"`，否则保持 `"lock"`；用户点击时传入该确定的 `resolvedIntent`，防止菜单停留期间外部状态变化导致反向误操作；
- **断连与停用保护**：`MenuRegistry` 的 `handle.update(...)` 在 `!scope.active`、`!isFeatureRunning(owner)` 或 `element.isConnected === false`（菜单已关闭销毁）时静默跳过 DOM 更新。

### 3.3 三步读写核验状态机与并发控制 (`executeDocEditLock`)
1. **并发防重入**：
   - 控制器维护运行期 `inFlightSelectionKeys: Set<string>`（键为排序去重后的目标 ID 签名或进程内执行锁）；若存在正在执行的锁定/解锁批次（单次用户点击对应一次批处理，通过 `inFlight` 互斥防止连续快速双击重复提交），直接忽略重复触发；
2. **步骤 1 —— 写前实时基线读取**：
   - 调用 `kernel.post<BlockAttrsMap>("/api/attr/batchGetBlockAttrs", { ids: targetIDs }, { signal: scope.signal })`，读取响应 `response.data`；
   - 校验返回字典中每个 `id` 是否均存在有效属性对象（`data != null && typeof data === "object" && data[id] != null`）；
   - 若存在任意 `id` 缺失（文档已被删除或所在笔记本已关闭），立即中止且不发起写请求，弹出 `error` 级别失败 Toast；
3. **步骤 2 —— 差异筛选与批量属性写入**：
   - 按锚定意图计算待变更列表：
     - `intent === "lock"`：筛选 `attrs["custom-sy-readonly"] !== "true"` 的文档，构造 `{ id, attrs: { "custom-sy-readonly": "true" } }`；
     - `intent === "unlock"`：筛选 `attrs["custom-sy-readonly"] === "true"`（或存在非空 `custom-sy-readonly === "true"` 锁定态；若存在残留 `"false"` 一并清理或仅针对锁定态文档写 `""`，此处对 `attrs["custom-sy-readonly"] === "true"` 的锁定文档写入 `{ id, attrs: { "custom-sy-readonly": "" } }` 移除属性键）；
   - 若待变更列表长度为 `0`（所有目标文档已处于目标状态）：跳过写请求，按单篇/多篇弹出“已处于锁定/可编辑状态”的 `info` Toast 并结束；
   - 调用 `kernel.post("/api/attr/batchSetBlockAttrs", { blockAttrs }, { signal: scope.signal })`：
     - 若捕获 `AbortError`（功能停用或插件卸载）：静默退出，不弹错误通知；
     - 若通过 `getKernelOutcome(error) === "unknown"` 判定请求已发出但超时或断连：严禁自动重试，弹出 `unknownOutcome` 错误 Toast；
     - 其他拒绝错误：弹出 `lockFailed` / `unlockFailed` 错误 Toast（通过 `describeError` 格式化原因）；
4. **步骤 3 —— 写后同步核验與结果汇总**：
   - 写请求成功返回后，立即再次调用 `POST /api/attr/batchGetBlockAttrs` 读取全部 `targetIDs`；
   - 逐篇检查是否满足目标态：
     - `intent === "lock"`：`postAttrs[id]?.["custom-sy-readonly"] === "true"`；
     - `intent === "unlock"`：`postAttrs[id] != null && postAttrs[id]?.["custom-sy-readonly"] !== "true"`；
   - **全部核验通过（`verified === total`）**：
     - `total === 1`：弹出 `已锁定文档编辑` / `已解锁文档编辑`；
     - `total > 1`：弹出 `已锁定 ${total} 篇文档` / `已解锁 ${total} 篇文档`；
   - **部分或全部未通过核验（`verified < total`）**：
     - 计算 `unverified = total - verified`，弹出 `error` 级别核验未完全通过 Toast（`锁定/解锁核验未完全通过：共 ${total} 篇，已生效 ${verified} 篇，未生效 ${unverified} 篇`）。
