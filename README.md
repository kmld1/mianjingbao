# 面经宝 MianJingBao

面向 Windows 和 macOS 的本地 AI 面试训练工具。简历与 JD → 岗位匹配 → 模拟面试 → 证据复盘 → 专项练习与换题复测。数据默认保存在你选择的本地资料库，不需要账号、云数据库或 Docker。

当前候选版本为 `v1.0.0`。产品范围见 [路线图](docs/ROADMAP.md)，界面与交互约定见 [DESIGN.md](DESIGN.md)。

## 下载与安装

v1.0.0 的安装包将在 Windows x64 和 macOS Apple Silicon 安装验收、签名与分发决策完成后通过 GitHub Releases 提供。安装前按对应发布说明核对 SHA-256、平台及签名状态。

安装不需要 Node、npm、Docker 或 `.env`。macOS 安装包必须在 macOS 主机上构建和实装验证；Windows 无法交叉生成可验收的 DMG。

## 第一次使用：从安装到一份复盘

### 1. 打开应用并选择资料库

首次启动会打开默认资料库。资料库保存 SQLite 数据库、Markdown 复盘和备份，模型密钥由操作系统凭据存储保存。通过侧栏「本地资料库」可以打开已有资料库、迁移到其他位置、备份、恢复或归档重置。

### 2. 连接模型

想先了解训练流程，可以在未连接模型时从工作台打开「查看离线训练样例」。内置样例用虚构作答展示如何找证据、确定练习目标和换题复测，不写入资料库。

工作台在模型未配置时会显示「连接模型」入口，直接进入设置中的模型连接。支持三类入口：

- **本地模型**：Ollama、LM Studio，或局域网中的本地服务。`localhost` 固定连接 IPv4 回环；其他主机名请填写私网 IP。
- **云端服务**：OpenAI、DeepSeek、通义千问、Kimi、智谱 GLM、豆包、硅基流动、Claude、Gemini。
- **自定义接口**：OpenAI Chat Completions 或 Anthropic Messages 兼容接口，需明确选择本地或云端范围。

保存连接不等于允许联网。云端服务需要单独确认；确认时会说明发送对象和内容范围。岗位匹配可能发送完整简历和 JD，模拟面试、训练评分和复盘生成会发送相关回答、题目、评分标准和证据片段。连接测试只发送固定短文本，失败不会自动改发到其他厂商。保存或测试失败时，编辑中的地址、模型和密钥不会被清空；简历/JD 草稿也会保存在资料库。

### 3. 用虚构样例走一遍

1. 打开 [虚构简历](docs/samples/fictional-resume.md) 和 [虚构 JD](docs/samples/fictional-jd.md)，分别粘贴到「简历」和「职位」页面。
2. 在「分析」中生成岗位匹配，查看差距和训练任务。
3. 完成一次模拟面试或训练中心任务，提交后查看反馈。
4. 在「历史」中打开自动生成的 Markdown 复盘；可参考 [虚构复盘样例](docs/samples/fictional-review.md) 的结构。
5. 在「成长」中查看证据、训练记忆和换题复测结果。

样例全部为虚构内容，不对应任何真实个人或公司。

## 数据、备份与迁移

资料库位置与内容：

- `mianjingbao-v3.db`：Tauri 版 SQLite 数据库。旧版数据库使用 `database/mianjingbao.db`。
- `reports/`：可阅读、可编辑的 Markdown 复盘。
- `backups/`：手动备份、升级前和恢复前备份。
- 模型凭据使用操作系统凭据存储。旧版资料库可能保留 `secrets.key`。

**备份与恢复**通过资料库页或安装包内附的 `mjb-cli` 执行。跨设备恢复前请检查备份的凭据状态。未携带可恢复凭据时，需要在目标设备重新配置模型连接。

**迁移资料库**（资料库页「迁移到新文件夹」）会复制整个资料库并逐文件校验，包含 `secrets.key`；原目录保留。迁移完成后应用重启，成功启动后才切换到新位置。

**归档并重置**会把整个当前资料库移到同级的 `data.removed-时间戳-随机ID` 文件夹，再创建空库并重启。归档包含数据库、`secrets.key`、Markdown 复盘和备份，不会自动删除。要找回，在「本地资料库」页点击「打开已有资料库」，选择该归档文件夹；新旧两份资料库都会保留。

SQLite 与密钥受操作系统账户和文件权限保护，不宣称数据库已加密。复制备份或使用云盘同步会扩大数据暴露范围。

## 手动更新

当前版本不包含自动更新。更新时：

1. 在资料库页创建一次备份。
2. 下载并运行新版本安装包，覆盖安装到原位置。
3. 启动后确认资料库仍指向原位置；如提示路径失联，使用「打开已有资料库」重新定位。

Windows 卸载默认不删除资料库；重装后可继续使用原数据。升级、卸载和重装对资料库的实际影响，以发布说明中的已验证范围为准。

## 反馈与安全问题

公开反馈只需要以下信息：

- 应用版本（「关于」页可见）和操作系统/架构。
- 可复现的最短步骤。
- 脱敏后的错误提示或截图；不要附真实简历、JD、回答、数据库、备份或密钥。

常规反馈请通过 [GitHub Issues](https://github.com/kmld1/mianjingbao/issues) 提交。安全问题请发邮件到 `mianjingbao@gmail.com`，标题注明「安全问题」。

## 从源码构建 v1.0.0

需要 Node.js `^20.19 || ^22.12 || >=24`、npm、Rust 和对应平台的 Tauri 构建工具链。在 Windows x64 和 Apple Silicon Mac 上分别生成原生安装包。

```sh
npm ci
npm run typecheck:ui --workspace=@mianjingbao/desktop
npm run test:ui --workspace=@mianjingbao/desktop
cargo fmt --check --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo clippy --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
```

```powershell
# Windows x64，生成 NSIS 安装包
npm run build:tauri --workspace=@mianjingbao/desktop -- --bundles nsis --ci -- --locked
```

```sh
# Apple Silicon，生成 APP 和 DMG
npm run build:tauri --workspace=@mianjingbao/desktop -- --bundles app,dmg --ci -- --locked
```

安装包位于 `apps/desktop/src-tauri/target/release/bundle/`。迁移与崩溃恢复回归需要验收包内的合成夹具。GitHub Actions 提供手动构建入口。

### 维护旧版 Electron 和 Next.js

```sh
npm ci
npm run setup      # 初始化本地开发库；无需部署环境或登录密钥
npm run dev        # 浏览器调试入口，http://localhost:3000
```

桌面运行时与打包：

```sh
npm run desktop:stage      # next build + 复制 standalone/public/migrations/脚本 + 资源审计
npx electron apps/desktop  # 未打包模式，使用 apps/desktop/stage

npm run desktop:pack:win   # Windows x64 NSIS，产物在 apps/desktop/release/
npm run desktop:pack:mac   # macOS Apple Silicon DMG，必须在 macOS 上执行
```

原生构建验证入口：

```sh
npm run verify:win   # typecheck + lint + test + Prisma validate + Windows 打包
npm run verify:mac   # typecheck + lint + test + Prisma validate + macOS 打包
```

桌面运行时使用 Electron 自带的 Node，不调用系统 Node/npm，不下载数据库引擎。应用只监听 `127.0.0.1` 的随机端口，并注入每次启动生成的高进程凭证；普通浏览器无法访问页面或业务 API。

## 当前验证状态

- **Windows x64**：可构建 NSIS 安装包；当前候选未签名，已完成本机解包运行与关键数据操作烟测。安装向导、升级和卸载重装的干净系统验收仍需在独立 Windows 环境复核。
- **macOS Apple Silicon**：构建配置和 CI 入口已就绪；本批交付没有 macOS 实机，未提供下载，也未验证 DMG 安装、Gatekeeper、签名或公证。
- **真实模型**：仓库内验证以本机模拟服务和流程测试为主；真实厂商连通性需要你自己的凭证逐家实测，不能由模拟服务替代。
- **许可证**：项目采用 [MIT 许可证](LICENSE)，版权署名为 kmld1。第三方组件声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 目录结构

- `apps/web`：旧版 Next.js 界面、业务 API、SQLite 与 AI Runtime。
- `apps/desktop`：桌面工作区，保留旧版 Electron 主进程和打包配置。
- `apps/desktop/src`：v1.0.0 React 界面与工作区交互。
- `apps/desktop/src-tauri`：v1.0.0 Tauri IPC、Rust 服务、SQLite 迁移和平台打包。
- `packages/ai`：Provider 注册表、transport、JSON 校验与提示词。
- `packages/types`：共享类型。
- `packages/contracts`：MJB-NEXT 前后端 IPC 契约（`mjb-next/1`）。
- `docs/ROADMAP.md`、`docs/samples/`：产品范围与虚构样例。
- `scripts/source-snapshot.mjs`：生成经过审计的公开源码候选，排除数据、密钥、日志和内部交接文档。

## 贡献

提交前运行：

```sh
npm run typecheck
npm run lint
npm test
npm run db:validate
git diff --check
```

不要提交 `data/`、数据库、备份、`secrets.key`、`.env`、日志或真实个人资料。安全问题请按上面的私下渠道报告。
