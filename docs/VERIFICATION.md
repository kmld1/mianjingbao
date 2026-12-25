# macOS 与教练验证

以下为 1.1.0 开发期间的本机实测和重跑方法。正式版本以标签解析的提交、GitHub Actions 和发行说明为准。自审不替代用户签核。

## 1.1.1 退出保护

在 Mac 原生测试构建上，使用下方构建命令后运行 `node scripts/macos-quit.mjs --release`。可添加 `--screenshots` 保存弹窗。该测试通过 NSRunningApplication 向受验证的测试进程发出正常退出请求。在独立库内拒绝写入一份虚构简历草稿，核对失败时进程仍存活、用户可取消、编辑器保留文本，恢复写入后重试，重启并确认只保存了一份草稿。另在本机用 ⌘Q 覆盖系统菜单路径。强制结束进程不能保证保存尚未写入的数据。

## 设备和不联网的测试

13 英寸 MacBook Air M4、16 GB、macOS 27.4、Apple Silicon、Command Line Tools 27.3。使用 [桌面构建说明](../apps/desktop/README.md) 安装依赖。常规测试覆盖拒绝、撤回、来源校验、复测可比性、重复写入、损坏备份、错误口令、中断恢复、进程锁和旧数据导入。操作系统凭据测试仅写入随机隔离命名空间。

```sh
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib native_vault -- --ignored --test-threads=1
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib -- services::adaptive
```

历史 Windows 1.0.0 测试核对公开 NSIS 及清单，执行其中的真实 CLI 生成虚构库。两个当前平台分别升级旧包、互换当前备份、核对报告 SHA-256、原文、关联、记忆状态、LF 迁移校验、外键和完整性。参见 [CI](../.github/workflows/ci.yml) 与 [夹具](../scripts/desktop-portability.mjs)。

## 模型与原生窗口

本次真实模型为 Qwen3-4B Q4_K_M，llama.cpp b13548 在 127.0.0.1 的 OpenAI 兼容接口提供服务，模型别名 `qwen3-4b`，上下文 8192，关闭思考，seed 423。模型和推理服务不随安装包分发。模拟服务只证明协议与故障处理。

```sh
npm run build:tauri -w apps/desktop -- --features qa-native --config '{"identifier":"com.mianjingbao.critical024.qa","bundle":{"active":false}}' --no-bundle --ci -- --locked
# 先在 127.0.0.1:18314 启动上述本机模型
node scripts/macos-flow.mjs --release --local-model
# 把 flow 输出的 Native fixture 目录赋给 QA_DIR，使用新生成的虚构库
node scripts/macos-matrix.mjs "$QA_DIR" --release --screenshots
node scripts/macos-acceptance.mjs "$QA_DIR" --release
node scripts/macos-performance.mjs
```

矩阵用 16 个页面与 7 种对象详情，分别跑中英、明暗、600×560 和 1150×760，共 184 组。检查主要内容、首个可用控件聚焦、滚动、错误、标签与横向溢出。截图需要系统授权。应用内拖入测试使用合成 DataTransfer。麦克风授权、听写、语音播放及无障碍阅读器分别验收，程序化焦点检查不能证明屏幕阅读器体验。

| 场景 | 虚构输入和预期 | 依据 |
| --- | --- | --- |
| 冷启动 | 无历史时待验证。保存简洁偏好并退出，下一进程恢复 | macos-flow |
| 独立证据 | “团队按项目要求做了测试”和“我们一起做了联调”触发个人贡献追问，重复回答只计一次 | macos-flow、adaptive/tests.rs |
| 同输入 | 同 JD、同当前回答，团队分工和技术取舍两组历史产生不同追问，停用后上下文为空 | same_request_two_histories_and_correction |
| 更正 | “我只负责接口”使追问转为接口边界与同事复核，旧任务失效，原始作答保留 | correcting_a_source、macos-flow |
| 复测与反例 | 可控评分 58、70、82、59、43。持平不计改善，连续换题提升后间隔延长，再次失误回到复查 | comparable_delayed_tasks |
| 角色与库 | 旧工具会话不能读取另一岗位，空白库看不到原库记忆 | audited_tools_recheck、macos-acceptance |
| 权限与故障 | 撤回后拒绝、拒绝伪造引用、临时练习无业务写入、中断后恢复 | policy、agent_eval、critical_tests |
| 真实模型 | 三次进程、六次回答、改写、换题和反馈。一次实测改写 31、换题 30，未判定提升 | macos-flow |

## 性能

优化的专用 QA 构建，1,000 条历史和 1,000 条记忆。点击侧栏至主控件可用且经过下一帧，100 次的 p50/p95 为 37/46 ms。20 次历史搜索为 15/19 ms，记忆检索 3/5 ms，教练投影 6/7 ms。3 次启动中位 982 ms。主进程 RSS 从约 77 MiB 到持续切换 200 次后的 97 MiB，空闲采样约 0% CPU。不含独立 WebKit 和模型进程。模型请求耗时由 flow 独立记录。极端连续点击超过百次时曾观察到 WebKit 地址栏和视图短暂不同步，持续会话验证在首轮压力测试之后按实际阅读节奏执行。

版本与路由以源码和锁文件为准。旧编号缺少完整公开定义，按[实际页面清单](../scripts/macos-matrix.mjs)、[命令契约](../packages/contracts/src)和测试定位。
