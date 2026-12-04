# 0.1.5 发布说明

本版基于 0.1.4，已于 2026-12-04 [正式发布](https://github.com/TangGee/aiopsterm/releases/tag/v0.1.5)，提供 Linux AppImage、DEB，Windows x64 签名安装器及 macOS Apple Silicon 签名并公证的 DMG、ZIP。[官网下载页](https://aiopsterm.com/zh-cn/download/)已同步为 0.1.5，全球和国内下载地址及校验值均已核对。此前标为 0.1.4 的开发测试包不是本版发布包。

## 主要变化

- IM 内嵌 AI 控制：通过 `/ai` 查找已有内嵌 AI，或先绑定工作终端再 `/ai new` 创建。`/switch t`、`/switch c` 同时切换输入和输出；IM 接入关系与 AI 原本的工作终端绑定关系分别管理。`/bind ali` 可按主机名称选择已打开的首个匹配终端，`/new ali` 可按主机名称新建。操作与失效处理见 [IM 网关](im-gateway.md)。
- SSH 认证：`/sessions` 展示连接中、待认证的 SSH tab。已授权用户可在机器人私聊中通过 `/auth` 完成目标主机、跳板机密码及验证码输入；一次性编号与当前绑定对应，不把凭据写入 AI 或 shell。聊天平台可能保留消息历史，使用限制见 [SSH 认证](im-gateway.md#通过私聊完成-ssh-认证)。
- 百度如流：终端选择卡片每页最多 8 项，选中后确认；输出卡主动更新原卡并扩大正文展示范围。修复私聊回复目标、渲染响应解析，新增 API 域名配置、连接与收发诊断。飞书输出容量同时考虑完整请求编码。平台配置与客户端刷新差异见 [平台配置](im-platforms.md)。
- Google Antigravity：支持原生 Hook 活动接入，并从默认目录导入、搜索和分页查看原生 JSONL 历史；匹配的完整 transcript 可补充被截断内容。历史为只读，缺失文件和旧版本记录不能凭空恢复，恢复会话能力取决于原客户端。详见 [Antigravity 会话接入](antigravity.md)。
- Windows 终端恢复：修复窗口恢复尺寸变化时，新 PowerShell 启动画面覆盖已保存历史的问题；恢复记录保留在新 shell 上方的滚动历史中。见 [终端恢复](terminal-recovery.md)。
- 启动恢复开关：修复设置加载较慢时，已关闭恢复仍可能重新打开旧终端的问题；主进程读取恢复记录前后均检查已保存的开关。
- AI 会话恢复：修复已结束或待恢复会话的处理，恢复原对话而非仅聚焦旧 shell；补充终端滚动与备用屏历史回归。
- 终端标签重命名：右键选择重命名或双击标题后打开独立弹窗，自动聚焦并全选原标题。支持空格、保存和取消，避免失焦或输入法选词时提前保存；重命名后台标签不会切换当前终端。详见 [终端工作台](best-practices/zh-CN/02-terminal-workspace.md)。

## 使用与升级

IM 网关默认关闭，桌面应用和目标终端须保持运行。升级前妥善结束或保存当前终端任务，退出旧应用后启动新包；单实例唤起旧进程不代表已完成升级。已有配置继续沿用，更新后核对平台、授权名单和连接状态。

如流电脑端原卡刷新已有用户确认，手机端可能延迟；按钮回调投递、真实 SSH 认证和 Antigravity 原客户端联调仍需在具体环境确认。自动化协议与文件样例测试不等同于真实账号联调。

## 发布验收

各平台必须使用同一已提交源码，并保留安装包 SHA-256、编译来源与测试记录。Linux 保持 Ubuntu 20.04 原生模块基线；Windows 正式包须通过 Authenticode 签名和可信时间戳校验；macOS 正式包须完成 Developer ID 签名、公证、票据及 Gatekeeper 检查。流程见 [构建与本地签名](local-release-signing.md)和 [安装包验证](package-verification.md)。

受影响用例与验收范围：

| 范围 | 用例 | 核查重点 |
| --- | --- | --- |
| IM 绑定与输入输出 | `tests/im-gateway-*.test.ts`、`tests/ai-terminal-control.test.ts` | 两侧切换、主机匹配、未绑定与失效目标、权限隔离、原卡更新、超时和错误诊断 |
| SSH 认证 | `tests/im-gateway-auth-backend.test.ts`、`tests/main-terminal-ssh-auth-backend.test.ts` | 密码与多项验证码、私聊限制、重复和过期提交、取消及桌面竞态、不泄露提交值 |
| Antigravity 与会话恢复 | `tests/antigravity-history-backend.test.ts`、`tests/agent-session-*.test.ts`、`tests/agent-hook-*.test.ts`、`tests/ai-sessions-panel-*.test.ts` | 默认目录、完整内容合并、截断或半行、分页搜索、只读、缺失文件、Hook 安装与会话恢复 |
| Windows 终端历史 | `tests/local-terminal-backend.test.ts`、`tests/main-terminal-shutdown-backend.test.ts`、`tests/threaded-terminal-core-worker.test.ts`、`tests/regression/recovery.spec.ts` | 首帧标记、合并传递、恢复窗口变大和变小、光标坐标、后续输入与主动清屏 |
| 启动恢复开关 | `tests/terminal-sessions-ipc.test.ts`、`tests/terminal-workspace-recovery-runtime.test.ts`、`tests/regression/recovery.spec.ts` | 已保存的关闭状态、读取中关闭、重新启用、重启后不拉起旧进程和损坏记录 |
| 终端标签重命名 | `tests/terminal-workspace-shell-runtime.test.ts`、`tests/app-shell.test.ts`、`tests/e2e/terminal-tab-rename.spec.ts` | 弹窗聚焦与全选、空格和空白标题、显式保存与取消、输入法选词、后台标签、自动标题保留 |
| 安装包 | `tests/package-config.test.ts`、`tests/regression/release-gate.test.ts`、`tests/regression/local-signing.test.ts`、`tests/packaged-e2e/` | 包边界、来源与哈希、真实终端和截图、安装包启动及签名后回归 |

## 发布验证结果

正式包统一来自提交 `5884297f4bb5c4d60820cdc30d081fedfdd28a67`。[三平台 CI](https://github.com/TangGee/aiopsterm/actions/runs/47144363786) 与 [安装包构建和回归](https://github.com/TangGee/aiopsterm/actions/runs/47144387415) 均已通过。

| 平台 | 单元测试通过 / 跳过 | 核心桌面回归通过 | 包内回归通过 / 跳过 | 打包测试通过 / 跳过 |
| --- | --- | --- | --- | --- |
| Linux x64 | 3635 / 10 | 36 | 72 / 6 | 8 / 0 |
| Windows x64 | 3614 / 31 | 35 | 70 / 8 | 2 / 6 |
| macOS arm64 | 3627 / 18 | 35 | 70 / 8 | 2 / 6 |

平台限定和需显式启用的联调用例按原配置跳过。修复恢复开关竞态时新增的两个单元用例先复现失败，修复后恢复相关 48 个单元用例及 3 个真实桌面恢复场景通过；没有删除或放宽原失败断言。下载后的 Linux AppImage 另通过重命名弹窗回归，安装包哈希与内部编译来源已核对。

macOS 应用及 DMG 已完成 Developer ID 签名、Apple 公证、票据和 Gatekeeper 检查；签名后打包测试通过 2 项，另通过重命名 1 项、恢复 3 项。应用公证 ID 为 `6af6fdae-66cf-4a24-9aa3-7a3f8e7eecd4`，DMG 公证 ID 为 `f21073c3-3dd7-41aa-9afa-7135d7bff265`。签名应用与安装包的文件清单及最终哈希记录在 `signed-release-macos.json`、`SHA256SUMS-macos.txt`。

Windows 已完成应用组件、NSIS 卸载器和安装器的 Authenticode 签名、发布者及可信时间戳验证。签名后打包测试通过 2 项，跳过 6 项 Linux 专用用例；另通过重命名 1 项、恢复 3 项。全部测试后再次核对签名应用文件清单、编译来源和安装器哈希，均未改变。签名记录与最终校验值见 `signed-release-windows.json`、`SHA256SUMS-windows.txt`；CI 未签名 EXE 不作为正式发布包。

GitHub 的全部 13 个附件已核对远端 SHA-256、大小和构建提交，`v0.1.5` 标签指向上述源码提交并设为最新正式版。国内镜像的五个安装包及两份校验记录已核对完整文件哈希、下载大小和首尾内容。官网下载 API 的四个安装入口均返回 0.1.5 及对应校验值；版本清单的 D1 优先、配置回退和无版本场景共 3 个用例通过。

下载后使用附件 `SHA256SUMS.txt` 校验安装包；`release-provenance.json` 关联共同构建提交、平台签名和验证结果。本地交付目录及证据位置见[当前正式版](../technical/development.md#current-stable-release)。
