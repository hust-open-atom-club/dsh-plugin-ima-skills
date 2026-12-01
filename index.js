/**
 * DeepSeek Harness plugin for the official IMA (ima.qq.com) skill.
 *
 * The plugin ships the upstream `ima-skill` documentation tree under
 * `./assets/ima-skill` and exposes it as the `ima` skill, whose resource base is
 * that directory so paths such as `notes/SKILL.md`, `knowledge-base/SKILL.md`
 * and `notes/scripts/note-images.cjs` resolve for the model.
 *
 * All IMA OpenAPI traffic goes through one model-facing `ima` tool. The tool
 * resolves the user's Client ID / API Key itself and never puts them in a
 * command line, a tool argument, or a log entry:
 *
 *   1. DSH credential store (`$DSH_HOME/.credentials.yaml` refs, also covering
 *      the launch environment and `.env` fallbacks the provider layers)
 *   2. process environment (`IMA_OPENAPI_CLIENTID` / `IMA_OPENAPI_APIKEY`)
 *   3. `~/.config/ima/client_id` and `~/.config/ima/api_key`, the location the
 *      upstream skill and OpenClaw deployments already use
 *
 * `routes.js` serves the plugin page's credential card over loopback HTTP; that
 * card writes the two references in source 1 through the same credential seam.
 */

import { fileURLToPath } from 'node:url'
import {
  MAX_TIMEOUT_MS,
  SETUP_MESSAGE,
  SKILL_DIR,
  SKILL_NAME,
  TOOL_NAME,
  boundText,
  configWithDefaults,
  imaPost,
  parseApiPath,
  readSkill,
  resolveCredentials,
  skillVersion,
  textOf,
} from './core.js'
import { registerRoutes } from './routes.js'

/** Loader row id; a profile patch targets this id to change the plugin. */
export const name = 'ima-skills'

/** The tool and skill registries must exist before activation. */
export const inject = ['tools', 'skills']

const TOOL_DESCRIPTION = [
  '呼叫 IMA OpenAPI（ima.qq.com）完成 ima 笔记与知识库操作。',
  '`api_path` 是 Base URL 之后的路径，例如 `openapi/note/v1/search_note`、`openapi/wiki/v1/create_media`；',
  '`body` 是该接口的 JSON 请求体，字段见已加载的 `ima` 技能与它的 `references/api.md`。',
  '凭证由插件自行解析，不要为调用准备或回显凭证，也不要在 bash 里执行技能文档中的 `ima_api` 示例命令。',
  '返回值是接口响应 JSON：`code` 为 0 表示成功，从 `data` 取业务字段；`code` 非 0 时把 `msg` 展示给用户。',
].join('')

const PARAMETERS = {
  type: 'object',
  properties: {
    api_path: {
      type: 'string',
      description: 'Base URL 之后的接口路径，必须以 `openapi/` 开头，例如 `openapi/note/v1/list_notebook`。',
    },
    body: {
      type: 'object',
      description: '请求体 JSON 对象；无参数接口传空对象或省略。',
      additionalProperties: true,
    },
    timeout_ms: {
      type: 'integer',
      description: '本次请求的超时毫秒数，默认取插件配置，上限 120000。',
    },
  },
  required: ['api_path'],
  additionalProperties: false,
}

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    api_path: { type: 'string' },
    status: { type: 'integer' },
    body: { type: 'string' },
    truncated: { type: 'boolean' },
    duration_ms: { type: 'integer' },
  },
  required: ['api_path', 'status', 'body', 'truncated', 'duration_ms'],
  additionalProperties: false,
}

/**
 * Validate the model-supplied arguments.
 *
 * @param {unknown} raw - tool arguments.
 * @returns {{ apiPath: string, body: Record<string, unknown>, timeoutMs?: number }} normalized input.
 */
function parseInput(raw) {
  const input = raw !== null && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {}
  const apiPath = parseApiPath(input.api_path)
  const body = input.body
  if (body !== undefined && (body === null || typeof body !== 'object' || Array.isArray(body))) {
    throw new Error('body 必须是 JSON 对象。')
  }
  const timeout = input.timeout_ms
  const timeoutMs = typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0
    ? Math.min(Math.round(timeout), MAX_TIMEOUT_MS)
    : undefined
  return {
    apiPath,
    body: /** @type {Record<string, unknown>} */ (body ?? {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  }
}

/**
 * Register the `ima` tool, the `ima` skill, and the plugin page's routes.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {unknown} rawConfig - the Loader row's `config`.
 */
export function apply(ctx, rawConfig) {
  const warn = (message) => {
    if (typeof ctx.logger === 'object' && ctx.logger !== null && typeof ctx.logger.warn === 'function') {
      ctx.logger.warn(message)
      return
    }
    console.warn(`[ima-skills] ${message}`)
  }
  const config = configWithDefaults(rawConfig, warn)
  const version = skillVersion()

  const registerTool = () => ctx.tools.register({
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => {
        const result = /** @type {{body: string, status: number}} */ (value)
        const prefix = result.status >= 200 && result.status < 300 ? '' : `HTTP ${result.status}\n\n`
        return [{ type: 'text', text: `${prefix}${result.body}` }]
      },
    },
    async execute(rawArgs, exec) {
      const input = parseInput(rawArgs)
      const credentials = await resolveCredentials(ctx)
      if (credentials.clientId === undefined || credentials.apiKey === undefined) {
        const missing = [
          credentials.clientId === undefined ? 'Client ID' : undefined,
          credentials.apiKey === undefined ? 'API Key' : undefined,
        ].filter(Boolean).join(' / ')
        throw new Error(`${missing} 缺失。\n${SETUP_MESSAGE}`)
      }

      const timeoutMs = Math.min(input.timeoutMs ?? config.timeoutMs, MAX_TIMEOUT_MS)
      let result
      try {
        result = await imaPost({
          baseUrl: config.baseUrl,
          apiPath: input.apiPath,
          body: input.body,
          credentials: /** @type {{clientId: {value: string}, apiKey: {value: string}}} */ (credentials),
          skillVersion: version,
          timeoutMs,
          ...(exec.signal === undefined ? {} : { signal: exec.signal }),
        })
      } catch (error) {
        if (exec.signal !== undefined && exec.signal.aborted) {
          throw new Error(`IMA 请求已取消：POST ${input.apiPath}`)
        }
        const timedOut = error instanceof Error && error.name === 'AbortError'
        throw new Error(timedOut
          ? `IMA 请求在 ${timeoutMs}ms 后中止：POST ${input.apiPath}`
          : `IMA 请求失败：POST ${input.apiPath} — ${error instanceof Error ? error.message : String(error)}`)
      }

      const bounded = boundText(result.text === '' ? '{}' : result.text, config.maxOutputBytes)
      if (result.status < 200 || result.status >= 300) {
        throw new Error(`IMA 返回 HTTP ${result.status}：\n${bounded.text}`)
      }
      return {
        api_path: input.apiPath,
        status: result.status,
        body: bounded.text,
        truncated: bounded.truncated,
        duration_ms: result.durationMs,
      }
    },
    presentCall(rawArgs) {
      const apiPath = /** @type {{api_path?: unknown}} */ (rawArgs ?? {}).api_path
      return { card: 'terminal', title: typeof apiPath === 'string' ? `ima ${apiPath}` : 'ima' }
    },
    presentResult(_rawArgs, result) {
      return {
        card: 'terminal',
        output: textOf(result.content),
        ...(result.isError ? { title: 'IMA 调用失败' } : {}),
      }
    },
  })

  if (typeof ctx.effect === 'function') ctx.effect(registerTool)
  else registerTool()

  const skill = readSkill(warn)
  if (skill !== undefined) {
    const registerSkill = () => ctx.skills.register({
      name: SKILL_NAME,
      description: skill.description,
      source: 'bundled',
      content: skill.content,
      resourceBase: { kind: 'directory', path: fileURLToPath(SKILL_DIR) },
    })
    if (typeof ctx.effect === 'function') ctx.effect(registerSkill)
    else registerSkill()
  }

  registerRoutes(ctx, config)
}
