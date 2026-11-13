# 面经宝桌面壳（v0.1.0）

Electron 主进程 + 随包 Next.js standalone 运行时。桌面端无登录，首次启动自动建库、迁移并创建本地所有者。

## 构建与运行

在仓库根目录：

```bash
npm ci
npm run desktop:stage      # next build + 复制 standalone/public/migrations/脚本 + 审计
npx electron apps/desktop  # 开发运行，使用 apps/desktop/stage
```

打包：

```bash
npm run desktop:pack:win   # Windows x64 NSIS -> apps/desktop/release/面经宝-0.1.0-x64.exe
npm run desktop:pack:mac   # 仅在 macOS 上执行；产出 arm64 DMG
```

Electron 或 electron-builder 二进制下载直连 GitHub 失败时：

```bash
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" \
ELECTRON_CUSTOM_DIR="{{ version }}" \
ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" \
npm run desktop:pack:win
```

## 数据目录

系统配置默认在 Electron `userData`：

- Windows：`%APPDATA%\MianJingBao\`
- macOS：`~/Library/Application Support/MianJingBao/`

其中 `desktop-storage.json` 记录资料库位置，`logs/server.log` 是本机日志。

个人资料库默认在 `userData/data/`，也可以在首次启动时选择其他磁盘的空文件夹。资料库包含：

- `database/mianjingbao.db`
- `backups/`
- `reports/`（可编辑的 Markdown 总结）
- `secrets.key`（解密数据库中加密模型密钥的材料）

迁移资料库会复制并逐文件校验，原库保留；切换在重启并成功启动后才确认。目标非空、只读、磁盘已满、含链接或仍被运行中的实例占用时会被拒绝。启动时找不到资料库会提示重新定位或回到旧资料库，不会静默新建空库。

冒烟测试可用显式测试入口隔离数据目录（正式启动不设置）：

```bash
MIANJINGBAO_DESKTOP_DEV_ENV=1 \
MIANJINGBAO_DESKTOP_USER_DATA="C:\\temp\\mjb-desktop-smoke" \
  apps/desktop/release/win-unpacked/面经宝.exe
```

## 启动流程

1. 主进程解析 userData 并生成每次启动的高熵进程令牌。
2. 用随包 `desktop-bootstrap.mjs` 校验/应用 Prisma 迁移；已有库升级前自动备份；多资料库要求显式选择。
3. 启动 Next standalone，仅绑定 `127.0.0.1` 随机端口。
4. Electron 为本机同源请求注入进程令牌；普通浏览器没有令牌，页面与 API 均返回 403。
5. 关闭窗口、启动失败与退出都会停止工作进程并释放运行锁。

## 数据维护

资料库页通过受限 preload IPC 提供：

- 立即备份（`VACUUM INTO` + 校验）
- 导入旧备份/旧 SQLite 库（源库不修改；WAL 通过一致性快照读取；可选择迁移 `secrets.key`）
- 恢复备份（先停服，保留当前库或损坏库，恢复后重启）
- 归档并重置（二次确认，把整个资料库移到同级 `data.removed-*` 目录后重启；归档不自动删除。找回时在「本地资料库 → 打开已有资料库」选择该归档目录，新旧两份库都会保留）

## 已知限制

- Windows 安装包未签名；macOS 未在本机实装，未签名/公证。
- 同一操作系统用户下的恶意进程仍可读取 userData；本机隔离针对普通浏览器与其他应用的未授权访问。
- 随机端口会改变页面 origin；草稿/主题通过本机 SQLite 与 host 级 cookie 保留。