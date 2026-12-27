<p align="center">
  <img src="packages/agy-plugin/assets/logo.svg" alt="DSH-AGY-Collaborator" width="120" height="120" />
</p>

<h1 align="center">DSH-AGY-Collaborator</h1>

<p align="center">
  <strong>Antigravity × DeepSeek Harness — 按需多智能体协同编码插件</strong>
</p>

<p align="center">
  <a href="https://github.com/Saknutella/DSH-AGY-Collaborator/actions/workflows/ci.yml"><img src="https://github.com/Saknutella/DSH-AGY-Collaborator/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/Saknutella/DSH-AGY-Collaborator/releases"><img src="https://img.shields.io/github/v/release/Saknutella/DSH-AGY-Collaborator" alt="Latest Release" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> | 中文
</p>

**DSH-AGY-Collaborator**（`agy-dsh-collab`）将 **Google Antigravity** 与本机 **[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）** 运行时无缝连接起来。

让 Antigravity 继续掌控架构规划、深度推理、浏览器操作与最终验收，同时按需把重度多文件编码、并行子任务与后台 `/dsh-swarm` 蜂群协作派发给本机 DSH 会话——配套实时侧边栏仪表盘、内联 Diff、交互式拓扑图以及可选的 DSH Web UI 协同面板。

> [!NOTE]
> 兼容 DeepSeek Harness `0.2.x` 与 `0.3.0-rc.x`。所有协同运行数据均隔离保存在 `~/.dsh-agy-collab`，绝不写入 `~/.dsh/sessions`，也不会污染你的目标项目仓库。

## 核心特性

- **按需派单与异步蜂群** — 通过 `/dsh-collab` 派发聚焦编码任务，或使用 `/dsh-swarm` 在后台并行调度多个 DSH Worker，通过共享消息板协同，并在需要决策或验收时自动唤醒主会话。
- **多渠道模型池** — 自动只读发现你已在 DSH 中配置的各渠道与模型，可在侧边栏按会话勾选可用模型并设置思考深度。
- **实时可视化工作台** — 在 Antigravity 原生 **DSH Collab** 侧边栏中查看实时时间轴、文件 Diff、Token 统计、成员名册以及 **Sonar / Lineage / Board** 交互视图，也支持在 `dsh web` 中挂载可选的 **AGY Collab** 面板。
- **默认隔离与安全门禁** — 只读加载本机凭据、支持按需开启 Git Worktree 隔离并行修改，高危操作严格交由用户审批。

<p align="center">
  <img src="assets/whale-pod.svg" alt="像素小鲸鱼家族 — Boss、10+1 部门主管与 Worker 状态" width="840" />
</p>

## 快速开始

**前置条件：** 已安装 Google Antigravity、Node.js ≥ 18（推荐 22+），以及已配置好 API Key 的 [`@deepseek-ai/dsh`](https://github.com/deepseek-ai/deepseek-harness)。（仅在源码构建或安装可选的 DSH Web UI 面板时需要 `pnpm`。）

### 从 Releases 安装

前往 [GitHub Releases](https://github.com/Saknutella/DSH-AGY-Collaborator/releases) 下载最新压缩包（版本更新记录见 [CHANGELOG.md](CHANGELOG.md)），解压后运行：

- **Windows**：双击 `install.cmd`（仅安装 Antigravity 插件）或 `install-all.cmd`（同时安装 DSH Web UI 面板）
- **macOS / Linux**：`./install.sh` 或 `./install.sh --all`

安装后重启 Antigravity（若带 `--all` 安装则同时重启 `dsh web`）。卸载可执行 `node install.mjs --uninstall`（加 `--all` 一并卸载 Web UI 面板）。

### 从源码安装

```bash
git clone https://github.com/Saknutella/DSH-AGY-Collaborator.git
cd DSH-AGY-Collaborator
pnpm install
pnpm run build
node scripts/install-agy-plugin.mjs
```

## 使用方式

- **`/dsh-collab <任务>`** — 使用当前会话已勾选的模型池派发编码任务（支持单次覆盖 `model=...` 与 `effort=...`）。
- **`/dsh-swarm <目标>`** — 在后台异步运行并行 DSH Worker，不阻塞当前 Antigravity 主会话。
- **DSH Collab 侧边栏** — 在 Antigravity 插件面板中打开，实时查看执行过程、文件 Diff、模型池配置与共享板讨论。

## 本地开发

```bash
pnpm run build        # 构建全部工作区包
pnpm run typecheck    # TypeScript 类型检查
pnpm test             # 运行单元测试与集成测试
pnpm run smoke:mock   # 离线协议与隔离冒烟测试
pnpm run package      # 在 release/ 下生成可分发压缩包
```

如需自定义数据存放路径，可通过环境变量 `AGY_DSH_COLLAB_HOME` 覆盖默认的 `~/.dsh-agy-collab`。
