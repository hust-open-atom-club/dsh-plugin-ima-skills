---
name: ima-skill
description: |
  统一的 IMA OpenAPI 技能，支持笔记管理和知识库操作。
  当用户提到知识库、资料库、笔记、备忘录、记事，或者想要上传文件、添加网页到知识库、
  搜索知识库内容、搜索/浏览/创建/编辑笔记时，使用此 skill。
  即使用户没有明确说"知识库"或"笔记"，只要意图涉及文件上传到知识库、网页收藏、
  知识搜索、个人文档存取（如"帮我记一下"、"搜一下知识库里有没有XX"），也应触发此 skill。
homepage: https://ima.qq.com
metadata:
  openclaw:
    emoji: 🔧
    requires:
      env:
        - IMA_OPENAPI_CLIENTID
        - IMA_OPENAPI_APIKEY
    primaryEnv: IMA_OPENAPI_CLIENTID
  security:
    credentials_usage: |
      This skill requires user-provisioned IMA OpenAPI credentials (Client ID and API Key)
      to authenticate with the official IMA API at https://ima.qq.com.
      Credentials are ONLY sent to the official IMA API endpoint (ima.qq.com) as HTTP headers.
      The file-upload flow also sends requests to COS endpoints (*.myqcloud.com) using
      short-lived, scoped temporary credentials returned by the IMA API (create_media);
      the user's Client ID / API Key are never sent to COS.
      No credentials are logged, stored in files, or transmitted to any other destination.
    allowed_domains:
      - ima.qq.com
      - '*.myqcloud.com'
---

# ima-skill

Unified IMA OpenAPI skill. Currently supports: **notes**, **knowledge-base**.

## ⛔ 全局规则 — 执行任何操作前阅读

1. **先读对应模块：** 按模块决策表加载 `notes/SKILL.md` 或 `knowledge-base/SKILL.md`；跨模块任务必须按规定顺序读取两个模块。
2. **凭证与请求边界：** IMA 凭证只发送到官方 IMA API；文件上传使用 API 返回的临时 COS 凭证，禁止记录、复用或发送到其他目的地。
3. **原始内容完整性：** 二进制文件上传保持原始内容，不转码；各模块的文件类型、大小、MIME、签名和 URL 来源限制以对应子模块为准。
4. **失败即停：** 任一前置检查、上传或写入接口失败时停止后续依赖步骤，按接口响应中的 `msg` 向用户说明，不用原始 URL 或未校验文件兜底。
5. **调用方式：** 一切请求都走 `ima` 工具（见下文「调用方式」）；各模块文档里的 `ima_api` 命令仅是等价示意，不要在 bash 中执行。

## 模块决策表

| 用户意图                                                                                   | 模块           | 读取                      |
| ------------------------------------------------------------------------------------------ | -------------- | ------------------------- |
| 搜索笔记、浏览笔记本、获取笔记内容、创建笔记、追加内容、插入图片到笔记                 | notes          | `notes/SKILL.md`          |
| 上传文件、添加网页链接、搜索知识库、浏览知识库内容、获取知识库信息、获取可添加的知识库列表 | knowledge-base | `knowledge-base/SKILL.md` |
| 查看原文、分析原文、导出原文（需要 media_id）                                              | knowledge-base | `knowledge-base/SKILL.md` |

### ⚠️ 易混淆场景

| 用户说的                                                 | 实际意图                 | 正确路由                                                    |
| -------------------------------------------------------- | ------------------------ | ----------------------------------------------------------- |
| "把这段内容添加到知识库XX里的笔记YY"                     | 往已有**笔记**追加内容   | **notes** — 先搜索笔记获取 `note_id`，再用 `append_doc`     |
| "把这个写到XX笔记里"、"记到XX笔记"                       | 往已有**笔记**追加内容   | **notes** — `append_doc`                                    |
| "把这篇笔记添加到知识库"                                 | 将笔记关联到**知识库**   | **knowledge-base** — `add_knowledge` with `media_type=11`   |
| "上传文件到知识库"                                       | 上传**文件**到知识库     | **knowledge-base** — `create_media` → COS → `add_knowledge` |
| "新建一篇笔记记录这些内容"                               | **创建**新笔记           | **notes** — `import_doc`                                    |
| "帮我记一下"、"记录一下"、"保存为笔记"（未指定已有笔记） | 意图不明确，**需要确认** | **notes** — 先询问用户是创建新笔记还是追加到哪篇已有笔记    |
| "添加到笔记里"（未指定具体哪篇）                         | 意图不明确，**需要确认** | **notes** — 先询问用户是创建新笔记还是追加到哪篇已有笔记    |

### ⚠️ 跨模块任务 — 必须读取两个子模块

某些意图跨越 notes 和 knowledge-base 两个模块。**不要只读取一个子模块就开始执行**，必须先读取两个模块的 SKILL.md 再按顺序操作。

| 用户说的                             | 实际流程                                      | 读取顺序                                               |
| ------------------------------------ | --------------------------------------------- | ------------------------------------------------------ |
| "把知识库里的XX内容记到笔记"         | KB 搜索/读取 → Notes 创建/追加                | 先读 `knowledge-base/SKILL.md` → 再读 `notes/SKILL.md` |
| "查看原文"（知识库中的笔记类型媒体） | KB `get_media_info` → Notes `get_doc_content` | 先读 `knowledge-base/SKILL.md` → 再读 `notes/SKILL.md` |
| "把这篇笔记添加到知识库"             | Notes 搜索获取 note_id → KB `add_knowledge`   | 先读 `notes/SKILL.md` → 再读 `knowledge-base/SKILL.md` |

**规则**：如果用户意图同时涉及「笔记」和「知识库」，或者 API 响应揭示需要另一个模块（如 `media_type=11` 表示笔记类型），必须读取两个子模块再继续。

**核心判断规则**：

- 目标是**笔记的内容**（读、写、追加）→ notes 模块
- 目标是**知识库的条目**（上传文件、添加链接、关联笔记到知识库）→ knowledge-base 模块
- 目标是**获取知识库条目的原始内容**（查看原文、分析原文、导出原文）→ knowledge-base 模块（若原文是笔记，会跨模块到 notes `get_doc_content`）
- 用户提到"知识库"只是在**描述笔记的位置**（如"知识库里的那篇笔记"），真正操作对象仍是笔记 → notes 模块
- 将本地图片插入笔记时，必须由 notes 模块完成图片换链；不得调用 knowledge-base 的 `create_media`、`add_knowledge` 或 `get_media_info` 代替

## 凭证（Credentials）

本插件（`dsh-plugin-ima-skills`）在每次工具调用时自行解析凭证，**不需要把密钥写进对话、shell 命令或文件**。优先级：

1. DSH 凭据库 `$DSH_HOME/.credentials.yaml` 的 `refs` 中的 `IMA_OPENAPI_CLIENTID` 与 `IMA_OPENAPI_APIKEY`
2. 进程环境变量 `IMA_OPENAPI_CLIENTID` / `IMA_OPENAPI_APIKEY`（兼容 `IMA_CLIENT_ID` / `IMA_API_KEY`）
3. 配置文件 `~/.config/ima/client_id` 与 `~/.config/ima/api_key`

Client ID 与 API Key 在 https://ima.qq.com/agent-interface 获取。三者都没有时，`ima` 工具会以错误结束并给出修复说明；此时把说明展示给用户，**不要**尝试任何数据接口。

> **凭据边界：** 凭证只作为 HTTP 头发往 `https://ima.qq.com`。文件上传使用 `create_media` 返回的临时 COS 凭证访问 `*.myqcloud.com`，用户凭证不会发给 COS。
> **脚本路径：** 经 bash 运行的脚本（`notes/scripts/note-images.cjs`、`knowledge-base/scripts/cos-upload.cjs`、`ima_api.cjs`）只认上面的第 2、3 条来源。用户只在 DSH 凭据库配置了凭证时，脚本类操作会失败：让用户补 `~/.config/ima/` 文件，或改用 `ima` 工具完成等价调用。

## 调用方式（`ima` 工具）

所有 IMA OpenAPI 请求都是 **HTTP POST + JSON Body**，仅发往官方 Base URL `https://ima.qq.com`。在 DSH 里通过 `ima` 工具发起，参数为 `api_path` 与 `body`：

ima({ api_path: "openapi/note/v1/list_notebook", body: { cursor: "0", limit: 20 } })

- `api_path`：Base URL 之后的路径，例如 `openapi/note/v1/search_note`、`openapi/wiki/v1/create_media`。
- `body`：该接口的 JSON 请求体，字段见各模块文档与 `references/api.md`。
- **不要在 bash 里执行 `ima_api`。** 各模块文档中的 `ima_api "<api_path>" '<body JSON>'` 是等价示意，一律翻译成一次 `ima` 工具调用。
- 文档里 `X=$(ima_api "path" 'body')` 这种把响应存进变量的写法，改为先调用工具，再从返回 JSON 的 `data` 里取需要的字段（例如 `create_media` 返回的 `coskey`）。
- 不要为构造请求在 bash 里拼 JSON、转义引号或回显凭证。

### 返回与错误处理

工具返回值就是接口响应 JSON：

- `{"code": 0, "msg": "...", "data": {...}}`：成功，从 `data` 取业务字段。
- `code≠0`：后端业务错误（参数不合法、权限不足、资源不存在等），**直接把 `msg` 展示给用户**；常见错误码见各子模块「错误处理」章节。
- 工具以错误结束（`isError`）时，`msg` 已包含具体原因（缺少凭证、`api_path` 非法、HTTP 非 2xx、网络错误等），可直接展示并按提示修复。
- 输出过大时工具会截断并注明；需要更多内容时缩小 `limit` 或继续分页。

## 版本

本插件内置官方 `ima-skill` 1.1.10（来源与升级方式见 `SOURCE.md`）。版本随插件维护，**不执行上游的每日更新检查**；需要升级时更新 `dsh-plugin-ima-skills` 插件。


---

## Detailed Rules Reference

> 下面的章节是写入类接口的实现细节。仅在对应模块或情形适用时参考。

### Detailed UTF-8 Encoding Rules

> **此规则为强制性要求，不可跳过。** 非法编码会导致内容在 IMA 中显示为乱码，且无法修复，必须重新写入。
>
> **适用范围：notes 模块**（`import_doc`、`append_doc` 等文本写入 API）。
>
> **不适用于 knowledge-base 模块的文件上传**：上传文件时必须保持文件原始内容，不得转码。文件以二进制方式上传，服务端自行处理。

**每次调用 notes 写入类 API（`import_doc`/`append_doc`）之前，必须对 `content`、`title` 等所有字符串字段执行 UTF-8 编码校验/转换。** 无论内容来源如何——用户直接输入、从文件读取、WebFetch 抓取、剪贴板粘贴、外部 API 返回——都不能假设已经是合法 UTF-8，必须显式确认。

#### 强制检查清单（notes 模块写入前）

在构造 notes 写入请求的 body **之前**，完成以下步骤：

1. **来自文件的内容**：先检测文件编码，转为 UTF-8 后再读入变量（注意：这是指读取文件内容作为笔记正文写入，不是上传文件到知识库）
2. **来自 WebFetch / HTTP 请求的内容**：响应可能为 GBK/Latin-1 等，必须转码
3. **来自用户输入或变量拼接的内容**：清洗非法 UTF-8 字节（`\xff\xfe` 等）
4. **标题字段同理**：`title` 也必须为合法 UTF-8

#### 各环境转码方法

**Python（推荐，几乎所有环境都有）：**

```bash
# 读取文件，自动检测编码并转为 UTF-8
content=$(python3 -c "
import sys
data = open('tmpfile', 'rb').read()
for enc in ['utf-8', 'gbk', 'gb2312', 'big5', 'latin-1']:
    try:
        sys.stdout.write(data.decode(enc))
        break
    except (UnicodeDecodeError, LookupError):
        continue
" 2>/dev/null)

# 如果内容已在变量中，清洗非法 UTF-8 字节
content=$(printf '%s' "$content" | python3 -c "import sys; sys.stdout.write(sys.stdin.buffer.read().decode('utf-8','ignore'))")
```

**Node.js：**

```bash
content=$(node -e "const fs=require('fs');const buf=fs.readFileSync('tmpfile');process.stdout.write(buf.toString('utf8'))")
# 已知编码（如 GBK）：
content=$(node -e "const fs=require('fs');process.stdout.write(new TextDecoder('gbk').decode(fs.readFileSync('tmpfile')))")
```

**Unix (macOS/Linux)：**

```bash
content=$(iconv -f "$(file -b --mime-encoding tmpfile)" -t UTF-8 tmpfile 2>/dev/null || cat tmpfile)
```

**Windows PowerShell：**

```powershell
# 读取非 UTF-8 文件并转码
$content = [System.IO.File]::ReadAllText('tmpfile', [System.Text.Encoding]::Default)
[System.IO.File]::WriteAllText('tmpfile.utf8', $content, [System.Text.Encoding]::UTF8)
```
