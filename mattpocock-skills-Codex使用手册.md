# mattpocock/skills × Codex 使用手册

> **适用对象**：使用 Codex CLI、Codex IDE 扩展或 ChatGPT 桌面版 Codex 的开发者  
> **手册版本**：2026-11-29  
> **上游仓库**：[mattpocock/skills](https://github.com/mattpocock/skills)  
> **许可证**：MIT

---

## 0. 一分钟速查

```text
安装插件
  codex plugin marketplace add mattpocock/skills
  codex plugin add mattpocock-skills@mattpocock

验证
  codex
  输入 /skills 查看技能列表
  输入 $ 选择技能

首次配置
  $setup-matt-pocock-skills

日常主流程
  $grill-with-docs → $to-spec → $to-tickets → $implement → $code-review → $pr
```

> 记住一个关键差异：仓库 README 里写的是 `/grill-with-docs`，那是 Claude Code 的 slash command 习惯；**在 Codex 里用 `$grill-with-docs`**。`/skills` 用来列出技能，`$` 用来点名调用。

---

## 目录

1. [这是什么](#1-这是什么)
2. [核心概念](#2-核心概念)
3. [安装到 Codex](#3-安装到-codex)
4. [首次配置](#4-首次配置)
5. [调用方式](#5-调用方式)
6. [标准工作流](#6-标准工作流)
7. [技能清单](#7-技能清单)
8. [实战示例](#8-实战示例)
9. [最佳实践](#9-最佳实践)
10. [故障排查](#10-故障排查)
11. [安全与边界](#11-安全与边界)
12. [参考](#12-参考)

---

## 1. 这是什么

`mattpocock/skills` 是 Matt Pocock 把自己 `.agents` 目录里的日常技能开源出来的集合，定位是 **“Skills for Real Engineers”**——给真正的工程工作用的 agent skills，而不是 vibe coding。

它和 GSD、BMAD、Spec-Kit 这类“拥有流程”的框架不同：这些 skill 被刻意设计成 **small、easy to adapt、composable**，不绑定模型，也不要求你接受一整套方法论。你可以全用、只用几个，或者只抄其中的思想。

### 1.1 它解决的四类问题

| 失败模式 | 典型症状 | 对应技能 | 核心动作 |
| --- | --- | --- | --- |
| **没做对** | 你以为说清楚了，agent 做出来完全不是你要的 | `grill-with-docs` / `grill-me` | 设计树 + frontier 分轮提问 |
| **太啰嗦** | agent 每次从零猜项目术语，20 个词说 1 个词的事 | `domain-modeling` + `GLOSSARY.md` | 建立共享语言 |
| **代码不工作** | 没有反馈回路，agent 在盲写 | `tdd` / `diagnosing-bugs` | 红绿循环 + 纪律化调试 |
| **代码变泥球** | AI 加速写代码，也加速软件熵增 | `codebase-design` / `improve-codebase-architecture` | deep modules + 定期架构巡检 |

### 1.2 它不是什么

- **不是代码生成器**：它不会替你想清楚需求，反而会先“拷问”你。
- **不是测试框架**：`tdd` 提供的是纪律和判断标准，具体测试还要用你项目里的测试框架写。
- **不是全自动流水线**：它刻意把决策留给你，agent 负责执行和检查。
- **不是装得越多越好**：技能列表会占用 context，装 30 个不如用好 5 个。

---

## 2. 核心概念

### 2.1 一个 Skill 长什么样

一个 skill 是一个目录，核心是 `SKILL.md`：

```text
my-skill/
  SKILL.md              # 必需：YAML frontmatter + 指令正文
  scripts/              # 可选：可执行脚本
  references/           # 可选：参考文档
  assets/               # 可选：模板、资源
  agents/openai.yaml    # 可选：Codex 的 UI 元数据和调用策略
```

`SKILL.md` 的最小结构：

```markdown
---
name: my-skill
description: 清楚说明这个技能什么时候该用、什么时候不该用。
---

给 agent 的执行指令。
```

- `name`：技能标识，调用时用 `$name`。
- `description`：**触发器**。Codex 先看 name + description，判断任务是否匹配；匹配后才加载完整正文。
- 正文：**执行手册**。写清楚步骤、输入、输出、边界和检查点。

### 2.2 User-invoked vs Model-invoked

仓库把技能分成两类，这是理解整套设计的关键：

| 类型 | 谁能触发 | 职责 | 例子 |
| --- | --- | --- | --- |
| **User-invoked** | 只有你显式输入 | 编排流程 | `grill-with-docs`、`to-spec`、`to-tickets`、`implement`、`wayfinder` |
| **Model-invoked** | 你或模型都可以 | 可复用的纪律 | `tdd`、`code-review`、`diagnosing-bugs`、`domain-modeling` |

规则：**user-invoked skill 可以调用 model-invoked skill，但 user-invoked 之间不会互相调用。**

在 Codex 里，user-invoked 技能通常带有：

```yaml
# agents/openai.yaml
policy:
  allow_implicit_invocation: false
```

意思是：Codex 不会根据描述自动触发它，必须你输入 `$skill-name`。这能避免 agent 在错误的时候自作主张地启动一整套流程。

### 2.3 Progressive disclosure（渐进式披露）

Codex 不会一上来把所有 `SKILL.md` 全文塞进 context。它的做法是：

1. 先加载每个技能的 **name + description**。
2. 当任务匹配或你显式调用时，才读取完整的 `SKILL.md`。
3. 需要时再读取技能目录里的参考文件或脚本。

Codex 的初始技能列表默认最多占 **context 的 2%**，或 **8,000 字符**（context 未知时）；如果技能太多，它会先缩短描述，甚至省略部分技能。可以用 `skills.max_context_tokens` 调整，上限 10,000 tokens。

**实践建议**：只装你真正会用的技能，不要把 30 个全开着。

### 2.4 共享语言：GLOSSARY + ADR

这是整套仓库里最被低估的部分。

README 举了一个例子：

- **Before**：“There's a problem when a lesson inside a section of a course is made 'real' (i.e. given a spot in the file system)”
- **After**：“There's a problem with the materialization cascade”

一旦项目有了共享术语：

- 变量、函数、文件名会跟着一致；
- 代码库对 agent 更容易导航；
- agent 思考时消耗的 token 更少；
- 你和 agent 的对话会显著变短。

`grill-with-docs` 会在对话过程中同步更新：

```text
GLOSSARY.md       # 项目术语表
docs/adr/         # 架构决策记录（ADR）
```

### 2.5 三个必须理解的术语

| 术语 | 含义 | 用在哪 |
| --- | --- | --- |
| **Seam** | 可以观察行为的公共边界，测试写在这里，而不是写进内部实现 | `tdd` 要求“只测试预先约定的 seam” |
| **Tracer bullet** | 一条窄但完整的垂直切片，穿过 schema、API、UI、测试，能独立验证 | `to-tickets` 拆票的基本单位 |
| **Deep module** | 小接口、大行为，把复杂度藏在干净的边界后 | `codebase-design`、`improve-codebase-architecture` |

> 这三个词是整套方法论的骨架。哪怕你一个 skill 都不装，把这三个概念用起来，代码质量也会明显不同。

---

## 3. 安装到 Codex

### 3.1 前置检查

先确认你的 Codex 版本支持插件市场：

```bash
codex --version
codex plugin --help
codex plugin marketplace --help
```

如果 `codex plugin` 不存在，先更新 Codex：

```bash
codex update
```

> Codex 的插件机制仍在快速演进，具体子命令以 `codex plugin --help` 的输出为准。

### 3.2 方式 A：插件安装（推荐，省事）

```bash
codex plugin marketplace add mattpocock/skills
codex plugin add mattpocock-skills@mattpocock
```

安装完成后，**开一个新的 Codex session**，否则技能列表可能还没刷新。

验证：

```text
codex
/skills
```

你应该能看到 `grill-with-docs`、`tdd`、`code-review`、`to-spec`、`to-tickets`、`implement` 等名字。

#### 更新

README 说明插件会在启动时自动更新。如果没生效，手动刷新：

```bash
codex plugin marketplace list
codex plugin marketplace upgrade
# 或指定 marketplace
codex plugin marketplace upgrade mattpocock
```

#### 查看与卸载

```bash
codex plugin list
codex plugin remove mattpocock-skills@mattpocock
codex plugin marketplace remove mattpocock
```

如果子命令名和你的版本不一致，用 `codex plugin --help` 查当前语法，或者在 Codex TUI 的 `/plugins` 浏览器里操作。

#### 如果 `codex plugin add` 不可用

在 Codex TUI 里输入：

```text
/plugins
```

打开插件浏览器，选择 `mattpocock` marketplace，再安装 `mattpocock-skills`。

### 3.3 方式 B：手动放进 `.agents/skills`（适合仓库内固化）

Codex 会从这些位置扫描技能：

```text
$CWD/.agents/skills
$CWD/../.agents/skills
$REPO_ROOT/.agents/skills
$HOME/.agents/skills
/etc/codex/skills
```

因此你可以把技能直接复制到仓库根目录的 `.agents/skills/`，让它跟着仓库走，可编辑、可 review、可分享给团队。

PowerShell：

```powershell
git clone https://github.com/mattpocock/skills.git $env:TEMP\mattpocock-skills

New-Item -ItemType Directory -Force .agents\skills | Out-Null
Copy-Item -Recurse -Force $env:TEMP\mattpocock-skills\skills\engineering\* .agents\skills\
Copy-Item -Recurse -Force $env:TEMP\mattpocock-skills\skills\productivity\* .agents\skills\
```

如果只想全局装一次：

```powershell
$dest = "$HOME\.agents\skills"
New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item -Recurse -Force $env:TEMP\mattpocock-skills\skills\engineering\* $dest
Copy-Item -Recurse -Force $env:TEMP\mattpocock-skills\skills\productivity\* $dest
```

验证：

```text
codex
/skills
```

> 手动安装的优点是：技能是仓库里的普通文件，可以改、可以删、可以 code review。缺点是：上游更新后要自己重新复制。

### 3.4 不要同时装两份

**插件安装和手动复制二选一。**

如果同时装，你会看到两份同名技能，选择器会很乱，模型也可能拿到重复的指令。出现重复时：

- 保留插件版：删掉 `.agents/skills/` 下的副本；
- 保留手动版：卸载插件，或至少禁用插件。

### 3.5 IDE 扩展的差异

| 使用面 | 支持 Skills | 支持 Plugins |
| --- | --- | --- |
| Codex CLI | ✅ | ✅ |
| ChatGPT 桌面版 Codex | ✅ | ✅ |
| Codex IDE 扩展（VS Code 等） | ✅ | ❌ |

Codex IDE 扩展目前不支持插件，但支持 skills。所以如果你主要用 IDE 扩展，走 **方式 B：手动复制到 `.agents/skills/`**。

---

## 4. 首次配置

### 4.1 运行 setup

在仓库根目录启动 Codex，然后输入：

```text
$setup-matt-pocock-skills
```

这是一个 prompt-driven 的配置技能，不是脚本。它会先探索仓库，再依次问你三件事：

1. **Issue tracker 用哪个？** GitHub、GitLab、本地 Markdown（`.scratch/`），或你描述的其他系统。
2. **triage 标签叫什么？** 默认五个角色：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。
3. **领域文档放哪？** 默认单上下文：根目录 `GLOSSARY.md` + `docs/adr/`。

### 4.2 回答速查

| 你的情况 | 建议选择 |
| --- | --- |
| 仓库在 GitHub，且 `gh` 已登录 | GitHub |
| 仓库在 GitLab，且 `glab` 已登录 | GitLab |
| 个人项目、没有远程仓库、不想配 tracker | Local markdown |
| 用 Jira / Linear / 其他系统 | Other，并用一段话描述工作流 |

检查 CLI 是否可用：

```bash
gh auth status
glab auth status
```

如果没有 `gh` / `glab`，不要硬选 GitHub / GitLab，先用 local markdown。

### 4.3 它会写什么

```text
docs/agents/issue-tracker.md      # issue 在哪、怎么读写
docs/agents/domain.md             # GLOSSARY / ADR 的布局和读取规则
docs/agents/triage-labels.md      # 仅当安装了 triage 技能
```

并在 `CLAUDE.md` 或 `AGENTS.md` 里加一段 `## Agent skills` 引用块。

### 4.4 Codex 特有注意点：确保写进 AGENTS.md

Codex 的指令入口是 `AGENTS.md`。但 `setup-matt-pocock-skills` 的选择规则是：

1. 如果 `CLAUDE.md` 存在，优先改 `CLAUDE.md`；
2. 否则如果 `AGENTS.md` 存在，改 `AGENTS.md`；
3. 如果都不存在，问你要创建哪一个。

如果你只用 Codex，而仓库里恰好有 `CLAUDE.md`，setup 可能把配置写到 `CLAUDE.md`，Codex 不一定读得到。处理方式：

- **推荐**：在 `AGENTS.md` 里加同样的 `## Agent skills` 块；
- 或者：把 `AGENTS.md` 做成指向 `CLAUDE.md` 的软链；
- 或者：让 setup 直接创建/编辑 `AGENTS.md`。

### 4.5 推荐的 AGENTS.md 配置块

在 setup 生成的块之外，建议再加一段“工作约束”：

```markdown
## Agent skills

### Issue tracker

GitHub Issues via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/`. See `docs/agents/domain.md`.

### Working agreements

- 非平凡改动先用 `$grill-with-docs` 对齐，再进入实现。
- 测试写在预先约定的 seam；先红后绿。
- 未经我明确同意，不要执行 `git commit` 或 `git push`。
- 提交前用 `$code-review <fixed-point>` 做 Standards + Spec 双轴审查。
- 不要为了通过检查而删除测试或降低断言强度。
```

其中「未经我明确同意，不要执行 `git commit` 或 `git push`」和「不要为了通过检查而删除测试或降低断言强度」尤其重要：前者是权限边界，后者是质量边界。

---

## 5. 调用方式

### 5.1 `$` 是点名调用

在 Codex CLI 或 IDE 扩展里：

```text
$grill-with-docs
$tdd
$code-review
```

输入 `$` 后会弹出技能选择器；也可以直接输入完整名字。

### 5.2 `/skills` 是列出技能

```text
/skills
```

它会显示当前可用的技能列表。如果列表为空，见第 10 节故障排查。

### 5.3 隐式调用

Model-invoked 技能（如 `tdd`、`code-review`、`diagnosing-bugs`）可以在任务匹配时被 Codex 自动选中。User-invoked 技能则通常设置了：

```yaml
policy:
  allow_implicit_invocation: false
```

所以它们必须你显式 `$` 调用。这是有意的设计：**流程的启动权在你手里，执行细节可以交给模型。**

### 5.4 Codex 自带 review 和 `$code-review` 的区别

Codex 有内置的非交互审查命令：

```bash
codex review --uncommitted
codex review --base main
```

它适合快速看 diff。仓库里的 `$code-review` 是更重的流程：

- **Standards 轴**：是否符合仓库规范 + Fowler smell baseline；
- **Spec 轴**：是否忠实实现原始 issue/spec；
- 两轴用并行 sub-agents，最后并排汇报。

两者可以叠加：先用 `codex review` 快速扫一遍，再用 `$code-review` 做交付前的双轴审查。

### 5.5 控制技能数量

如果技能太多，Codex 会缩短描述、甚至省略部分技能。可以这样处理：

**只禁用某个技能**（`~/.codex/config.toml`）：

```toml
[[skills.config]]
path = "C:/Users/you/.agents/skills/wizard/SKILL.md"
enabled = false
```

**调整初始列表预算**：

```toml
[skills]
max_context_tokens = 10000
```

改完重启 Codex。

---

## 6. 标准工作流

```mermaid
flowchart LR
  A[想法/需求] --> B[grill-with-docs 澄清]
  B --> C[to-spec 规格]
  C --> D[to-tickets 拆票]
  D --> E[implement + TDD]
  E --> F[code-review 双轴]
  F --> G[pr]
```

### 6.1 新功能：完整流程

```text
# 1. 对齐：先被拷问，不写代码
$grill-with-docs 我想在 <仓库> 里实现 <功能>。先不要写代码，按设计树分轮问我。

# 2. 固化：把刚才的对话变成 spec，并发到 issue tracker
$to-spec

# 3. 拆票：拆成垂直切片，每张票声明 blocking edges
$to-tickets

# 4. 实现：按票实现，在预先约定的 seam 上跑 TDD
$implement 01

# 5. 审查：Standards + Spec 两轴
$code-review main

# 6. 交付：生成 PR 描述
$pr
```

每一步的产出：

| 步骤 | 产出 | 你要做什么 |
| --- | --- | --- |
| `grill-with-docs` | 几轮问题、`GLOSSARY.md`、ADR | 回答设计决策，不要让它替你拍板 |
| `to-spec` | 一份 spec | 检查 spec 是否忠实反映你的意图 |
| `to-tickets` | 一组 tracer-bullet 票 | 检查粒度、依赖边是否合理 |
| `implement` | 代码、测试、typecheck 结果 | 看 diff，不只看总结 |
| `code-review` | 两轴审查报告 | 处理 hard violation，判断 smell |
| `pr` | PR 描述 | 补 before/after 证据 |

### 6.2 小改动：跳过 spec

如果只是一个明确的小改动，不需要走完整流程：

```text
$implement 把 <文件> 里的 <行为> 改成 <行为>，只改必要的代码，并补一个回归测试。
```

或者直接让 Codex 做，但在动手前加一句：

```text
先告诉我你打算改哪些文件、为什么；等我确认后再改。
```

### 6.3 难 bug：先建反馈回路

```text
$diagnosing-bugs 这个任务偶发卡在 99%，重启后有时能恢复。先建一个能稳定复现/变红的反馈回路，再最小化、假设、插桩、修复、补回归测试。
```

`diagnosing-bugs` 的纪律是：

1. 先让 bug 变红（可复现的失败测试或脚本）；
2. 最小化复现；
3. 提出假设；
4. 插桩验证；
5. 修复；
6. 补回归测试。

**不要跳过第 1 步。** 没有反馈回路的调试，只是在猜。

### 6.4 架构巡检：每几天一次

```text
$improve-codebase-architecture
```

它会扫描代码库，找出“可以加深模块”的机会，生成一个可视化 HTML 报告，然后让你选一个方向继续 grill。

注意：这是 **survey，不是 rescue**。它会给候选，不会替你把烂摊子理干净。

### 6.5 上下文快满：交接

```text
$handoff
```

它会把当前对话压缩成一份交接文档，让下一个 session 能接着做。适合：

- context 用到 60%–70%；
- 要换 agent / 换模型；
- 今天做不完，明天继续。

### 6.6 跨多个 session 的大工程

```text
$wayfinder 我要在三个月内把 <系统> 迁移到 <目标>，先帮我把它拆成一组决策票。
```

`wayfinder` 把大工程变成一张“决策地图”，每张票解决一个决策，逐个推进，直到路径清晰。

### 6.7 交付前：PR

```text
$pr
```

它要求的 PR 描述形状：

- 一个“最小可视化”的 summary；
- before/after 证据，证明改动有效；
- merge-danger 判断：单向门还是双向门，blast radius 多大。

### 6.8 复盘：改善 agent 的工作环境

```text
$retro
```

它会从最近一次 session 里找“环境问题”：导航、自动化检查、编码规范、steering 文件、工具链，按严重程度排序。适合每隔一段时间跑一次。

---

## 7. 技能清单

### 7.1 工程类：用户调用

| 技能 | 用途 | 什么时候用 |
| --- | --- | --- |
| `ask-matt` | 技能路由器，帮你选该用哪个流程 | 不确定从哪开始时 |
| `grill-with-docs` | 拷问式澄清 + 同步维护 GLOSSARY/ADR | 每次要做非平凡改动前 |
| `triage` | 用状态机管理 issue 的分诊角色 | issue 多、需要排队时 |
| `improve-codebase-architecture` | 扫描代码库的“加深模块”机会 | 每隔几天一次 |
| `setup-matt-pocock-skills` | 配置 issue tracker、标签、领域文档 | 每个仓库一次 |
| `to-spec` | 把当前对话综合成 spec | 澄清完之后 |
| `to-tickets` | 把 spec/计划拆成 tracer-bullet 票 | 实现之前 |
| `implement` | 按 spec 或票实现，驱动 TDD + code review | 单票实现 |
| `implement-spec` | 在集成分支上实现整个 spec，并行跑票 | 一批票可以并行时 |
| `wayfinder` | 把跨多个 session 的大工程拆成决策票 | 大迁移、大重构 |
| `retro` | 复盘 agent 环境，提改进建议 | 一次 session 结束后 |

### 7.2 工程类：模型调用

| 技能 | 用途 | 什么时候用 |
| --- | --- | --- |
| `prototype` | 做一次性原型回答设计问题 | 不确定 UI/状态逻辑时 |
| `diagnosing-bugs` | 纪律化调试循环 | 难 bug、性能回归 |
| `research` | 查高可信来源，产出带引用的 Markdown | 需要外部事实时 |
| `tdd` | 红绿重构，垂直切片 | 实现功能/修 bug |
| `domain-modeling` | 打磨领域模型，更新 GLOSSARY/ADR | 术语混乱时 |
| `codebase-design` | deep module 的设计词汇和纪律 | 讨论接口/边界时 |
| `code-review` | Standards + Spec 双轴审查 | 交付前 |
| `pr` | PR 描述的形状 | 开 PR 前 |
| `wizard` | 生成交互式 bash 向导 | 需要人手动做的运维步骤 |

### 7.3 生产力类

| 技能 | 调用方 | 用途 |
| --- | --- | --- |
| `grill-me` | 用户 | 非代码场景的拷问式澄清 |
| `handoff` | 用户 | 把当前对话压缩成交接文档 |
| `teach` | 用户 | 多 session 教学，当前目录作为状态工作区 |
| `to-questionnaire` | 用户 | 把需要别人回答的决策变成问卷 |
| `wait-what` | 用户 | 当 agent 没讲清楚时，让它用平实语言重讲 |
| `grilling` | 模型 | 可复用的拷问原语，被多个流程调用 |
| `writing-for-agents` | 模型 | 写 skills、AGENTS.md、agent 文档 |

> 完整列表和最新变化以仓库 README 为准。技能会增删，名字也可能调整。

---

## 8. 实战示例

### 8.1 示例：给下载任务加“失败自动重试”

```text
$grill-with-docs 我想给下载任务加一个“失败自动重试”功能。
先不要写代码。请按设计树分轮问我，每轮只问当前 frontier 上的问题，
每个问题给出你的推荐答案。重点问清楚：重试次数、退避策略、
哪些错误可重试、重试状态存在哪、如何避免重复下载、UI 怎么展示。
```

几轮之后，它会产出：

- `GLOSSARY.md` 里的新术语，比如 `retry policy`、`transient failure`、`retry budget`；
- 一个 ADR，记录为什么选指数退避而不是固定间隔；
- 一份可执行的 spec。

然后：

```text
$to-spec
$to-tickets
$implement 01
$code-review main
$pr
```

### 8.2 示例：修一个偶发 bug

```text
$diagnosing-bugs 下载任务偶发卡在 99%，日志里没有明显报错。
请先建一个能稳定复现或至少能变红的反馈回路，再最小化复现。
不要直接改代码。
```

它会先要求你提供日志、复现步骤、环境；然后写一个失败的测试或脚本，再开始假设和插桩。

### 8.3 示例：架构巡检

```text
$improve-codebase-architecture
```

它会：

1. 扫描代码库；
2. 找“接口太浅、行为散落、seam 不清”的地方；
3. 生成 HTML 报告，给出候选；
4. 你选一个，它继续 grill 你，直到方案清晰。

### 8.4 示例：交接给下一个 session

```text
$handoff
```

产出是一份 Markdown，包含：

- 当前目标；
- 已完成的工作；
- 未决问题；
- 关键文件/命令；
- 下一步建议。

下一个 session 直接读这份文档，不用重新翻聊天记录。

---

## 9. 最佳实践

1. **先装 3 个，不要装 30 个。**  
   推荐起点：`grill-with-docs`、`tdd`、`code-review`。用顺了再加 `to-spec`、`to-tickets`、`implement`。

2. **非平凡改动，先 grill 再写代码。**  
   这是整套东西回报最高的动作。10 分钟的拷问，可能省掉 2 小时的返工。

3. **测试只写在预先约定的 seam。**  
   不要让 agent 随便找地方写测试。先问：“公共接口是什么？哪些 seam 值得测？”再动手。

4. **一次只做一条 tracer bullet。**  
   不要“先写所有测试，再写所有实现”。垂直切片，每条都端到端可验证。

5. **维护 GLOSSARY.md。**  
   新术语出现时，让 `domain-modeling` 或 `grill-with-docs` 同步更新。术语表是给 agent 的长期记忆。

6. **Review 分两轴。**  
   规范问题和需求问题不要混在一起看。先看 Standards，再看 Spec，或者让 `code-review` 并行跑。

7. **上下文到 60%–70% 就 handoff。**  
   不要等到 context 满了才交接。`handoff` 产出的文档比聊天记录更可复用。

8. **给 git 加闸门。**  
   在 `AGENTS.md` 里写清楚“未经同意不要 commit/push”。`implement` 默认会提交，这条规则能防止意外。

9. **不要同时装插件版和手动版。**  
   重复技能会污染选择器和 context。

10. **定期更新，读 changelog。**  
    上游技能会变。更新后跑一次 `$ask-matt` 或看 README，确认流程没有大改。

11. **保留人的判断。**  
    `code-review` 的 smell 是启发式，不是硬性违规；`improve-codebase-architecture` 是 survey，不是 rescue。最终拍板的是你。

---

## 10. 故障排查

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| `$` 选择器里没有技能 | 安装后没开新 session；技能不在扫描路径 | 重开 Codex；检查 `.agents/skills` 或 `~/.agents/skills`；`codex plugin list` |
| `codex plugin` 命令不存在 | Codex 版本太旧 | `codex update`；或改用手动复制 |
| `codex plugin add` 报错 | 当前版本子命令不同 | 用 `/plugins` 浏览器；或 `codex plugin --help` 查语法 |
| 同一个技能出现两次 | 插件版和手动版同时存在 | 删掉 `.agents/skills/` 副本，或卸载插件 |
| 技能不会自动触发 | 它是 user-invoked | 用 `$skill-name` 显式调用 |
| `implement` 没有自动调 `tdd` | Codex 没有对应的 Skill 工具，或跨技能调用失败 | 手动补 `$tdd`；或在提示里明确“先按 tdd 流程” |
| `implement-spec` / `code-review` 没有并行 | 当前环境没有 sub-agents | 会退化为串行；仍然可用，只是慢 |
| `implement` 自动 commit 了 | SKILL.md 默认行为 | 在 `AGENTS.md` 加“未经同意不要 commit/push”；不要自动 revert，先问用户 |
| `gh` / `glab` 报错 | 没安装或没登录 | 安装并 `gh auth login` / `glab auth login`；或改用 local markdown |
| Windows 上 `wizard` 跑不起来 | 它生成的是 bash 脚本 | 用 WSL 或 Git Bash |
| 技能列表警告“太多技能” | 初始列表预算不够 | 禁用不用的技能；或调 `skills.max_context_tokens` |
| IDE 扩展里装不了插件 | IDE 扩展不支持 plugins | 手动复制到 `.agents/skills/` |
| 技能更新后行为变了 | 上游修改了流程 | 读 changelog；必要时 pin 到某个 commit 或复制稳定版本 |

### 10.1 技能到底装在哪？

按优先级检查：

```text
<repo>/.agents/skills/          # 仓库级，最常用
<repo>/../.agents/skills/       # 上级目录
~/.agents/skills/               # 用户级
/etc/codex/skills/              # 系统级
```

Codex 会从当前工作目录向上扫描到仓库根目录。所以如果你在子目录里启动 Codex，仍然能找到仓库根的 `.agents/skills/`。

### 10.2 怎么确认插件装上了？

```bash
codex plugin list
codex plugin marketplace list
```

然后在 Codex 里：

```text
/skills
```

如果只看到内置技能，看不到 `grill-with-docs`，说明插件技能没有加载，先重开 session。

---

## 11. 安全与边界

1. **Skills 是可执行指令。**  
   它们会告诉 agent 读文件、跑命令、改代码。安装前至少扫一眼 `SKILL.md` 和 `scripts/`。

2. **保持 sandbox 和 approval。**  
   不要为了省事开 `--yolo`。Codex 的 sandbox、approval policy 是你最后一道防线。

3. **插件 hooks 要 review。**  
   插件可以包含 hooks。安装/启用时确认你信任它的来源和行为。

4. **不要把密钥写进 skill 文件。**  
   用环境变量或项目的 secret 管理。skill 文件会进 git，别把 token 写进去。

5. **生成的代码仍然要 review。**  
   `code-review` 能帮你分流问题，但不能替代你对业务正确性的判断。

6. **不要让 agent 自动 push。**  
   在 `AGENTS.md` 里加闸门。涉及 `git commit` / `git push` / `reset` / `clean` 等操作，先人工确认。

7. **保留回滚路径。**  
   大改动前开分支或 worktree；确认 diff 可控再合并。

---

## 12. 参考

### 上游仓库

- [mattpocock/skills](https://github.com/mattpocock/skills) — 技能集合、README、安装说明
- [tdd/SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/tdd/SKILL.md) — 红绿循环、seam、反模式
- [code-review/SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/code-review/SKILL.md) — Standards + Spec 双轴
- [to-tickets/SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/to-tickets/SKILL.md) — tracer bullet、blocking edges
- [grilling/SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md) — 设计树、frontier、分轮提问
- [setup-matt-pocock-skills/SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/setup-matt-pocock-skills/SKILL.md) — 首次配置流程

### OpenAI 官方文档

- [Build skills](https://developers.openai.com/codex/skills) — Codex 技能加载位置、调用方式、`agents/openai.yaml`、context 预算
- [Plugins](https://developers.openai.com/codex/plugins) — Codex CLI 插件浏览器、插件包含的组件
- [Package your plugin](https://developers.openai.com/plugins/build/plugins) — `codex plugin marketplace add`、marketplace 格式、repo/personal marketplace
- [Developer commands](https://learn.chatgpt.com/docs/developer-commands?surface=cli) — `codex plugin`、`codex review` 等命令参考

### 版本说明

本手册基于 2026-11-29 的仓库和 Codex 文档编写。Codex 的插件/skills 机制仍在演进，命令和行为可能变化；遇到不一致时，以 `codex --help`、`codex plugin --help` 和官方文档为准。

---

## 附：一页速查卡

### 安装与验证

```text
codex plugin marketplace add mattpocock/skills
codex plugin add mattpocock-skills@mattpocock

codex → /skills → $
```

### 首次配置

```text
$setup-matt-pocock-skills
```

### 主流程

```text
$grill-with-docs → $to-spec → $to-tickets → $implement → $code-review → $pr
```

### 常用场景

| 场景 | 命令 |
| --- | --- |
| 难 bug | `$diagnosing-bugs` |
| 架构巡检 | `$improve-codebase-architecture` |
| 上下文交接 | `$handoff` |
| 大工程 | `$wayfinder` |
| 不确定 | `$ask-matt` |

### 关键约束

- 非平凡改动先 grill；
- 测试写在 seam；
- 未经同意不 commit/push。
