/**
 * Shared plumbing for the IMA plugin: the vendored skill document, credential
 * resolution, request defaults, and the one HTTP call the tool and the browser
 * endpoints both make.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Directory holding the vendored upstream skill tree. */
export const SKILL_DIR = new URL('./assets/ima-skill/', import.meta.url)

export const SKILL_NAME = 'ima'
export const TOOL_NAME = 'ima'

export const DEFAULT_BASE_URL = 'https://ima.qq.com'
export const DEFAULT_TIMEOUT_MS = 30_000
export const MAX_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_OUTPUT_BYTES = 1_048_576

/** Referencing names, in the order DSH resolves them. */
export const CLIENT_ID_REFS = ['IMA_OPENAPI_CLIENTID', 'IMA_CLIENT_ID']
export const API_KEY_REFS = ['IMA_OPENAPI_APIKEY', 'IMA_API_KEY']

/** Credential store keys the browser form writes. */
export const CLIENT_ID_STORE_REF = CLIENT_ID_REFS[0]
export const API_KEY_STORE_REF = API_KEY_REFS[0]

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/

const DEFAULT_DESCRIPTION =
  '统一的 IMA OpenAPI 技能：搜索、浏览、创建、追加 ima 笔记，上传文件与网页到 ima 知识库，检索知识库内容。'

export const SETUP_MESSAGE = [
  '未找到 IMA 凭证（Client ID / API Key）。',
  '在 https://ima.qq.com/agent-interface 点击「获取API Key」拿到 Client ID 和 API Key，然后任选一种方式保存：',
  '1) DSH 凭据库：在 $DSH_HOME/.credentials.yaml 的 refs 下写入 IMA_OPENAPI_CLIENTID 与 IMA_OPENAPI_APIKEY；',
  '2) 配置文件：mkdir -p ~/.config/ima，把两个值分别写入 ~/.config/ima/client_id 与 ~/.config/ima/api_key；',
  '3) 环境变量：启动 DSH 前导出 IMA_OPENAPI_CLIENTID 与 IMA_OPENAPI_APIKEY。',
  '保存后重试即可，不需要重启会话。',
].join('\n')

/**
 * Read the shipped SKILL.md and split its YAML frontmatter from the body.
 *
 * @param {(message: string) => void} warn - diagnostic sink.
 * @returns {{ description: string, content: string } | undefined} catalog summary and body.
 */
export function readSkill(warn) {
  try {
    const markdown = readFileSync(new URL('SKILL.md', SKILL_DIR), 'utf8')
    const match = FRONTMATTER.exec(markdown)
    if (match === null) return { description: DEFAULT_DESCRIPTION, content: markdown.trimStart() }
    return {
      description: descriptionOf(match[1]) ?? DEFAULT_DESCRIPTION,
      content: markdown.slice(match[0].length).trimStart(),
    }
  } catch (error) {
    warn(`内置的 ima 技能文档读取失败：${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

/**
 * Pull the (possibly block-form) `description` out of skill frontmatter.
 *
 * @param {string} frontmatter - YAML text between the `---` fences.
 * @returns {string | undefined} one-line summary, when the field is present.
 */
function descriptionOf(frontmatter) {
  const lines = frontmatter.split('\n')
  const start = lines.findIndex(line => line.startsWith('description:'))
  if (start < 0) return undefined
  const first = lines[start].slice('description:'.length).replace(/^\s*\|/, '').trim()
  const rest = []
  if (first) rest.push(first)
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break
    const text = line.trim()
    if (text) rest.push(text)
  }
  const joined = rest.join(' ').replace(/\s+/g, ' ').trim()
  return joined === '' ? undefined : joined
}

/**
 * Resolve one credential from the DSH store, the environment, or a file.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {readonly string[]} refs - environment-variable style names to try.
 * @param {string} file - fallback file holding the raw value.
 * @returns {Promise<{ value: string, source: string } | undefined>} the value and its source label.
 */
async function resolveOne(ctx, refs, file) {
  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
  if (credentials !== undefined && typeof credentials.resolve === 'function') {
    for (const ref of refs) {
      try {
        const resolved = await credentials.resolve(ref)
        if (resolved !== undefined && typeof resolved.value === 'string' && resolved.value !== '') {
          return { value: resolved.value, source: `credential:${resolved.source ?? ref}` }
        }
      } catch {
        // A refusing provider falls through to the remaining sources.
      }
    }
  }
  for (const ref of refs) {
    const value = process.env[ref]
    if (typeof value === 'string' && value !== '') return { value, source: `env:${ref}` }
  }
  try {
    const value = readFileSync(file, 'utf8').trim()
    if (value !== '') return { value, source: `file:${file}` }
  } catch {
    // Missing or unreadable file: report the credential as absent.
  }
  return undefined
}

/**
 * Resolve both IMA credentials, including where each one came from.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @returns {Promise<{ clientId?: {value: string, source: string}, apiKey?: {value: string, source: string} }>} resolved halves.
 */
export async function resolveCredentials(ctx) {
  const home = homedir()
  const [clientId, apiKey] = await Promise.all([
    resolveOne(ctx, CLIENT_ID_REFS, join(home, '.config', 'ima', 'client_id')),
    resolveOne(ctx, API_KEY_REFS, join(home, '.config', 'ima', 'api_key')),
  ])
  return {
    ...(clientId === undefined ? {} : { clientId }),
    ...(apiKey === undefined ? {} : { apiKey }),
  }
}

/**
 * Enumerate, without reading any secret, which source layers hold a value for
 * one credential: the DSH store (with the provider's masked preview), the
 * launch environment by variable name, and the compatibility file.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {readonly string[]} refs - environment-variable style names, in order.
 * @param {string} file - compatibility file for this credential.
 * @returns {Promise<{ store: { ref: string, masked: string | null } | null, env: string | null, file: string | null }>} layers.
 */
export async function describeLayers(ctx, refs, file) {
  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
  let store = null
  let env = null
  let dotenv = null
  if (credentials !== undefined && typeof credentials.describe === 'function') {
    for (const ref of refs) {
      try {
        const info = await credentials.describe(ref)
        if (info === undefined || info.configured !== true) continue
        // The provider reports the layer that supplied the value: `file` is the
        // store it manages, while an exported variable or a `.env` entry is not
        // stored at all and must not be presented as a saved credential.
        const source = typeof info.source === 'string' ? info.source : ''
        if (source === 'file') {
          store = { ref, masked: typeof info.masked === 'string' ? info.masked : null }
          break
        }
        if (source === 'env' && env === null) env = ref
        if ((source === 'project-env' || source === 'user-env') && dotenv === null) dotenv = { ref, source }
      } catch {
        // An unavailable provider simply contributes no store layer.
      }
    }
  }
  if (env === null) {
    for (const ref of refs) {
      const value = process.env[ref]
      if (typeof value === 'string' && value !== '') {
        env = ref
        break
      }
    }
  }
  let filePath = null
  try {
    if (readFileSync(file, 'utf8').trim() !== '') filePath = file
  } catch {
    // Absent compatibility file: no layer.
  }
  return { store, env, dotenv, file: filePath }
}

/**
 * Copy the best non-store value into the DSH store. The value travels from
 * process memory to the provider and is never returned to a caller.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ refs: readonly string[], file: string, storeRef: string }} target - credential to promote.
 * @returns {Promise<'saved' | 'no-store' | 'no-source'>} outcome.
 */
export async function saveFromLayer(ctx, target) {
  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
  if (credentials === undefined || typeof credentials.set !== 'function') return 'no-store'
  let value = null
  // A `.env` entry is only visible through the provider, so ask it first: it
  // applies the same precedence as a normal call, and a value it already stores
  // is skipped (nothing to promote).
  if (typeof credentials.resolve === 'function') {
    for (const ref of target.refs) {
      try {
        const resolved = await credentials.resolve(ref)
        if (resolved !== undefined && resolved.source !== 'file'
          && typeof resolved.value === 'string' && resolved.value !== '') {
          value = resolved.value
          break
        }
      } catch {
        // Fall through to the process environment and the file.
      }
    }
  }
  if (value === null) {
    for (const ref of target.refs) {
      const candidate = process.env[ref]
      if (typeof candidate === 'string' && candidate !== '') {
        value = candidate
        break
      }
    }
  }
  if (value === null) {
    try {
      const fromFile = readFileSync(target.file, 'utf8').trim()
      if (fromFile !== '') value = fromFile
    } catch {
      // No file layer either.
    }
  }
  if (value === null) return 'no-source'
  await credentials.set(target.storeRef, value)
  return 'saved'
}

/**
 * Report both stored references without exposing either value.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @returns {Promise<{ available: boolean, writable: boolean, refs: Record<string, unknown> }>} store state.
 */
export async function describeCredentials(ctx) {
  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
  if (credentials === undefined || typeof credentials.describe !== 'function') {
    return { available: false, writable: false, refs: {} }
  }
  const refs = {}
  for (const ref of [CLIENT_ID_STORE_REF, API_KEY_STORE_REF]) {
    try {
      const info = await credentials.describe(ref)
      const source = typeof info.source === 'string' ? info.source : ''
      // Only the provider-managed layer counts as "stored"; an exported variable
      // or a `.env` entry leaves the reference unset in the store.
      const stored = info.configured === true && source === 'file'
      refs[ref] = {
        stored,
        writable: info.writable === true,
        ...(stored && typeof info.masked === 'string' ? { masked: info.masked } : {}),
      }
    } catch (error) {
      refs[ref] = { stored: false, writable: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  const writable = Object.values(refs).some(info => /** @type {{writable?: boolean}} */ (info).writable === true)
  return { available: true, writable, refs }
}

/**
 * Apply defaults to the Loader row's config.
 *
 * @param {unknown} raw - the row's `config`.
 * @param {(message: string) => void} warn - diagnostic sink.
 * @returns {{ baseUrl: string, timeoutMs: number, maxOutputBytes: number }} resolved config.
 */
export function configWithDefaults(raw, warn = () => {}) {
  const input = raw !== null && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {}
  const baseUrl = typeof input.baseUrl === 'string' && input.baseUrl !== ''
    ? input.baseUrl.replace(/\/+$/, '')
    : DEFAULT_BASE_URL
  if (!/^https:\/\//.test(baseUrl)) warn(`baseUrl 不是 https 地址，仍按原值使用：${baseUrl}`)
  const timeoutMs = typeof input.timeoutMs === 'number' && input.timeoutMs > 0
    ? Math.min(Math.round(input.timeoutMs), MAX_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS
  const maxOutputBytes = typeof input.maxOutputBytes === 'number' && input.maxOutputBytes > 0
    ? Math.round(input.maxOutputBytes)
    : DEFAULT_MAX_OUTPUT_BYTES
  return { baseUrl, timeoutMs, maxOutputBytes }
}

/**
 * Read the vendored skill version, used for the `ima-openapi-ctx` header.
 *
 * @returns {string} version string, or `unknown`.
 */
export function skillVersion() {
  try {
    const meta = JSON.parse(readFileSync(new URL('meta.json', SKILL_DIR), 'utf8'))
    return typeof meta.version === 'string' ? meta.version : 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * Clip oversized text and mark the cut.
 *
 * @param {string} text - raw response body.
 * @param {number} limit - byte budget.
 * @returns {{ text: string, truncated: boolean }} text within the budget.
 */
export function boundText(text, limit) {
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes <= limit) return { text, truncated: false }
  const clipped = Buffer.from(text, 'utf8').subarray(0, limit).toString('utf8')
  return {
    text: `${clipped.replace(/\uFFFD+$/u, '')}\n\n… 输出已截断（原 ${bytes} 字节，上限 ${limit} 字节）…`,
    truncated: true,
  }
}

/**
 * POST one IMA OpenAPI request.
 *
 * @param {object} request - call description.
 * @param {string} request.baseUrl - API base URL without a trailing slash.
 * @param {string} request.apiPath - path after the base URL.
 * @param {Record<string, unknown>} request.body - JSON request body.
 * @param {{ clientId: {value: string}, apiKey: {value: string} }} request.credentials - resolved credentials.
 * @param {string} request.skillVersion - value for `ima-openapi-ctx`.
 * @param {number} request.timeoutMs - request deadline.
 * @param {AbortSignal} [request.signal] - caller cancellation.
 * @returns {Promise<{ status: number, text: string, durationMs: number }>} response status and raw text.
 */
export async function imaPost(request) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), request.timeoutMs)
  const onAbort = () => controller.abort()
  const signal = request.signal
  if (signal !== undefined) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const started = Date.now()
  try {
    const response = await fetch(`${request.baseUrl}/${request.apiPath}`, {
      method: 'POST',
      headers: {
        'ima-openapi-clientid': request.credentials.clientId.value,
        'ima-openapi-apikey': request.credentials.apiKey.value,
        'ima-openapi-ctx': `skill_version=${request.skillVersion}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request.body),
      signal: controller.signal,
    })
    const text = await response.text()
    return { status: response.status, text, durationMs: Date.now() - started }
  } finally {
    clearTimeout(timer)
    if (signal !== undefined) signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Validate a model-supplied `api_path`.
 *
 * @param {unknown} apiPath - candidate path.
 * @returns {string} the accepted path.
 */
export function parseApiPath(apiPath) {
  if (typeof apiPath !== 'string' || apiPath === '') {
    throw new Error('缺少必需参数 api_path，例如 "openapi/note/v1/list_notebook"。')
  }
  if (!apiPath.startsWith('openapi/')) {
    throw new Error(`api_path 必须以 "openapi/" 开头，收到 "${apiPath}"。`)
  }
  if (!/^[A-Za-z0-9_/.]+$/.test(apiPath) || apiPath.includes('..')) {
    throw new Error(`api_path 含非法字符，收到 "${apiPath}"。`)
  }
  return apiPath
}

/**
 * Join the text blocks of a settled tool result.
 *
 * @param {readonly {type: string, text?: string}[]} content - result content blocks.
 * @returns {string} concatenated text.
 */
export function textOf(content) {
  return content
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => /** @type {{text: string}} */ (block).text)
    .join('\n\n')
}
