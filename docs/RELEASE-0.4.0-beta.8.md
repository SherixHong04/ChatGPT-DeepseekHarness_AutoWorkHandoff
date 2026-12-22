# Work Handoff v0.4.0-beta.8

本版汇总0.3.0-beta.8之后的维护改动，适用于Windows本地桌面交接。接手端可选DeepSeek Harness，安装并启用对应插件后可选Antigravity中的Gemini。

## 更新内容

- 交接窗口提供「GPT继续」「转给DeepSeek」「转给Gemini」。可见满30秒未答时，新任务默认转给DeepSeek；Gemini须明确选择。关闭和询问故障保留进度。
- 选择GPT继续后，当前任务可使用剩余额度工作、收尾和验收，直到任务完成或原生额度耗尽。任务的明确转交批准也会持续保存，后续余额下降时继续沿用。
- 周窗口各档阈值按0.25缩放。默认工作、通用交接预留、验收、恢复门槛分别为5%、3.75%、2.5%、10%；五小时窗口分别为20%、15%、10%、40%。
- 配置Harness桌面程序路径后，可在交接前自动启动桌面版，等待插件就绪后继续原任务。启动超时、权限问题和未核对的旧请求会报告具体原因。
- 新登记的定时复查支持proxy失败后使用官方CLI的stdio备用连接，并在登记时检查原对话和队列。连接失败仍保存计时，返回退出码2和failureCode。连接、入队和原对话真实读取分别核对。
- 支持取回同一接手端对话中新增的交付文件。验收依据包括该对话已提交的新要求；源对话或文件再次变化时，先重新取回并验收。
- 原始文件清单及内容基准完全一致时，GPT可继承同任务较早版本的最新成功快照进行新版收尾，再生成新版成果验收。基准变化时先合并差异。
- 补充准备失败诊断，保留已有任务和执行记录的幂等处理。

## 已有安装升级

1. 保存进行中的任务，备份本机配置和任务数据，再将发行文件更新到原程序目录。
2. 安装依赖并构建。保留本机tools.local.json、账本、任务副本和插件个人配置。
3. 正常重载GPT工具。handoff_capabilities应返回0.4.0-beta.8，以及declineContinuesGpt、managedCollectionFileSelection、snapshotInheritance和localWake备用连接能力。
4. 更新已安装的Harness本地插件文件时使用正常插件更新流程，保存任务后重开Harness。个性化cordis配置继续使用本机生成的版本。
5. Harness自动启动通过本机tools.local.json的harnessDesktopExecutable配置exe绝对路径。新安装可用setup init的--harness-desktop参数。
6. Gemini通过本包的install-antigravity.mjs和enable-antigravity.mjs正常启用，详见[Gemini安装说明](ANTIGRAVITY.md)。已有任务保留已登记的接手端。

新登记计时默认启用备用连接。旧的未发送计时在原对话核实后，以同一任务和相同内容重新登记可升级连接方式，并保留原job、request和到期时间。取消、完成和未知发送结果继续按原记录处理。

默认quotaPolicy为workPercent=5、handoffPercent=5、reviewPercent=10、resumePercent=40、weeklyThresholdScale=0.25。没有weeklyThresholdScale的旧配置采用0.25；已有自定义数值以本机配置为准。

## 验证范围

213项本地流程回归、类型检查及13项隔离安装检查通过。测试覆盖续聊后旧验收失效、新增文件收取、跨版本继承与冲突保护、定时连接备用路径、去重和未知发送保护。

实机证据包括独立桌面提示的跨窗口可见性、Harness冷启动、真实额度与原对话读取、原生队列查询，以及已登记任务的只读继承检查。新版完整到点自动唤起、回收和验收仍需正常授权任务的真实回执验证。跨电脑、不同客户端版本及并发编辑仍需各自核验。Kimi适配尚未启用。

## 下载和安装

GitHub Release的Source code压缩包包含源码、编译产物、插件和通用说明。需要Node.js 24或以上。按[安装说明](INSTALL.md)生成自己的本机配置并使用正常桌面登录。
