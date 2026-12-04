# 贡献指南 · Contributing

使用 Windows x64、Node.js 24、MSVC、WebView2 和 Rust 1.99.1。提交小范围 PR，在描述里写明验收条件、实跑命令、数据与兼容性影响。测试仅用合成资料。

## 桌面构建与迁移测试

在仓库根目录运行 PowerShell 7。

```powershell
npm ci
npm run test:ui --workspace=@mianjingbao/desktop
npm run build:ui --workspace=@mianjingbao/desktop
$env:MJB_MIGRATION_FIXTURE_ROOT = ./scripts/New-MigrationTestFixtures.ps1
cargo +1.99.1 fmt --check --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo +1.99.1 clippy --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo +1.99.1 test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets
```

夹具写入 repo 内的 `testdata/g2-maintenance`。输出位置已存在时拒绝覆盖，使用 `-Name g2-new-check` 选择另一空路径。历史测试夹具仍可由测试默认位置读取。

[Legacy 验证](docs/LEGACY.md)与桌面验证分别运行。发布安装、旧版升级、卸载、重启回读与厂商联网需要各自的证据。签名资产专用的 `scripts/Test-WindowsInstalledRelease.ps1` 应在脚本要求的独立账户下使用。对公开未签名包需在专用 Windows 测试账户中使用合成资料实测，并记录包 SHA-256、系统版本和每项结果。

Security reports go to [SECURITY.md](SECURITY.md). Keep résumés, databases, backups, logs, and keys out of patches.
