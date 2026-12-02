# ima skill

**ima 技能** 把腾讯 ima（https://ima.qq.com）官方的 `ima-skill` 装进 DeepSeek Harness，并补上它在 DSH 里唯一缺的一环：凭证。

## 能力

- **笔记**：搜索、浏览笔记本、读取正文、新建笔记、追加内容、把本地图片写进笔记。
- **知识库**：上传文件、添加网页链接、检索知识库与条目、读取原文、列出可添加的知识库。
- 两项能力都来自官方技能文档（`notes/` 与 `knowledge-base/`），字段、错误码、分页规则与 ima 官方保持一致。

## 用法

装载后新的会话里会出现 `ima` 技能。第一次使用时它会先加载自身，再按意图加载 `notes/SKILL.md` 或 `knowledge-base/SKILL.md`，然后用下面这个工具完成每一步 API 调用：

```
ima({ api_path: "openapi/note/v1/list_notebook", body: { cursor: "0", limit: 20 } })
```

工具返回接口原始响应 JSON：`code` 为 `0` 即成功，业务字段在 `data` 里。

## 凭证

Client ID 与 API Key 在 https://ima.qq.com/agent-interface 点击「获取API Key」获取。插件每次调用都会按以下顺序解析，**不需要把密钥发进对话、命令或工具参数**：

1. **DSH 凭据库**：`$DSH_HOME/.credentials.yaml` 的 `refs` 下的 `IMA_OPENAPI_CLIENTID` 与 `IMA_OPENAPI_APIKEY`。
2. **进程环境变量**：`IMA_OPENAPI_CLIENTID` / `IMA_OPENAPI_APIKEY`（兼容 `IMA_CLIENT_ID` / `IMA_API_KEY`）。
3. **配置文件**：`~/.config/ima/client_id` 与 `~/.config/ima/api_key`（官方 `ima-skill` 与 OpenClaw 使用的同一位置）。

解析到凭证后立即生效，无需重启会话。三者都缺失时，`ima` 工具会以错误结束并给出上述三种配置方式。

### 插件页凭据卡片

在 **插件** 页打开本插件的行页面，有一张「IMA 凭据」卡片：

- 顶部一条**生效状态**：当前是哪一层在生效（DSH 凭据库 / 环境变量 / `~/.config/ima` 文件），并写明优先级；
- 每个字段标出**被覆盖的来源**：例如凭据库里存了值，卡片会指出"已被覆盖：环境变量 …、~/.config/ima 文件"——这是"文件明明能用的密钥突然失效"最常见的原因；
- 两个输入框只写不读：保存时经 `ctx.credentials.set` 写进 `$DSH_HOME/.credentials.yaml`，页面永远拿不到明文；**覆盖已存值需要二次确认**；
- 凭据库里还没有这个字段、但环境变量或文件里有值时，出现「从环境变量导入 / 从文件导入」，一键把那份值提升进凭据库（值在 host 内部传递，不经过浏览器）；
- 「验证连接」用当前生效的凭证调一次 `openapi/note/v1/list_notebook`（`limit=1`，只读），把 HTTP 状态、业务 `code` 与耗时显示出来；
- 卡片背后的五个 loopback 接口只接受本机回环连接、回环 Host 头与同源请求。

## 已知边界

- 上游文档中经 bash 运行的脚本（`notes/scripts/note-images.cjs`、`knowledge-base/scripts/cos-upload.cjs`）只认第 2、3 种凭证来源；只在 DSH 凭据库配置了凭证时，这类脚本操作需要用 `~/.config/ima/` 文件补齐，或改由 `ima` 工具完成等价调用。
- 插件内置官方技能版本 1.1.10，不执行上游的每日更新检查；升级技能随插件版本发布。
- 凭证只发送到 `https://ima.qq.com`；文件上传使用 `create_media` 返回的临时 COS 凭证访问 `*.myqcloud.com`。

## 配置项

Loader 行（`ima-skills`）的 `config` 支持：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `baseUrl` | `https://ima.qq.com` | IMA OpenAPI 基址，一般不需要改。 |
| `timeoutMs` | `30000` | 单次请求超时，上限 `120000`。 |
| `maxOutputBytes` | `1048576` | 单次返回内容的字节上限，超出会截断并注明。 |

## 开发

```bash
node --test test/*.test.js
```

`test/credential-api.test.js` 用假的凭据缝与本地 stub 服务器覆盖三层优先级、被覆盖来源、保存/导入/清除与验证成功/失败两种返回，并断言序列化结果里不出现明文。

## 安装

在 DSH 的 **插件** 页面用 **添加插件** 选择本目录，或用 `plugin_manager` 的 `install_bundle` 指向本目录。安装后新会话即可使用。

## 发布

发布由 GitHub Actions 的 npm trusted publishing（OIDC）完成：CI 里没有 `NPM_TOKEN`，也不需要一次性密码。

1. 改 `package.json` 的 `version` 并合并到 `main`。
2. 在 GitHub 上以该版本号打 tag 并发布 Release（tag 形如 `v0.2.1`，需与 `version` 一致）。
3. `.github/workflows/publish.yml` 由 Release 触发（也可在 Actions 页手动运行）：先跑测试，再检查该版本是否已发布，未发布则执行 `npm publish --provenance`。同一版本重复触发会跳过；手动运行只允许在 `main` 上进行。

**首次发布是唯一的例外。** npm 要求包已存在于 registry 才能配置 trusted publisher，所以第一版必须手动发布一次：

```bash
npm login
npm publish --access public
```

发布后到包的 Settings → Trusted publishing（https://www.npmjs.com/package/@hust-open-atom-club/dsh-plugin-ima-skills/access）添加：

| 字段 | 值 |
| --- | --- |
| Provider | GitHub Actions |
| Repository | `hust-open-atom-club/dsh-plugin-ima-skills` |
| Workflow | `publish.yml` |
| Environment | 留空 |

等价命令行（需要交互式登录与 2FA）：

```bash
npm trust github @hust-open-atom-club/dsh-plugin-ima-skills \
  --repo hust-open-atom-club/dsh-plugin-ima-skills \
  --file publish.yml \
  --allow-publish
```

之后每次发 Release 都由 CI 自动发布并附带 provenance。建议同时在包的 Publishing access 页选择「Require two-factor authentication and disallow tokens」，彻底关掉长期 token 这条路径。

### 排错

- **`npm publish` 报 `404 Not Found - PUT …`**：npm registry 会把「未登录 / 无发布权限」也伪装成 404，并不一定是包名不存在。先 `npm whoami` 确认身份；返回 401 或账号不对时重新 `npm login`（登录会话 token 只有约 2 小时，发布前再登一次）。
- **`npm publish` 报 `EOTP`**：当前账号启用了 2FA，按提示在浏览器完成验证；CI 发布走 OIDC，不需要这一步。
- **Release 触发的 workflow 卡在 `Publish`**：先核对 npm 上的 trusted publisher 配置与 `.github/workflows/publish.yml` 是否一致（仓库名、workflow 文件名 `publish.yml`、environment 留空）。

## 来源与许可

- 插件代码：MIT（见 [LICENSE](LICENSE)），版权行 `Copyright (c) 2026 HUST OpenAtom Club and the dsh-plugin-ima-skills contributors`。
- `assets/ima-skill/`：腾讯 ima 官方发布的 `ima-skills-1.1.10.zip` 内容，来源与改造点见 [assets/ima-skill/SOURCE.md](assets/ima-skill/SOURCE.md)。版权归腾讯，使用需遵守 ima 服务条款，本仓库不主张对其的任何权利。
- `icon.svg`：取自 ima 官方站点图标（`fe-static.ima.myqcloud.com/ima/assets/chat/favicon.svg`），仅用于标识本插件对接的服务；「ima」是腾讯的商标，本插件与腾讯无隶属关系。
