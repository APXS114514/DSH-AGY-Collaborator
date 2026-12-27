# agy-dsh-collab 安装说明（测试包 v{{VERSION}}）

把 **Google Antigravity** 与本机 **DeepSeek Harness (DSH)** 连起来：Antigravity 主会话 / 子代理 / `/swarm` worker 可以**按需**把重度编码、并行任务派给 DSH 成员，并在右侧 **DSH Collab** 侧边栏实时查看。

## 0. 前置条件

| 依赖 | 说明 |
| :--- | :--- |
| Google Antigravity | 已安装并至少启动过一次 |
| Node.js ≥ 18（推荐 22+） | 用来运行安装脚本和 MCP Server |
| DeepSeek Harness | Windows 可直接用 Desktop，也支持已安装的 npm CLI。请先在 DSH 配好模型与 API Key |
| pnpm（仅安装 DSH Web 展示板时需要） | `npm i -g pnpm` |

## 1. 一键安装

解压后进入本目录：

- **Windows**：双击 `install.cmd`（只装 Antigravity 插件），或双击 `install-all.cmd`（同时装 DSH Web UI 展示板）
- **macOS / Linux**：`./install.sh` 或 `./install.sh --all`
- 通用：`node install.mjs [--all]`

先看看会做什么而不改动任何文件：`node install.mjs --all --dry-run`

Windows 下会自动查找 Desktop，无需添加 PATH 或单独安装 npm CLI。已安装的兼容 npm CLI 优先。安装器会尝试在临时目录中进行 SDK 握手，不调用模型。升级会保留 MCP 自定义环境变量。若已有自定义启动设置，安装器会跳过握手，避免执行配置文件中的命令。

安装内容：

1. **Antigravity 插件** → `~/.gemini/config/plugins/agy-dsh-collab`（MCP Server、`/dsh-collab` 等技能、规则、DSH Collab 侧边栏、像素风图标）
2. **（可选 `--all`）DSH Web UI「AGY 协同」展示板** → 复制到 `~/.dsh/plugins-local/dsh-agy-collab-board` 并挂载到 `web` profile。
   安装前会自动备份 `package.json` / `pnpm-lock.yaml`，安装后用 `dsh --profile web --dump-config` 校验（必须退出码 0 且无警告），任一步失败**自动回滚**。

## 2. 安装后怎么确认成功

1. 重启 Antigravity（或刷新 Customizations 页面）→ 插件列表出现 **DSH Collab Executor** 且已启用。
2. 新开对话，输入 `/dsh`，应能补全 `/dsh-collab`；右上角 `+ → Plugins → DSH Collab` 可打开侧边栏。
3. 在 **DSH Collab → Models → 检测 SDK** 查看运行来源、版本和握手结果。模型列表和凭据就绪状态单独显示。仅在 MCP 配置中设置的自定义命令不会传给侧边栏。
4. 装了展示板的话：重启 `dsh web` 并 Ctrl+F5，左侧出现「AGY 协同」面板。

## 3. 数据与安全

- 协作产生的所有数据（任务日志、消息板、worktree、会话模型池）都放在 `AGY_DSH_COLLAB_HOME`，**不会写进 `~/.dsh/sessions`，也不会污染你的项目仓库**。
  默认 `~/.dsh-agy-collab`；想改位置就设环境变量 `AGY_DSH_COLLAB_HOME`。
- API Key 只从你本机 `~/.dsh/.credentials.yaml` / `.env` 只读获取，且每次只把当前所选渠道的那一个 Key 放进 DSH 子进程内存；本安装包不含任何密钥。
- `danger-full-access`（完全权限）需要你明确同意，模型不会自行提权。

## 4. 常见问题

- **找不到 DSH**：确认 Desktop 安装完整，或设置 `AGY_DSH_ROOT` 指向 `@deepseek-ai/dsh` 的 npm 包目录。自定义 `AGY_DSH_SDK_COMMAND` 需包含 `--profile sdk`。更改环境后重启 Antigravity。
- **`pnpm install` 失败**：先手动在 `~/.dsh/profiles/web` 里执行 `pnpm install` 看报错；安装器已自动回滚，不会留下半成品。
- **侧边栏空白/没出现**：重启 Antigravity；仍无请把 `~/.gemini/antigravity/sidecar_data/agy-dsh-collab/dsh_board/logs/sidecar.log` 发给我。
- **想卸载**：`node install.mjs --uninstall`（加 `--all` 同时卸载展示板）。协作数据目录不会被删除，如需清理请手动删除。

## 5. 反馈时请附上

操作系统与 Node 版本、侧边栏 SDK 检测结果、`MANIFEST.json` 里的 version、以及脱敏后的 sidecar 日志。
