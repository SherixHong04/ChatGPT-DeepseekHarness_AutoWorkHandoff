# 使用与兼容规则

0.4.0-beta.8处理接手端续聊和跨任务包版本收尾。先inspect读取最新真实用户要求，正常结束后collect可显式提供files/deletions完整清单以纳入新增文件，成果回执更新后重新验收。GPT收尾副本会保留源快照关系，源聊天或文件变化会阻止旧版验收、写回和完成。原件基准内容完全一致时，较早包版本的最新成功快照可以作为当前work执行起点；之后生成新版快照和验收。原件基准已变则报告SNAPSHOT_REBASE_CONFLICT，先合并差异。返工后本地收尾应使用finish，初始recipients登记work与harness。

0.4.0-beta.7的新计时支持官方proxy失败后改用官方stdio进行真实额度和原生队列操作。schedule返回connectionCheck，connected=false时应明确报告failureCode和退出码2；计时仍已保存，使用同一taskId与原对话定位。连接可达、入队和原对话真实接回分别核对。旧计时与已取消计时继续遵守原登记状态；notLoaded只允许正常排队。

0.4.0-beta.5起，明确点击「暂不转交，GPT 继续」后，handoff_confirm在两项原生窗口均有余额且原生允许使用时返回continueGpt=true。GPT继续同一任务，含本地收尾及验收。继续用同一taskId查询，通用allowWork=false只代表达到项目预留线。额度耗尽或原生受限时保留进度，未知或过期先重新核实。关闭窗口、按Esc、连接故障和旧版混合的拒绝/取消记录均保留原来的处理方式。

0.4.0-beta.3的weeklyThresholdScale默认0.25，仅作用于10080分钟周窗口。周窗口正常工作门槛5%、通用交接预留3.75%、验收2.5%、恢复暂停任务10%；5小时门槛仍为20%/15%/10%/40%。恰好达到门槛允许相应操作，周剩余严格低于5%或短周期严格低于20%才触发询问。原生余额返回值不缩放，两个窗口分别检查，恢复复查时间只依据尚未满足各自恢复门槛的窗口。旧配置和旧恢复计划缺少weeklyThresholdScale时采用0.25。已确认任务仍按批准放行转交，未将通用预留重新变成确认后的硬门禁。

版本核验使用完整语义版本，先比较主/次/补丁版本，再在相同主/次/补丁下比较预发行标识。例如0.4.0-beta.2高于0.3.0-beta.6；不能截成beta.2与beta.6比较。运行能力以handoffConfirmation的protocol=windows-desktop、supportedByCurrentClient=true及本次handoff_confirm回执为准。capabilities.visibilityVerified=false是能力查询的固定限制说明，不否定一次有displayedAt、transport=windows-desktop和足够visibleMs的有效确认；timeout需visibleMs>=30000。有效allowed=true后不能因这些误读而拒绝发布或另问是否直接完成。

0.3.0-beta.6是历史可见窗口修正版。0.3.0-beta.5曾误将交互窗口以windowsHide=true启动，造成用户只听到提示音，不能把该旧版visibleMs遥测计为显示通过。后续0.4.0版本继承了可见性修复。交互窗口必须windowsHide=false，并核对IsWindowVisible、最小化、DWM cloak和WindowFromPoint；只在当前可交互且窗口中心可见时累计30秒。用户实际点击的decline和自动timeout证据分开保存。

0.3.0-beta.5替换0.3.0-beta.4默认询问通道：protocol=windows-desktop，独立Windows置顶窗口与当前选中对话无关，不依赖MCP表单审批。先正常加载新版；不能把旧MCP form立即返回视为用户拒绝。实际显示后计30秒，锁屏/安全桌面/断开会话不计时，55秒内无法可靠完成则不可用且不默许；无交互桌面或执行策略限制要明确报告。完全退出GPT及无运行任务时没有新的阈值触发事件，不宣称支持后台常驻监控或安全桌面显示。

0.3.0-beta.2默认quotaHooks.scope=all-conversations，与resourceRoots解耦。taskContext.root保存无工程任务摘要。新工程按每个任务自动登记到工具账本，不写全局目录名单或要求重启。旧配置没有scope时仍保留原范围，需用明确迁移启用。

publish的input仍由GPT提供taskId、conversationId、title、objective、requirements、summary、remainingWork、acceptanceCriteria、version、requirementsVersion、recipients及可选deadlineAt。resourceRoot/workRoot/files可省略；这些字段由程序补齐。已有工程文件可传相对名称，附件可传已知绝对路径；只在当前工程内有限匹配文件名，不读取其他聊天、凭据或邻近文件。prepare_context是可选预览，不是额外用户审批步骤。needs-selection先由模型依本对话消歧，仍不明确时一次集中询问。任务上下文编号只防误绑，不是宿主身份认证；宿主原有审批和安全设置保持不变。

运行条件：Windows、Node.js 24+、支持原生MCP钩子/真实额度工具/原对话调度的本地GPT宿主，以及已正常登录的DeepSeek Harness桌面。CLI、桌面与模型版本不是同一版本，不互相推断。

工具次序：capabilities/status → 原生get_usage_limits、实际quota记录、next → 达到阈值时handoff_confirm（allowed=true）→ publish → chat_prepare → chat_status → enqueue（side=harness，kind=execute/rework）→ dispatch（plan.outputs和deletions）→ managed_inspect → managed_collect → 独立验收 → review → prepare_commit → apply_commit → complete。work侧使用work_begin/work_finish，只改返回的副本。每次操作使用最新revision。

beta.4新增原生MCP form转交前询问，固定30秒未答默认转交；明确拒绝/取消、询问故障及原轮次中断不会默认放行。确认绑定任务及原对话并持久保存，并发或重启不重复弹窗、不会仅凭过期等待记录自动批准。拒绝在本次低额度阶段保持；用户明确要求再选时reconsider=true，实际恢复工作额度后重新触发阈值可再问。publish、资料准备、聊天创建及新派发在阈值状态下检查确认记录；MCP连接须支持form elicitation。文件更新后常驻工具需正常重载，capabilities.handoffConfirmation应显示enabled=true、timeoutMs=30000及supportedByCurrentClient=true。新增本地/标准MCP测试不等于真实桌面弹窗验收。

默认额度预留来自config的quotaPolicy：workPercent5、handoffPercent5、reviewPercent10、resumePercent40；正常工作需至少20，严格低于20时先询问，验收至少10，恢复暂停任务至少40。0.4.0-beta.2起，任务获明确同意或有效30秒可见超时批准后，发布、聊天准备、派发及后台启动统一沿用该任务/原对话的批准，不再被15%通用交接预留截断；批准也不因其他对话额度恢复而被清除。额度必须仍为新鲜且原生账户允许使用，未知/过期/受限返回QUOTA_NOT_READY，不能误报为未确认。拒绝和取消不放行，任务状态/文件范围/接手端就绪及幂等要求继续核对。预留是项目策略，不是实际消耗保证；无需用新模型任务反复验证。

运行中应先保留稳定快照再实际验收。新的真实用户轮次使聊天序号变化，原通过结论不继续授权旧版写回。对于尚未应用的prepared提交可rollback释放准备，再managed_collect读取续聊成果；用户没提交的输入无法可靠检测，不能把空闲等同任务永久结束。已完成归档的任务不会自动复活。

本项目config/compatibility-policy.json固定低消耗规范：不因普通升级自动建测试聊天、模型任务或定时，不提高额度查询频率，不回滚整份用户配置。正常时安静。scripts/doctor.mjs是独立无模型快检入口，避免自查完全依赖可能失效的钩子；同一版本和能力组合可由宿主记住其signature，基本通过与真实任务验证分开记录。未知宿主版本不假称已经检测到。

快检不能证明原生钩子真的运行、额度实际恢复、未来定时真的接回或用户多轮完成。更新后首次真实任务完成时，结合当前capabilities、原生hook票据、真实接回、快照哈希和提交记录确认。接口异常先只暂停受影响操作；未知派发不重发，归档失败不重复提交。只有必要时按具体问题执行最小测试，不默认再跑大项目。

Skill不能自己读取账号后台或唤醒空闲模型。beta.3本地wake程序用官方控制连接独立查询额度并按现实到期时间尝试正常排队；仍依赖可连接的正确宿主与实际接回回执，未加载线程不能当空闲或保证唤醒。睡眠后补查，程序/两端停止运行不在当前保证内。详见docs/LOCAL-WAKE.md。
