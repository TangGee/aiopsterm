# Google Antigravity 会话接入

AI 会话管理支持通过 Google Antigravity 的官方 Hook 接收 App、IDE 和 CLI 的会话活动。需要使用支持这些 Hook 的 Antigravity 版本；本次接入不安装或升级 Antigravity 本身。

## 安装与使用

1. 保持 aiopsterm 运行，打开「设置 -> AI 通知 -> Agent Hook 安装器」。
2. 找到「Google Antigravity」，点击「安装 Hook」。配置写入当前用户的 `~/.gemini/config/hooks.json`，使用独立的 `aiopsterm-session` 定义，保留其它 Hook。CLI 的 `~/.gemini/antigravity-cli/settings.json` 不用于安装 Hook。
3. 在 Antigravity 中重新加载 Hook 配置或重新打开会话，再发送一条消息。已有静止会话不会仅因安装而自动出现。
4. 在 aiopsterm 左侧「AI 会话」查看项目、会话活动和状态。按 AI 类型分组可集中查看 Antigravity。

桌面 App、IDE 和外部终端中的 CLI 通过安装命令里指定的本机 socket 上报，不要求从 aiopsterm 启动。未检测到 `agy` 只表示 CLI 不在 PATH，不影响桌面版的 Hook 配置安装。关闭 aiopsterm 时 Hook 空操作退出，不阻止 Antigravity 工作；该期间的事件不会补发。

在 aiopsterm 本地终端运行 `agy` 时，CLI 会话会绑定到所属终端。关闭终端后，可通过会话恢复操作启动 `agy --conversation <会话ID>`。CLI 识别依据是 Hook 报告的默认 `.gemini/antigravity-cli/brain/<会话ID>/.system_generated/logs/transcript.jsonl` 路径；未知目录或桌面版路径不会被推断为可恢复 CLI。

## 状态与能力边界

- 会话启动、模型调用和普通工具执行显示运行中。
- `ask_question`、`ask_permission` 的执行前事件提示需要输入；实际回答或授权在 Antigravity 原生界面完成。aiopsterm 不替它自动批准工具调用。
- 每次模型调用结束仍可能继续执行。`Stop` 只有明确报告 `fullyIdle=true` 才产生本轮结束提醒；后台任务仍在运行时保持运行中。工具错误和终止原因进入活动摘要。
- 桌面 App / IDE 会话不会绑定到启动它的 shell，也不会生成 CLI 恢复命令。当前不能从 aiopsterm 双击定位到桌面版的具体对话、发送消息或操作其权限弹窗。
- 「打开会话内容」目前查看 Hook 活动记录，属于只读事件视图。尚不支持 Antigravity 完整原生对话解析、历史会话批量导入或内容编辑。
- Hook 依赖 Antigravity 主动投递，不是进程存活监控。强制结束 Antigravity 而未触发 Hook 时，最后状态可能停留在运行中。

## 排查与移除

没有会话时，确认两端属于同一系统用户、aiopsterm 正在运行、Hook 定义未设置 `enabled=false`，并重新发送一条消息。支持 Hook 的版本可在原生 Hook 管理页检查加载和执行情况。移动 AppImage 或切换 aiopsterm 用户数据目录后，应重新安装 Hook 更新运行程序与 socket 路径。

若 `aiopsterm-session` 名称已被其它配置占用，安装器报告冲突并保留原文件。卸载只移除本工具带标记的命令，保留用户的其它定义和命令。若曾手动禁用本定义，重新安装会保留禁用设置，需要在 Antigravity 中重新启用。

接口依据：[官方 Hook 文档](https://antigravity.google/docs/hooks)、[官方 CLI 参数](https://antigravity.google/docs/cli/reference)。实现和测试入口见 [Hook 行为](../technical/hook-behavior.md#antigravity)。
