# 在交接窗口选择 Gemini

适用版本为 Work Handoff 0.4.0-beta.6。保留 DeepSeek Harness 作为无人应答时的新任务接手端。达到额度门槛且有未完成的授权任务时，用户可选择 GPT 继续、转给 DeepSeek 或转给 Gemini。窗口可见时间累计满 30 秒且未答才使用默认项。关闭窗口或询问失败时保留进度。

## 安装到已有的 Windows 默认部署

1. 正常登录 Antigravity App。完成原工程的本地安装，使用默认 .local/runtime 和 Node.js 24 以上版本。运行 npm run build 和 node scripts/install-antigravity.mjs。安装脚本拒绝覆盖已有同名插件。
2. 在 Antigravity 的 Plugins 中启用 work-handoff，核对插件只请求 gemini-copies 副本根目录。该工作区内各命令分目录保存，目录之间没有系统级隔离。不要交接凭据或与任务无关的资料。
3. 运行 node scripts/enable-antigravity.mjs 检查就绪情况。通过后运行 node scripts/enable-antigravity.mjs --apply。脚本备份本机工具配置并添加可选接手端。正常重开 GPT，确认 handoff_capabilities 返回 workerRouting.antigravity.ready=true。
4. 更新原工程后重载 Antigravity 插件和 GPT 工具。副本目录、插件进程和协议必须匹配。关闭插件后，新询问中的 Gemini 按钮不可用。

## 执行与验收

- 采用 [Antigravity Sidecars](https://antigravity.google/docs/sidecars/) 和 [Hooks](https://antigravity.google/docs/hooks/)。命令只调用桌面版自带的 agentapi。模型请求使用 pro 档，实际模型以本对话事件中的 modelName 为准。依赖桌面登录状态和该端额度。
- 仅用户明确选择 Gemini 后，新任务绑定 antigravity。为兼容原账本，外部执行侧仍填 harness，以 executor.provider 判断实际去向。chat_prepare 预留绑定，首次 dispatch 创建桌面对话，同任务返工按已登记的对话编号续接。插件只处理已登记副本。派发前核对授权记录、命令、工作区、输入指纹和任务单。
- 15 秒是尚未发出的请求有效期，25 秒用于等待原生接收回执。二者均不限制模型工作时长。回执不明时保留副本与命令，不换端重发。文件名、标题和交接内容可能出现在 Antigravity 中。
- 通过 PreInvocation 和 Stop 观察登记聊天，保存状态与已提交的新增用户要求。未发送草稿不可见。连续相同文本会合并，超长历史、异常结束或未核实的模型须人工复核。仅在 Gemini 正常结束且 fullyIdle=true 后取回指定输出。取回前后及验收写回前再次核验聊天序号和文件。助手自述不作为验收结论。
- 延续原工程的 GPT 本地接回机制。若接手端仍活动，按原流程稍后复查。不因检查而终止模型。验收通过后先准备备份，核对无冲突再写回。当前 Gemini 返回 ANTIGRAVITY_ARCHIVE_MANUAL，需要在 Antigravity 中自行归档。不要重复提交文件。
- 回执、任务单和副本会留在本机运行目录。插件的全局事件处理程序先筛选交接标记或已登记的对话，不保存无关聊天正文。已登记的聊天应专用于本任务。完成后请勿在原交接聊天开始其他项目。

## 验证边界

桌面实测覆盖单轮 Gemini 文件任务与忙碌拦截、空闲取回。独立测试覆盖弹窗选择、账本复核、重复派发保护、模拟续聊和备份写回。真实低额度触发后的点击、额度恢复接回、用户多轮、同聊天自动返工和版本升级仍需实际任务验证。
