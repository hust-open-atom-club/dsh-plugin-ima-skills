# ima 技能

把腾讯 ima（https://ima.qq.com）官方的 `ima-skill` 装进 DSH，并解决它在 DSH 里唯一的缺口：Client ID 与 API Key。

## 装载内容

- 一个 `ima` 技能：装载后先读技能本身，再按意图加载 `notes/`（笔记）或 `knowledge-base/`（知识库）两个子模块；跨模块任务按官方规定顺序读两份文档。
- 一个 `ima` 工具：`api_path` + `body` 直接打到 `https://ima.qq.com`，返回接口原始响应 JSON。技能文档里所有 `ima_api "<api_path>" '<body>'` 示例都对应这个工具，不要在 bash 里执行。

## 凭证

在 https://ima.qq.com/agent-interface 点「获取API Key」拿 Client ID 与 API Key。插件每次调用按顺序解析，不需要把密钥写进对话或命令：

1. DSH 凭据库 `$DSH_HOME/.credentials.yaml` 的 `refs`：`IMA_OPENAPI_CLIENTID`、`IMA_OPENAPI_APIKEY`
2. 进程环境变量同名变量（兼容 `IMA_CLIENT_ID` / `IMA_API_KEY`）
3. 文件 `~/.config/ima/client_id`、`~/.config/ima/api_key`

改完立即生效，不用重启会话。三处都没有时，`ima` 工具会以错误结束并按上面三种方式给出修复步骤。

## 插件页凭据卡片

插件行的配置页有一张「IMA 凭据」卡片：顶部一条生效状态说明当前哪一层在生效以及优先级；每个字段标出被覆盖的来源；两个只写输入框（Client ID / API Key）保存进 DSH 凭据库，覆盖已存值要二次确认；凭据库为空但环境变量/文件里有值时，可直接「导入」进凭据库；「验证连接」用当前生效凭证发一次 `openapi/note/v1/list_notebook`（`limit=1`，只读），显示 HTTP 状态与业务 `code`。

卡片走五条本机回环接口：`GET /dsh-plugin-ima-skills/status`、`POST /dsh-plugin-ima-skills/save`、`POST /dsh-plugin-ima-skills/import`、`POST /dsh-plugin-ima-skills/clear`、`POST /dsh-plugin-ima-skills/verify`。五条都要求回环 socket、回环 Host 头与同源 `Origin`，且响应里不会出现任何明文密钥（`import` 的值在 host 内部从环境变量/文件传入凭据缝，不经过浏览器）。

## 边界

- 上游附带的 bash 脚本（`notes/scripts/note-images.cjs`、`knowledge-base/scripts/cos-upload.cjs`、`ima_api.cjs`）只认环境变量与 `~/.config/ima` 文件。若只在 DSH 凭据库配置，图片写入等脚本步骤会失败，需要补一份 `~/.config/ima/` 文件或改走 `ima` 工具。
- 内置技能版本固定为官方 1.1.10，不跑上游每日更新检查；技能升级随插件版本走。
- 凭据卡片只在启用凭据存储的 profile 里可写（桌面 / Web）；headless 之类的 profile 仍可用环境变量与 `~/.config/ima` 文件，卡片会说明不支持写入。
- 凭证只发往 `https://ima.qq.com`；文件上传用 `create_media` 返回的临时 COS 凭证访问 `*.myqcloud.com`，用户凭证不会发给 COS。
- 笔记正文属于用户隐私：默认只展示标题与摘要，写操作（新建/追加）按官方规则先与用户确认目标笔记。

## 配置

`ima-skills` 行支持 `baseUrl`（默认 `https://ima.qq.com`）、`timeoutMs`（默认 30000，上限 120000）、`maxOutputBytes`（默认 1 MiB）三项。
