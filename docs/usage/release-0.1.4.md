# 0.1.4 发布说明

本页记录相对 0.1.3 的用户可见变化与发布验收。0.1.4 已于 2026-11-19 [正式发布](https://github.com/TangGee/aiopsterm/releases/tag/v0.1.4)，提供 Linux AppImage、DEB，Windows x64 安装器及 macOS Apple Silicon DMG、ZIP。[官网下载页](https://aiopsterm.com/zh-cn/download)当时同步为 0.1.4，全球和国内下载地址及哈希已核对。三平台构建与自动化回归已通过；Windows 已完成可信时间戳签名，macOS 应用与 DMG 已完成签名、公证、票据及 Gatekeeper 验证。[本版产物与验证记录](https://github.com/TangGee/aiopsterm/releases/download/v0.1.4/release-provenance.json)记录构建提交、安装包哈希及验证结果。

## 主要变化

- IM 终端控制：通过飞书选择或新建本机、SSH 终端，操作交互式 Codex，接收终端输出并查看终端截图。新增 Telegram 接入和百度如流基础适配；平台配置与差异见 [IM 网关](im-gateway.md)及[平台配置](im-platforms.md)。
- 交互体验：普通消息自动提交，按键命令不额外回车；非网关内置 slash 命令（例如 `/model`）透传终端；交互后的终端回复重新出现在聊天底部，连续重绘更新当前消息；按键帮助按类别逐行展示。
- 主机与文件：支持从最近面板搜索主机，连接时立即打开终端标签并保留失败状态；文件传输支持断点续传与任务恢复。参见[终端工作区](terminal-workspace.md)和[文件管理](best-practices/zh-CN/10-files.md)。
- Codex 与语音：保留切换目录后的内嵌会话，修复读取无末尾换行文件时的命令完成识别；修复编辑器样式更新导致语音输入内容丢失。
- Kubernetes：修复 exec 容器参数位置；控制台跟随新输出，同时保留用户向上查看历史的位置。
- Linux 与 Windows：修复 AppImage 内部控制命令启动路径和 Windows 终端缩放时的光标几何位置。
- 自定义字体：修复兼容终端加载字体后反复调整尺寸导致界面卡住的问题；字体源文件删除后仍可从已导入副本恢复。

## 使用边界

IM 网关默认关闭，一次启用一个平台；桌面应用和目标终端必须运行。升级后检查平台、授权名单和连接状态。网关内置 `/help` 仍由网关处理，需要终端自身帮助时发送 `/run /help`。

Telegram 和百度如流的协议已有自动化覆盖，但尚无本轮真实机器人联调证据。如流已实现终端选择按钮卡片和 TUI 输出的原卡主动更新；按钮回调的真实长连接投递仍需平台联调验证。详细限制集中维护于[平台配置](im-platforms.md)。

## 发布验收

各平台必须从同一已提交源码构建，保留编译来源、安装包哈希和测试结果。Linux 使用 Ubuntu 20.04 原生模块基线；Windows 完成带可信时间戳的 Authenticode 签名；macOS 完成 Developer ID 签名、公证、票据附加和 Gatekeeper 验证。操作步骤见[构建与本地签名](local-release-signing.md)。

本地发布证据位于 `.cache/release-publish/v0.1.4/`。Windows、macOS 签名后的应用测试各通过 2 项，各跳过 6 项 Linux 专用用例。GitHub 全部 13 个资产已核对远端 SHA-256；国内源的五个安装包及两份校验记录已核对完整文件哈希和下载响应。旧测试包不作为本次正式发布包。升级前结束正在运行的终端任务，再切换安装包。

回归应覆盖 IM 权限和绑定、未知 slash 透传、按键和回车、消息排序与持续输出，以及实际打包应用的终端、Codex、文件和通知。相关自动化用例包括 `tests/im-gateway-*.test.ts`、`tests/package-config.test.ts`、`tests/packaged-pty-files.test.ts`、`tests/regression/local-signing.test.ts`、`tests/regression/release-gate.test.ts` 及 `tests/packaged-e2e/`；签名后的应用另执行项目发布回归。真实远程服务及平台联调的结果应单独记录。

Linux 的 27 个主题设置页基线已同步新增的 IM 网关入口，重启前后均断言入口可见。逐图核对表明变化仅位于设置导航区域；截图阈值和重启布局一致性断言保持不变。该项维护不代表其他发布回归或跨平台签名已完成。

自定义字体回归同时覆盖正常加载后布局稳定、切回内置字体时忽略过期加载结果、加载失败后重试。单元用例位于 `tests/terminal-workspace-view-runtime.test.ts`，真实应用中删除字体源文件并重启恢复的验收位于 `tests/regression/terminal-fonts.spec.ts`，两种终端后端均需通过。
