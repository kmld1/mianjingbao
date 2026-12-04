# 面经宝 MianJingBao

简体中文 · [English](README_EN.md)

本地优先的 AI 面试训练工具。把简历和职位要求转化为训练计划，用作答和复盘证据追踪进步。

Windows x64 · Tauri 2 / Rust / React / TypeScript / SQLite / SQLx · [v1.0.0 下载](https://github.com/kmld1/mianjingbao/releases/tag/v1.0.0)

## 核心流程

- 简历与 JD → 岗位匹配 → 模拟面试 → 证据复盘 → 专项练习与换题复测。
- 本地资料库、Markdown 复盘、版本迁移、备份恢复和归档重置。
- 模型设置支持本地、云端、自定义连接，云端请求需要单独授权。

首次启动打开默认资料库。可在「本地资料库」打开已有资料库，或迁移到新目录。先看内置复盘样例，再用[虚构简历](docs/samples/fictional-resume.md)和[虚构 JD](docs/samples/fictional-jd.md)走一遍。生成分析和模拟面试需要可用模型连接，离线可读[复盘示例](docs/samples/fictional-review.md)。

## 安装

Windows x64 的正式安装包为 `MianJingBao_1.0.0_x64-setup.exe`。需要 WebView2 和机器级安装权限。安装包未签名，SmartScreen 或本机应用控制策略可能提示或阻止运行。使用 `Get-FileHash -Algorithm SHA256 .\MianJingBao_1.0.0_x64-setup.exe` 与发行页 `SHA256SUMS.txt` 核对。升级前备份，升级或重装后确认资料库位置。卸载默认保留资料库。

## 架构

```mermaid
flowchart LR
  UI[React / Vite] --> IPC[Tauri IPC / mjb-next contract]
  IPC --> S[Rust application services]
  S --> DB[(SQLx / SQLite)]
  S --> F[Reports / backups / migrations]
  S --> P[Provider validation and transport]
  P --> K[OS credential store]
  P --> M[Configured model endpoint]
```

## 源码构建与测试

源码开发使用 Node.js 24 x64、MSVC Build Tools、WebView2 与 Rust 1.99.1。正式桌面入口在 `apps/desktop/src` 和 `apps/desktop/src-tauri`。根目录 `npm run dev`、`npm run build` 和 `npm test` 属于 [Legacy Electron / Next.js](docs/LEGACY.md)。

```sh
npm ci
npm run dev:tauri --workspace=@mianjingbao/desktop
npm run build:tauri --workspace=@mianjingbao/desktop -- --target x86_64-pc-windows-msvc --bundles nsis --no-sign --ci -- --locked
```

`npm run test:ui --workspace=@mianjingbao/desktop` 检查前端。Rust 测试需要[合成迁移夹具](CONTRIBUTING.md)。CI 构建包和模拟服务检查与真实厂商及安装生命周期验收各自独立。

## 安全、隐私与已知限制

资料库包含 SQLite、Markdown 复盘和备份。数据库和普通备份未加密，应用凭据保存在操作系统凭据存储。可在资料库页备份、恢复或迁移。归档重置会把现有资料库移到同级归档目录再初始化空库，后续可使用「打开已有资料库」重新打开归档。跨机之前请核对备份类型、报告与密钥迁移方式。

保存云端连接后需单独授权。岗位匹配可能发送完整简历和 JD。模拟面试、训练评分与复盘会发送相应回答、题目、评分标准和证据片段。连接测试只发送固定短文本，失败后不会自动切换厂商。真实厂商支持以已验证端点为准，模拟服务测试只检验协议及故障分支。当前版本手动更新。

项目处于维护阶段。后续范围见[路线图](docs/ROADMAP.md)，参与方式见[贡献指南](CONTRIBUTING.md)，安全问题请通过[私下报告渠道](SECURITY.md)提交。

采用 [MIT 许可证](LICENSE)。依赖及许可见[第三方声明](THIRD-PARTY-NOTICES.md)。
