# 面经宝桌面应用

当前应用由 Tauri 2、React 19、TypeScript、Rust 和 SQLx SQLite 构成。`src` 是界面，`src-tauri` 负责 IPC、权限、模型请求、存储、系统窗口和维护工具。共享类型在 `packages/contracts`。旧 Electron 启动器、Next.js 和 Prisma 保留用于旧库和回归测试。仓库根目录的 `npm run build` 构建旧 Web 应用。

## 从仓库根目录构建

使用 Node.js 24 或已验证的 26、npm、Rust 1.100.0 和锁文件。Apple Silicon 上需要 Xcode 或 Command Line Tools 提供的 Swift 编译器和 macOS 26 或更新 SDK。Windows x64 使用 MSVC、WebView2 和 [Tauri 前置环境](https://v2.tauri.app/start/prerequisites/)。

```sh
npm ci
npm run dev:tauri -w apps/desktop
# 退出开发模式后，按平台选择
bash scripts/package-macos.sh
npm run build:tauri -w apps/desktop -- --bundles nsis --no-sign --ci -- --locked
```

Mac 产物在 `apps/desktop/src-tauri/target/release/bundle/dmg`。脚本会校验架构、应用、内置 CLI 与本机开发路径，创建并临时签名 DMG，最后计算摘要。另一次构建可设置新的 `MJB_OUTPUT_DIR`。临时签名不含开发者证书和公证票据。语音识别需要 macOS 26 以上且已有相应语言资源。

## 回归

```sh
npm run typecheck:ui -w apps/desktop
npm run test:ui -w apps/desktop
npm run build:ui -w apps/desktop
cargo fmt --check --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo clippy --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets
```

完整迁移测试需先按 [CI](../../.github/workflows/ci.yml) 的 Create synthetic migration fixtures 步骤在独立的 `testdata` 生成 Prisma 夹具。SQLx 历史迁移必须保留 LF。不要复用个人库。专用测试标识和标准输入驱动只在 `qa-native` 特性下编译，禁止打包。

维护程序支持 `status`、`recover`、`backup --out`、`restore --backup --target`，每条命令都需要 `--library`。还原前核对校验清单，选择独立空目录。不要通过命令行参数传递密码。详见[验证指南](../../docs/VERIFICATION.md)。
