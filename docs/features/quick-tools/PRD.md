# OmniKit · 快捷工具功能需求规范 (Quick Tools PRD)

> **版本**：v1.0（正式发布稿）  
> **状态**：已定稿（Approved）  
> **适用模块**：`src/features/quick-tools/`  
> **对应技术设计**：[DESIGN.md](DESIGN.md)  
> **所属平台规范**：[CORE-PRD.md](../../CORE-PRD.md)  
> **最高设计准则**：[AGENTS.md](../../../AGENTS.md)  
> **最低思源版本约束**：v3.8.4

---

## 1. 功能定位与产品边界

### 1.1 核心目标
OmniKit 快捷工具（Quick Tools）作为面向全端平台的轻量快捷能力容器模块，统一收纳无需独立复杂参数面板的菜单快捷操作与高频辅助工具：
1. **轻量工具集约管理**：将零复杂配置、主要依托宿主菜单触发的轻量小工具聚合在单一功能模块下，避免在插件设置导航栏中产生大量空白配置卡片，同时为每个内置子工具提供独立的启停布尔开关；
2. **文档树批量锁定与解锁编辑**：在思源文档树单选或多选上下文菜单中提供「锁定编辑 / 解锁编辑」能力，支持不打开文档直接对一篇或多篇文档（含未加载到编辑器的文档及已打开加密笔记本内的文档）批量设置或解除只读编辑锁，并实时联动同步已打开的编辑器页签状态；
3. **读写核验闭环与明确反馈**：菜单状态与执行写回均以思源内核实时块属性接口为准，写后再次向内核读取核验目标状态并以单条汇总 Toast 气泡向用户反馈结果。

### 1.2 功能边界 (Scope)
| 维度 | 纳入范围 (In-Scope) | 排除范围 (Out-of-Scope) |
|---|---|---|
| **模块形态** | 统一功能总开关 + 设置卡片内按子工具逐行排列的独立布尔启停开关（无侧边栏 Dock 视图，无独立业务数据文件） | 需要复杂表单参数、常驻浮动工具栏或独立业务记录面板的重型功能（此类功能作为独立 Feature 接入） |
| **文档批量锁定/解锁入口** | 文档树上下文菜单（`doc-tree`，覆盖桌面端单选/Ctrl 或 Shift 多选右键菜单、`...` 更多菜单，以及移动端文档树单选更多菜单与多选底部菜单） | 编辑器顶栏菜单（`topbar`）、文档标题图标菜单（`doc-title`，编辑器面包屑已具备思源原生锁定按钮） |
| **文档锁定作用范围** | 当前文档树高亮选中的有效可写文档本身（含单选开启了「笔记本文档」模式的打开态笔记本根文档），不自动递归未选中的子文档 | 未高亮选中的折叠/展开子文档自动递归穿透、关闭态笔记本、全局只读/发布视图（`window.siyuan.config.readonly === true`）或规格过新文档（`data-spec-too-new="true"`） |
| **平台覆盖** | 全端通用：`all`（`desktop`、`desktop-window`、`mobile`、`browser-desktop`、`browser-mobile`） | 无排除平台 |

---

## 2. 内置子工具规范

### 2.1 子工具一：文档批量锁定/解锁编辑 (`docEditLockEnabled`)

#### 2.1.1 触发门禁与目标文档提取
1. **启用条件**：`quick-tools` 功能总开关处于运行状态，且子开关 `docEditLockEnabled` 为开启（`true`）；当思源宿主处于全局只读/发布模式（`window.siyuan.config.readonly === true`）时，不挂载该菜单项；
2. **选区过滤与范围规则**：
   - 从文档树菜单上下文提取选中的有效文档块 ID（按首次出现顺序去重，符合思源块 ID 格式）；
   - 自动忽略普通笔记本标题行、未展开关闭态笔记本行、`aria-disabled="true"` 节点及 `data-spec-too-new="true"` 规格过新不可写节点；若用户开启了思源「笔记本文档（`boxDocEnabled`）」且单选打开态笔记本根行，将其视为有效文档处理；
   - **不递归子文档**：严格仅作用于当前高亮选中的文档本身；父文档下的子文档仅在被用户显式一并高亮选中时纳入目标集合；
   - 过滤后有效目标文档数量小于 `1` 时，不挂载该菜单项。

#### 2.1.2 菜单项视觉与状态判定规则
菜单项采用**「左侧思源锁 SVG 图标 + 中间简洁动态文案 + 右侧平台复选框」**组合呈现（顶层外部菜单由平台自动补齐 `[OmniKit] ` 前缀，单选与多选均保持简洁文案不附加篇数后缀）：

| 选中文档实时状态集合 | 左侧 SVG 图标 | 菜单文案（中 / 英） | 右侧复选框状态 | 点击执行的目标动作 |
|---|---|---|---|---|
| **存在 ≥ 1 篇文档未锁定**（`custom-sy-readonly !== "true"`） | `#iconLock` | `锁定编辑` / `Lock Editing` | 未勾选（`☐`，`checked: false`） | 将所选全部文档设为**锁定** |
| **所选全部文档均已锁定**（全部 `custom-sy-readonly === "true"`） | `#iconUnlock` | `解锁编辑` / `Unlock Editing` | 已勾选（`☑`，`checked: true`） | 将所选全部文档设为**解锁** |

- **菜单展开异步读取保护**：由于思源文档树节点不携带 `custom-sy-readonly` 属性且宿主右键菜单同步弹出，菜单挂载瞬间先以禁用态占位渲染，同时立即通过内核批量属性读接口（`POST /api/attr/batchGetBlockAttrs`）查询所选文档实时锁定状态；查询返回后原地更新图标、文案、复选框勾选态并解除禁用；若预查询请求异常，降级解除禁用并以默认的「锁定编辑（未勾选）」形态呈现，待点击执行阶段复核并反馈具体错误。

#### 2.1.3 点击执行、持久化契约与写后核验流程
用户点击菜单项后，按点击时刻菜单锚定的目标动作（`锁定` 或 `解锁`）执行完整闭环：

```mermaid
flowchart TD
    Click["用户点击『锁定编辑』或『解锁编辑』"] --> Guard["校验功能运行态与同批次防重入"]
    Guard --> PreRead["步骤 1：调用 /api/attr/batchGetBlockAttrs<br/>读取全部目标文档实时状态"]
    PreRead --> CheckExist{"全部目标文档<br/>在内核中均可读？"}
    CheckExist -- "否（文档已删除或笔记本已关闭）" --> ToastFail["弹出错误 Toast 报告失败原因（不执行写入）"]
    CheckExist -- "是" --> DiffTarget{"是否存在状态尚未等于<br/>目标态的文档？"}
    DiffTarget -- "0 篇需变更（已全部处于目标态）" --> ToastNoop["弹出提示 Toast 告知已处于目标状态"]
    DiffTarget -- "≥ 1 篇需变更" --> WriteAttrs["步骤 2：调用 /api/attr/batchSetBlockAttrs<br/>锁定写 'true' / 解锁写 '' 移除属性键"]
    WriteAttrs --> WriteOutcome{"写请求结果分类"}
    WriteOutcome -- "unknown（超时/断连）" --> ToastUnknown["弹出错误 Toast 提示响应未知（严禁自动重试）"]
    WriteOutcome -- "rejected（内核拒绝）" --> ToastFail
    WriteOutcome -- "成功返回" --> PostRead["步骤 3：再次调用 /api/attr/batchGetBlockAttrs<br/>逐篇核验全部选中文档目标状态"]
    PostRead --> VerifyAll{"全部选中文档均已<br/>达到目标锁定状态？"}
    VerifyAll -- "是" --> ToastOk["弹出成功 Toast 报告结果"]
    VerifyAll -- "否" --> ToastPartial["弹出错误 Toast 报告核验未完全通过统计"]
```

1. **属性读写契约**：
   - 读取与写后核验统一使用 `POST /api/attr/batchGetBlockAttrs`（直接读取内核同步更新的内存 IAL 缓存与磁盘 `.sy` 文档，不使用存在异步索引延迟且不含加密笔记本的 SQL 查询）；
   - 批量修改统一使用 `POST /api/attr/batchSetBlockAttrs`：
     - **锁定编辑**：对尚未锁定的目标文档写入 `{"custom-sy-readonly": "true"}`；
     - **解锁编辑**：对当前处于锁定状态的目标文档写入 `{"custom-sy-readonly": ""}` 移除 `custom-sy-readonly` 属性键（避免在 `.sy` 根块残留冗余属性，且兼容思源全局编辑器默认只读模式 `config.editor.readOnly` 下的实时广播语义）；
   - 已在任意页签、分屏或浮窗打开的目标文档由思源内核 WebSocket `transactions (updateAttrs)` 广播原生驱动切换只读状态与面包屑锁图标，插件不强行重载或关闭用户编辑器；
2. **异常与取消安全边界**：
   - 步骤 1 读取发现任一目标文档缺失（已被删除或所属笔记本已关闭）时直接中止并提示失败，不提交部分写入；
   - 步骤 2 写请求若返回传输结果未知（`outcome === "unknown"`，如请求发出后超时或断连），严禁自动重试，直接提示用户核对所选文档状态；
   - 执行期间若功能被停用或插件卸载，通过作用域取消信号终止后续步骤并静默抑制取消异常，已提交落盘的属性变更不执行回滚。

#### 2.1.4 Toast 反馈文案规范
对外通知由平台统一自动补齐 `[OmniKit] ` 前缀，单次点击仅在流程结束时弹出 1 条汇总通知：

| 结果场景 | 中文提示文案 (`zh-CN`) | 英文提示文案 (`en`) | 通知级别 |
|---|---|---|---|
| **单篇变更并核验成功（锁定 / 解锁）** | `已锁定文档编辑` / `已解锁文档编辑` | `Document editing locked` / `Document editing unlocked` | `info` |
| **单篇原已处于目标状态（锁定 / 解锁）** | `文档已处于锁定状态` / `文档已处于可编辑状态` | `Document is already locked` / `Document is already unlocked` | `info` |
| **多篇变更并全部核验成功（锁定 / 解锁）** | `已锁定 ${count} 篇文档` / `已解锁 ${count} 篇文档`（`${count}` 为所选有效文档总数） | `Locked ${count} document(s)` / `Unlocked ${count} document(s)` | `info` |
| **多篇原已全部处于目标状态（锁定 / 解锁）** | `所选 ${count} 篇文档均已处于锁定状态` / `所选 ${count} 篇文档均已处于可编辑状态` | `All ${count} selected documents are already locked` / `All ${count} selected documents are already unlocked` | `info` |
| **写请求内核响应未知** | `已提交请求，但内核响应未知，请核对所选文档状态` | `Request sent, but the kernel response is unknown; please verify the selected documents` | `error` |
| **读取或写入失败（锁定 / 解锁）** | `锁定文档失败：${reason}` / `解锁文档失败：${reason}` | `Failed to lock document(s): ${reason}` / `Failed to unlock document(s): ${reason}` | `error` |
| **写后二次核验未完全通过（锁定 / 解锁）** | `锁定核验未完全通过：共 ${total} 篇，已生效 ${verified} 篇，未生效 ${unverified} 篇` / `解锁核验未完全通过：共 ${total} 篇，已生效 ${verified} 篇，未生效 ${unverified} 篇` | `Lock verification incomplete: ${total} total, ${verified} verified, ${unverified} unverified` / `Unlock verification incomplete: ${total} total, ${verified} verified, ${unverified} unverified` | `error` |

---

## 3. 设置项与持久化边界

### 3.1 功能设置规范 (`feature-quick-tools-settings.json`)
本功能默认状态为**开启**（`defaultEnabled: true`），设置卡片接入 OmniKit 统一设置面板与全局浮动草稿保存栏（卡片内不单设保存/重置按钮），包含以下子工具开关配置：
- **文档批量锁定/解锁编辑 (`docEditLockEnabled`)**：布尔开关，默认开启（`true`）。控制是否在文档树右键菜单中挂载「锁定编辑 / 解锁编辑」菜单项；关闭并保存后立即停止向后续展开的文档树菜单注入该项。

### 3.2 持久化边界
除 `omnikit-core.json` 中的功能总开关状态与 `feature-quick-tools-settings.json` 中的子工具启停配置外，本模块不创建任何插件业务数据文件，所有文档锁定状态直接持久化于思源文档自身的原生 `custom-sy-readonly` 块属性中。

---

## 4. 验收基准与交付门槛

| 用例 | 场景 | 必须通过的结果 |
|---|---|---|
| **A01** | 文档树单选 1 篇未锁定（含从未在编辑器中打开）的文档并右键 | 菜单显示 `#iconLock` + `[OmniKit] 锁定编辑` + 未勾选复选框；点击后经写后核验弹出 `已锁定文档编辑`，打开该文档可见编辑器处于只读锁定态且面包屑小锁为已锁定图标 |
| **A02** | 文档树多选 10 篇文档，其中 9 篇已锁定、1 篇未锁定 | 菜单显示 `#iconLock` + `[OmniKit] 锁定编辑` + 未勾选复选框；点击后将未锁定文档补齐锁定，二次核验 10 篇全部锁定后弹出 `已锁定 10 篇文档` |
| **A03** | 文档树多选 10 篇文档且 10 篇全部已锁定 | 菜单显示 `#iconUnlock` + `[OmniKit] 解锁编辑` + 已勾选复选框；点击后移除 `custom-sy-readonly` 属性，二次核验全部解锁后弹出 `已解锁 10 篇文档` |
| **A04** | 目标文档当前正在编辑器标签页或左右分屏中打开 | 在文档树执行锁定或解锁后，已打开的编辑器页签通过思源原生事务广播实时切换只读/可编辑状态与面包屑锁图标，不丢失已保存内容 |
| **A05** | 选中包含子文档的父文档（未同时高亮选中子文档）执行锁定/解锁 | 仅改变被高亮选中的父文档锁定状态，未选中的子文档状态保持不变 |
| **A06** | Shift 多选同时框入普通笔记本标题行与多篇文档，或纯选笔记本标题行 | 混合选区自动忽略普通笔记本行并正常对其中有效文档工作；纯选普通笔记本行（未开启笔记本文档或关闭态笔记本）时不展示该菜单项 |
| **A07** | 在设置面板关闭「文档批量锁定/解锁编辑」子开关或关闭「快捷工具」总开关并保存 | 文档树菜单立即不再展示「锁定编辑 / 解锁编辑」菜单项 |
| **A08** | 点击执行时某篇文档已被删除，或写请求超时结果未知 | 文档缺失时不写入任何文档并弹出错误 Toast；写请求超时未知时不自动重试并提示用户核对文档状态 |
