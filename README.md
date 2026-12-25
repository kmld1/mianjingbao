# 面经宝 · MianJingBao

一款本地优先、免注册的个人面试训练工具。把简历和职位要求放在一起，练习回答，查看对应的原句，再换一道题验证是否真的讲清楚了。支持中文和英文。采用 MIT 许可。

[下载 macOS arm64 磁盘镜像](https://github.com/kmld1/mianjingbao/releases/download/v1.1.1/MianJingBao_1.1.1_macOS_arm64.dmg) · [SHA-256 校验清单](https://github.com/kmld1/mianjingbao/releases/download/v1.1.1/SHA256SUMS.txt) · [发行说明](https://github.com/kmld1/mianjingbao/releases/tag/v1.1.1) · [Windows x64 下载](https://github.com/kmld1/mianjingbao/releases/tag/v1.0.0)

> **Mac 版使用免费的 ad-hoc 临时签名，没有 Apple 认证发布者，未经公证。** macOS 可能阻止打开。核对来源和摘要后，参考 [Apple 关于安全打开应用的说明](https://support.apple.com/zh-cn/102445)。不得绕过组织的设备管理限制。也可以[从源码构建](apps/desktop/README.md)。

![Mac 原生工作台，使用虚构的检索岗位](docs/screenshots/workbench.png)

## 安装与支持范围

**已安装 1.1.0 的 Mac 用户请升级。** 该版在草稿写入失败时退出可能丢失尚未保存的内容。请先确认保存成功，再退出并安装 1.1.1。新版本会在写入失败时保留窗口，允许取消退出或重试。

| 系统 | 安装包 | 说明 |
| --- | --- | --- |
| macOS Apple Silicon | 1.1.1 DMG | 本机验证为 M4、16 GB、macOS 27.4。未认证 Intel 和其他系统版本 |
| Windows x64 | 1.0.0 NSIS | 保留历史安装包和校验清单。1.1.1 的 Windows 构建用于源码回归和迁移验证 |

在下载目录运行 `shasum -a 256 -c SHA256SUMS.txt`。校验成功后打开 DMG，将面经宝拖到「应用程序」，弹出镜像，从「应用程序」启动。安装包包含程序和维护工具，不需要安装 Node.js、Rust 或数据库服务。模型由用户自行选择，服务商可能收费。

## 第一轮练习

1. 在工作台打开离线样例。样例使用虚构材料，不会写入个人训练记录。
2. 在「岗位准备」导入[简历](docs/samples/fictional-resume.md)和[职位说明](docs/samples/fictional-jd.md)。拖入 TXT、Markdown、DOCX 或有文本层的 PDF，核对提取结果后保存，建立岗位档案。
3. 在「设置」选模型，测试连接。可接入 Ollama、LM Studio、本机兼容接口或云服务。岗位分析会用到选定的简历和 JD。远程请求需要授权，历史片段单独控制。
4. 开始模拟面试。可以先答完再看点评。语音输入需要本机已安装的听写资源和麦克风授权，转写后先核对再提交。也可全程使用键盘。
5. 在「历史」按日期或关键词找到复盘，选取一句需要改进的原话，写下训练目标。先改写原题，再换题或安排延迟复测。Markdown 可以导出到自己的笔记目录。

![换题练习的原题、作答和反馈](docs/screenshots/training.png)

## 教练如何使用记忆

在「成长」或「设置」开启当前资料库的个性化，选定岗位、面试日期和反馈风格。训练原句可以用于调整练习，长期事实须经本人确认。只说一次“团队完成了检索”不会形成持续结论。两次独立回答仍没有说清分工时，教练会追问个人贡献。更正为“我只负责接口”后，追问会转向接口边界和验证方法。

展开「为什么推荐这道题」查看依据。换题结果要有可比的评分规范和评测来源。证据不足时显示待验证。两次不同题的改善、延迟复测与反例会影响下一次训练。可停用练法、切回旧版本，也可直接输入“以后先让我答完再点评”。

![教练记忆与证据入口](docs/screenshots/coach.png)

可以搜索、暂停、拒绝、更正、导出或删除记忆，关闭个性化，或开启无记录的临时练习。忘记教练结论会保留原始作答、报告和旧备份。恢复历史备份可能带回旧记忆。[数据与隐私](PRIVACY.md)介绍不同记录的边界。

## 资料库与迁移

默认位置为 `~/Library/Application Support/com.mianjingbao.desktop/library`。SQLite 数据库为 `mianjingbao-v3.db`，报告在 `reports/`。请勿在多台设备上同时打开云盘内的同一数据库。

在旧设备创建 `.mjbbackup`，传到新设备后在「本地资料库」校验并恢复到独立空目录。迁移前检查备份和磁盘空间。普通备份排除系统凭据。跨设备后重新配置密钥和授权。新版本使用 schema 11，Windows 1.0.0 使用 schema 10。**不要用旧版打开升级后的目录**。回退应使用保留的原库或升级前的兼容备份，之后的练习另行导出。Mac 与 Windows 同版本可交换备份。

维护工具随包提供。先退出应用，再在终端运行以下状态查询。打开旧库时会按版本执行恢复检查和迁移。

```sh
"/Applications/面经宝.app/Contents/MacOS/mjb-cli" status --library "$HOME/Library/Application Support/com.mianjingbao.desktop/library"
```

## 源码与验证

```sh
git clone https://github.com/kmld1/mianjingbao.git
cd mianjingbao
npm ci
bash scripts/package-macos.sh
```

[Tauri 桌面开发与测试](apps/desktop/README.md) · [验收方法](docs/VERIFICATION.md) · [设计](DESIGN.md) · [路线图](docs/ROADMAP.md) · [更新日志](CHANGELOG.md) · [贡献](CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [第三方声明](THIRD-PARTY-NOTICES.md) · [MIT](LICENSE)
