# 来源与改造记录

本目录是腾讯 ima 官方发布的技能包，随本插件一起分发：

- 名称：`ima-skill`（统一的 IMA OpenAPI 技能）
- 版本：`1.1.10`（见 `meta.json`）
- 下载地址：<https://app-dl.ima.qq.com/skills/ima-skills-1.1.10.zip>
- 官方入口：<https://ima.qq.com/agent-interface>（「第1步：复制提示词，发给小龙虾以部署 ima skill」下载的就是这个包）
- 获取时间：2026-12-01
- 版权归腾讯 IMA 所有，使用需遵守 ima 的服务条款；本插件不主张对这些文档的任何权利。

## 相对官方包改动

改动集中在调用约定、凭证章节与图片请求体的传输方式；接口文档、字段表、错误码保持不变：

1. `SKILL.md`
   - 「Credential Check」改为 DSH 的凭证解析说明（凭据库 → 环境变量 → `~/.config/ima`），去掉 OpenClaw 的 `!` 前置命令。
   - 「API 调用模板」「SKILL Update」改为 `ima` 工具调用约定与统一的返回/错误处理；去掉每日更新检查（版本由插件固定）。
   - 全局规则第 5 条由 PowerShell 5.1 检测改为「一切请求走 `ima` 工具」；删除仅在 PowerShell 下成立的请求编码章节。
   - 保留强制 UTF-8 编码规则（notes 写入）。
2. `notes/SKILL.md`、`knowledge-base/SKILL.md`
   - 各自在开头加一句映射说明：文档中的 `ima_api "<api_path>" '<body>'` 是等价示意，实际用 `ima` 工具执行。
3. `ima_api.cjs`、`notes/scripts/note-images.cjs`
   - 请求体可以走 stdin（`ima_api.cjs` 的 body 参数传 `-`），`note-images.cjs` 改用它把 data URL 交给 helper。
   - 原因：单条 argv 在 Linux 上约 128 KiB 上限，96 KiB 以上的图片会在 `spawnSync` 阶段 `E2BIG` 失败，而脚本本身允许 3 MiB。
   - 命令行传 body 的旧写法仍然可用，接口语义未变。
   - 每日更新检查改为**显式触发**（`--force-update-check` 或 `IMA_FORCE_UPDATE_CHECK=1`）：插件固定内置版本，上游发版不应把随包的脚本卡在 `-200`。
   - `note-images.cjs` 的下载超时现在覆盖响应体读取（原来只覆盖响应头）；`--url` 依赖的 `openapi/mcp_cloud_agent/*` 需要 ima 应用会话，OpenAPI 凭证无法调用，失败时改为给出明确提示。
4. 未改动：`notes/references/api.md`、`knowledge-base/references/api.md`、`knowledge-base/scripts/*.cjs`、`meta.json`。

## 升级方式

上游发新版本时，下载新的 zip，重放上面四处改动，更新 `meta.json` 与本文档的版本号，再升插件版本发布。
