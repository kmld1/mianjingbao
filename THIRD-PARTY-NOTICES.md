# 第三方组件与许可声明

## Tauri 桌面版 1.1.1

应用沿用 MIT 许可。界面使用 React、React DOM、React Router、TanStack Query、Lucide 与 Tauri JS API。原生层包括 Tauri、SQLx、SQLite、Tokio、Rustls、keyring 和 pdf-extract 等。精确版本见 [npm 锁文件](package-lock.json) 和 [Cargo 锁文件](apps/desktop/src-tauri/Cargo.lock)。可运行 `cargo metadata --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --format-version 1` 核对逐包许可。Apple 系统框架由操作系统提供。模型文件不随包分发。

## 历史 Electron 版本

以下打包目录、依赖收集方式和运行时声明适用于原 Electron 构建。


面经宝包含并使用以下开源软件。各组件仍受其原始许可证和版权声明约束。安装包的 `resources/licenses/` 目录包含按 `package-lock.json` 生产依赖生成的许可证文本索引与副本；安装包根目录另含 Electron 的 `LICENSE.electron.txt` 和 Chromium 的 `LICENSES.chromium.html`。

## 直接依赖

| 组件 | 版本 | 许可证 |
| --- | --- | --- |
| Electron | 45.2.2 | MIT |
| electron-builder | 26.18.0 | MIT |
| Next.js | 16.4.5 | MIT |
| React / React DOM | 19.2.4 | MIT |
| Prisma CLI | 7.10.1 | Apache-2.0 |
| @prisma/client / @prisma/adapter-libsql | 7.8.0 | Apache-2.0 |
| @libsql/client | 0.17.3 | MIT |
| next-intl | 4.11.1 | MIT |
| @base-ui/react | 1.4.1 | MIT |
| lucide-react | 1.14.0 | ISC |
| recharts | 3.8.1 | MIT |
| sonner | 2.0.7 | MIT |
| zod | 4.6.7 | MIT |
| openai | 6.37.0 | Apache-2.0 |
| mammoth | 1.12.0 | BSD-2-Clause |
| pdf-parse | 2.4.5 | Apache-2.0 |
| html-to-image | 1.11.13 | MIT |
| iconv-lite | 0.7.3 | MIT |
| class-variance-authority | 0.7.1 | Apache-2.0 |
| clsx | 2.1.1 | MIT |
| tailwind-merge | 3.5.0 | MIT |
| tw-animate-css | 1.4.0 | MIT |

## 打包运行时

- Electron 安装包根目录含 `LICENSE.electron.txt` 与 `LICENSES.chromium.html`，分别覆盖 Electron 和 Chromium 及其第三方组件。
- `resources/licenses/THIRD-PARTY-LICENSES.md` 按最终运行时及前端打包组件的生产依赖列出名称、版本、许可证和文本位置；`resources/licenses/licenses/` 保存各包自带的许可证原文。
- 收集范围包含工作区嵌套依赖（如 `apps/web/node_modules/pdf-parse`）和实际分发的 libSQL 组件。包内没有许可证文件的组件使用 `scripts/license-overrides.json` 登记的上游原文或对应许可证的标准文本，来源逐项列在索引中。
- `pdf-parse` 2.4.5 使用 `pdfjs-dist` 5.4.296 解析 PDF；安装包许可目录包含其 Apache-2.0 文本，并在对应目录的 `NOTICE` 中保留 Mozilla Foundation 的 PDF.js 版权声明。
- 应用图标由本项目提供，未使用第三方图标素材；界面图标来自 `lucide-react`（ISC）。

## 开发依赖

TypeScript、ESLint、Tailwind CSS、Vitest 等开发依赖仅用于构建与测试，不随桌面运行时发布；其许可证见各 npm 包。

## 项目许可证

面经宝本体采用 MIT 许可证，版权署名为 kmld1。完整文本见仓库根目录的 `LICENSE`，打包时复制到 `resources/licenses/PROJECT-LICENSE.txt`。
