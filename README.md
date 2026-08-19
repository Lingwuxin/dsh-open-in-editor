# dsh-open-in-vscode

一个 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) **正式组合插件**（dual-face / composite plugin，纯 JavaScript、无构建步骤）：把 Web GUI 里所有文件路径链接（工具卡片、产出文件、markdown 路径）的点击行为，从"操作系统默认打开方式"改为"用 `code` CLI 在 VS Code 中打开"，并支持**按文件后缀配置不同的打开程序**（如 `.md` 用 Typora、`.pdf` 用 Okular），设置面板提供三种窗口模式和规则概览。

## 解决什么问题

DSH 原生点击文件链接走 `host.openPath`：macOS `open` / Windows `Invoke-Item` / Linux `xdg-open`（WSL 下经 `wslpath -w` 转成 UNC 路径交给 Windows）。对代码文件这意味着每次都按文件关联新起一个 VS Code 进程/窗口；在 WSL + Remote-WSL 场景下，UNC 路径与已打开的项目窗口路径体系不匹配，更是几乎必然开新窗口。

本插件在 Client 侧拦截 `workspaces.openPath`（所有文件链接点击的唯一汇聚点），改由 Host 侧执行：

```
code --reuse-window --goto <path>     # 文件
code --reuse-window <path>            # 目录
```

WSL 中的 `code` 会走 VS Code Server 通道，直接在已打开的 Remote-WSL 窗口里复用标签页。任何一步失败（找不到 `code`、非零退出等）都会**自动回退**到系统默认打开方式。

## 窗口模式（设置面板 → 常规）

| 模式 | 行为 |
| --- | --- |
| 总是新窗口 | `code --new-window` |
| 复用当前窗口（默认） | `code --reuse-window` |
| 同项目复用，否则新窗口 | 文件位于任一已注册 DSH 工作区内则 `--reuse-window`，否则 `--new-window` |

> 窗口模式只作用于内置的 `code` 打开方式；命中后缀规则的程序完全由规则的 `args` 决定。

## 按文件后缀自定义打开程序

编辑 `~/.dsh/open-in-editor.json`（可用环境变量 `DSH_OPEN_IN_EDITOR_CONFIG` 改路径；设置面板里有"在 VS Code 中编辑规则配置"按钮可直接打开，完整示例见仓库根目录 `open-in-editor.example.json`）：

```json
{
  "rules": [
    { "extensions": [".md", ".markdown"], "command": "typora", "args": ["$path"] },
    { "extensions": [".pdf"], "command": "okular", "args": ["$path"] }
  ]
}
```

- `extensions`：后缀列表，大小写不敏感，带点不带点均可。
- `command`：可执行程序名（按 `PATH` 解析）。
- `args`：参数模板；`$path` 会被替换为文件路径，若所有参数都没有 `$path`，路径会自动追加到末尾。
- **匹配顺序**：规则按声明顺序逐条尝试，程序不存在或非零退出会自动降级到下一条规则 → 内置 `code` → 系统原生打开方式。规则只作用于文件，目录始终用 `code` 打开。
- 配置文件**每次点击都会重新读取**，保存即生效，无需重启。设置面板的规则概览在打开设置页时刷新。

## 安装

插件是一个普通 npm 包，装进 profile 后在 patch 层挂载一行即可（以 `web` profile 为例）：

```sh
# 1. 把包安装进 profile（github、npm 包名、本地目录均可）
dsh plugin --profile web add github:Lingwuxin/dsh-open-in-editor

# 2. 在 profile 的 patch 层（~/.dsh/profiles/web/cordis.patch.yml）挂载插件行
```

```yaml
# ~/.dsh/profiles/web/cordis.patch.yml
- insert:
    - id: open-in-vscode
      name: dsh-open-in-vscode
```

重启 `dsh web` 后生效：Host 半由 Loader 直接挂载，浏览器半由 `dsh-client-modules` 扫描同一插件行后经 `/plugins/open-in-vscode/client.js` 下发。

## 工作原理

- **Host 半**（`lib/index.js`）：`OpenInEditorGateway` 继承 `TypertRemoteService`，注册 Cordis 服务 `openInEditor`；`open` / `describe` 方法带 `Remote` 标记，API Gateway 通过 SRC 模式（活的 Service 绑定 + 方法标记）直接暴露 `openInEditor/open` 与 `openInEditor/describe` 端点，无需生成的 `./typert` 构件。`open` 内用 `ctx.get('fs')` 判断文件/目录、用 `ctx.get('workspaceRegistry')` 判断"同项目"，按"后缀规则 → 内置 code"的顺序通过 `ctx.get('subprocess')` 尝试启动；`describe` 读取 `~/.dsh/open-in-editor.json` 返回规则概览（Node 直读，不走沙箱 fs，每次调用重新解析）。
- **浏览器半**（`lib/client.js`）：遵循平台 client bundle 的 `window.__ModuleLoader__.load` 工厂格式（仅 require 平台种子模块 `react`）。`apply` 中通过 `ctx.remote.$mount()` 挂载手写的 `TYPERT_REMOTE` 贡献（严格 codec 只需 zod 兼容的 `parse` 接口，因此无需打包 zod），然后包装 `workspaces.openPath`：点击时先走 Remote 调用 `openInEditor/open`，失败回退原实现；并在 `settings.general.item` Slot 注册设置行（窗口模式三选一 + 后缀规则概览与"编辑配置"按钮）。
- **包形态**（`package.json`）：`main` 指向 Host 半，`exports["./client"]` 指向浏览器半，`dsh.client` 声明浏览器半的加载顺序边（inject）与平台——与仓库内建的 dual-face 插件（如 `dsh-api-gateway`、`dsh-client-ui-*`）同一形态。

## 与动态插件的区别

| | 动态插件（cordis_define/cordis_run） | 本仓库（正式组合插件） |
| --- | --- | --- |
| 生命周期 | 进程内、会话级，重启即失效 | 装进 profile，随 DSH 永久生效 |
| RPC | 动态运行时注入的 `host.call` | 正式 Typert Remote（SRC 发现 + 手写严格 codec） |
| 安装 | 需要 Agent 会话执行 define + run | `dsh plugin add` + 一行 patch |
| 授权 | 首次运行需 UI 批准 Client 包 | 无额外授权步骤 |

## 限制

- 窗口模式选择保存在页面内存中，刷新页面后回到默认的"复用当前窗口"（后缀规则在配置文件里，不受刷新影响）。
- "同项目"的判断依据是 DSH 工作区注册表，并非真正读取 VS Code 已打开的文件夹列表。
- 后缀规则中的 GUI 程序如果以非零码退出（部分程序 detach 后仍占终端），会被视为失败并降级到下一条；必要时在 `args` 里自行加 `--` 或包装脚本。
- 改动本包源码后，若以 `github:` / `file:` 依赖安装需要重新 `dsh plugin --profile web add <源>` 并重启。

## License

MIT
