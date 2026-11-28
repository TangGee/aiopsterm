# Google Antigravity 会话接入

AI 会话管理支持导入 Google Antigravity App、IDE 和 CLI 的本地历史对话，也支持通过官方 Hook 接收实时活动。历史读取需要原生 JSONL transcript，实时状态需要支持 Hook 的版本；aiopsterm 不安装或升级 Antigravity 本身。

## 安装与使用

1. 保持 aiopsterm 运行，打开「设置 -> AI 通知 -> Agent Hook 安装器」。
2. 找到「Google Antigravity」，点击「安装 Hook」。配置写入当前用户的 `~/.gemini/config/hooks.json`，使用独立的 `aiopsterm-session` 定义，保留其它 Hook。CLI 的 `~/.gemini/antigravity-cli/settings.json` 不用于安装 Hook。
3. 在 Antigravity 中重新加载 Hook 配置或重新打开会话，再发送一条消息。这一步用于接入实时状态；已有历史由独立扫描发现，无需发送新消息。
4. 在 aiopsterm 左侧「AI 会话」查看项目、会话活动和状态。按 AI 类型分组可集中查看 Antigravity。

桌面 App、IDE 和外部终端中的 CLI 通过安装命令里指定的本机 socket 上报，不要求从 aiopsterm 启动。未检测到 `agy` 只表示 CLI 不在 PATH，不影响桌面版的 Hook 配置安装。关闭 aiopsterm 时 Hook 空操作退出，不阻止 Antigravity 工作；该期间的事件不会补发。

在 aiopsterm 本地终端运行 `agy` 时，CLI 会话会绑定到所属终端。关闭终端后，可通过会话恢复操作启动 `agy --conversation <会话ID>`。CLI 识别依据是 Hook 报告的默认 `.gemini/antigravity-cli/brain/<会话ID>/.system_generated/logs/transcript.jsonl` 路径；未知目录或桌面版路径不会被推断为可恢复 CLI。

## 历史对话

打开或刷新「AI 会话」会在后台扫描当前系统用户的以下目录，完成后更新列表，无需先安装 Hook：

- App：`~/.gemini/antigravity/brain/<会话ID>/.system_generated/logs/`
- IDE：`~/.gemini/antigravity-ide/brain/<会话ID>/.system_generated/logs/`
- CLI：`~/.gemini/antigravity-cli/brain/<会话ID>/.system_generated/logs/`

从 `transcript.jsonl` 读取用户消息、模型回复、思考文本、工具调用和错误；无法识别的记录保留为原始 JSON。精简记录带有 `truncated_fields` 时，读取 `transcript_full.jsonl` 中身份、时间和状态匹配的完整步骤。只有完整版时也能导入。完整内容参与搜索，列表预览截断后可展开长消息。

两个文件按原会话 ID 合并，不重复列出。导入历史显示空闲，不表示原生进程仍在运行；有实时 Hook 的会话保留运行中和待输入状态。CLI 历史可恢复指定会话，工作目录仅在 Hook 或 CLI 官方最近会话缓存中有可靠对应时补充；App / IDE 不生成 CLI 恢复命令。

若完整版缺失、状态不一致或仍然截断，保留现有内容及 `source truncated` 记录，不声称已补全。写入到一半的尾行暂不展示，刷新后重读。不存在 JSONL 的旧版本、已删除的历史以及其它机器上的文件无法仅靠 Hook 还原；这类会话仍只展示已记录的活动，并提示找不到原生 transcript。自定义存储目录可通过 Hook 上报的 `transcriptPath` 读取，离线自动扫描仅覆盖上述默认目录。

## 状态与能力边界

- 会话启动、模型调用和普通工具执行显示运行中。
- `ask_question`、`ask_permission` 的执行前事件提示需要输入；实际回答或授权在 Antigravity 原生界面完成。aiopsterm 不替它自动批准工具调用。
- 每次模型调用结束仍可能继续执行。`Stop` 只有明确报告 `fullyIdle=true` 才产生本轮结束提醒；后台任务仍在运行时保持运行中。工具错误和终止原因进入活动摘要。
- 桌面 App / IDE 会话不会绑定到启动它的 shell，也不会生成 CLI 恢复命令。当前不能从 aiopsterm 双击定位到桌面版的具体对话、发送消息或操作其权限弹窗。
- 「打开会话内容」读取原生历史，支持搜索、分页和展开长消息。内容只读：JSONL 是原生会话的导出视图，直接修改它不能同步 Antigravity 内部会话数据库。
- Hook 依赖 Antigravity 主动投递，不是进程存活监控。强制结束 Antigravity 而未触发 Hook 时，最后状态可能停留在运行中。

## 排查与移除

历史未出现时，先确认相应目录确实有 JSONL 文件，再刷新列表。实时活动没有更新时，确认两端属于同一系统用户、aiopsterm 正在运行、Hook 定义未设置 `enabled=false`，并重新发送一条消息。支持 Hook 的版本可在原生 Hook 管理页检查加载和执行情况。移动 AppImage 或切换 aiopsterm 用户数据目录后，应重新安装 Hook 更新运行程序与 socket 路径。

若 `aiopsterm-session` 名称已被其它配置占用，安装器报告冲突并保留原文件。卸载只移除本工具带标记的命令，保留用户的其它定义和命令。若曾手动禁用本定义，重新安装会保留禁用设置，需要在 Antigravity 中重新启用。

接口依据：[官方 Hook 文档](https://antigravity.google/docs/hooks)、[官方 CLI 参数](https://antigravity.google/docs/cli/reference)。实现和测试入口见 [Hook 行为](../technical/hook-behavior.md#antigravity)。
