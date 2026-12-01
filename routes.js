/**
 * Loopback HTTP endpoints behind the plugin's credential card.
 *
 * The browser half cannot reach the credential seam or run an API call on its
 * own, so the host offers five routes under one prefix:
 *
 *   GET  /dsh-plugin-ima-skills/status   - which layers hold a value, which one
 *                                          is in effect, whether the reference is
 *                                          actually stored, and the store's masked
 *                                          preview. No secret ever crosses.
 *   POST /dsh-plugin-ima-skills/save     - store a Client ID and/or API Key in the
 *                                          DSH credential store.
 *   POST /dsh-plugin-ima-skills/import   - promote the env / file value into that
 *                                          store, so the card can retire the
 *                                          shadowed layer.
 *   POST /dsh-plugin-ima-skills/clear    - forget one stored reference.
 *   POST /dsh-plugin-ima-skills/verify   - one read-only IMA request with the
 *                                          credentials that are in effect now.
 *
 * Every route answers only a loopback socket with a loopback Host header and a
 * same-origin `Origin`: a tunneled or cross-site page gets 403 before any
 * credential is read or written.
 */

import {
  API_KEY_STORE_REF,
  CLIENT_ID_STORE_REF,
  describeCredentials,
  describeLayers,
  imaPost,
  resolveCredentials,
  saveFromLayer,
  skillVersion,
} from './core.js'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Route prefix; the browser half hard-codes the same value. */
export const ROUTE_PREFIX = '/dsh-plugin-ima-skills'

const MAX_FIELD_LENGTH = 4096
const MAX_BODY_BYTES = 64 * 1024
const STATUS_URL = 'https://ima.qq.com/agent-interface'
/** Cheapest read-only call: one notebook row, no note content. */
const VERIFY_PATH = 'openapi/note/v1/list_notebook'
const VERIFY_BODY = { cursor: '0', limit: 1 }

/** One environment-variable name per stored reference, plus the legacy alias. */
const FIELDS = {
  clientId: {
    storeRef: CLIENT_ID_STORE_REF,
    refs: ['IMA_OPENAPI_CLIENTID', 'IMA_CLIENT_ID'],
    file: join(homedir(), '.config', 'ima', 'client_id'),
    label: 'Client ID',
  },
  apiKey: {
    storeRef: API_KEY_STORE_REF,
    refs: ['IMA_OPENAPI_APIKEY', 'IMA_API_KEY'],
    file: join(homedir(), '.config', 'ima', 'api_key'),
    label: 'API Key',
  },
}

class HttpError extends Error {
  /**
   * @param {number} status - HTTP status to answer.
   * @param {string} message - user-facing reason.
   */
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/**
 * Describe one layer set as the card's short labels.
 *
 * @param {{ store: { ref: string, masked: string | null } | null, env: string | null, file: string | null }} layers - layers holding a value.
 * @returns {{ store: string | null, env: string | null, file: string | null }} display labels.
 */
function labelLayers(layers) {
  return {
    // A value stored under the legacy alias still counts as stored.
    stored: layers.store !== null,
    store: layers.store === null ? null : layers.store.masked ?? '已保存',
    storedRef: layers.store === null ? null : layers.store.ref,
    env: layers.env,
    dotenv: layers.dotenv === null ? null : layers.dotenv.source,
    file: layers.file,
  }
}

/**
 * Read one module's business behaviour, independent of the transport.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ baseUrl: string, timeoutMs: number, maxOutputBytes: number }} config - plugin config.
 * @returns {{ status: () => Promise<Record<string, unknown>>, save: (body: Record<string, unknown>) => Promise<Record<string, unknown>>, clear: (body: Record<string, unknown>) => Promise<Record<string, unknown>>, importFrom: (body: Record<string, unknown>) => Promise<Record<string, unknown>>, verify: () => Promise<Record<string, unknown>> }} the credential surface.
 */
export function createCredentialApi(ctx, config) {
  /**
   * The payload the card renders.
   *
   * @returns {Promise<Record<string, unknown>>} current credential state.
   */
  const status = async () => {
    const [store, effective, clientLayers, keyLayers] = await Promise.all([
      describeCredentials(ctx),
      resolveCredentials(ctx),
      describeLayers(ctx, FIELDS.clientId.refs, FIELDS.clientId.file),
      describeLayers(ctx, FIELDS.apiKey.refs, FIELDS.apiKey.file),
    ])
    const layers = { clientId: labelLayers(clientLayers), apiKey: labelLayers(keyLayers) }
    return {
      ok: true,
      statusUrl: STATUS_URL,
      store: store.available
        ? { available: true, writable: store.writable, refs: store.refs }
        : { available: false, writable: false, refs: {} },
      effective: {
        clientId: effective.clientId === undefined ? null : effective.clientId.source,
        apiKey: effective.apiKey === undefined ? null : effective.apiKey.source,
      },
      layers,
      // Layers that hold a value while another one wins: the card says so out
      // loud, because a stale store entry is the usual reason a working file
      // credential suddenly stops working.
      shadowed: {
        clientId: shadowedOf(clientLayers, effective.clientId?.source),
        apiKey: shadowedOf(keyLayers, effective.apiKey?.source),
      },
      ready: effective.clientId !== undefined && effective.apiKey !== undefined,
    }
  }

  const credentialsService = () => (typeof ctx.get === 'function' ? ctx.get('credentials') : undefined)

  const requireStore = (action) => {
    const credentials = credentialsService()
    if (credentials === undefined || typeof credentials[action] !== 'function') {
      throw new HttpError(501, '这个 profile 没有启用凭据存储；请改用 ~/.config/ima 文件或环境变量。')
    }
    return credentials
  }

  const save = async (body) => {
    const credentials = requireStore('set')
    const clientId = cleanSecret(body.clientId, 'Client ID')
    const apiKey = cleanSecret(body.apiKey, 'API Key')
    if (clientId === undefined && apiKey === undefined) throw new HttpError(400, '没有要保存的内容')
    if (clientId !== undefined) await credentials.set(FIELDS.clientId.storeRef, clientId)
    if (apiKey !== undefined) await credentials.set(FIELDS.apiKey.storeRef, apiKey)
    return status()
  }

  const clear = async (body) => {
    const credentials = requireStore('unset')
    const field = body.field
    const targets = field === 'clientId'
      ? [FIELDS.clientId]
      : field === 'apiKey'
        ? [FIELDS.apiKey]
        : field === 'both'
          ? [FIELDS.clientId, FIELDS.apiKey]
          : []
    if (targets.length === 0) throw new HttpError(400, 'field 必须是 clientId、apiKey 或 both')
    // A value stored under the legacy alias has to go as well, otherwise the
    // reference stays configured and the card keeps reporting it.
    for (const target of targets) {
      for (const ref of target.refs) await credentials.unset(ref)
    }
    return status()
  }

  const importFrom = async (body) => {
    requireStore('set')
    const requested = body.field
    const targets = requested === 'clientId'
      ? [['clientId', FIELDS.clientId]]
      : requested === 'apiKey'
        ? [['apiKey', FIELDS.apiKey]]
        : requested === 'both'
          ? [['clientId', FIELDS.clientId], ['apiKey', FIELDS.apiKey]]
          : []
    if (targets.length === 0) throw new HttpError(400, 'field 必须是 clientId、apiKey 或 both')
    const imported = {}
    for (const [name, field] of targets) {
      const fieldLayers = await describeLayers(ctx, field.refs, field.file)
      // Importing over a stored value (canonical or alias) would hide the one in
      // place without saying so; the card saves or clears instead.
      if (fieldLayers.store !== null) throw new HttpError(400, `凭据库里已经存有 ${field.label}，请先清除或直接覆盖保存`)
      imported[name] = await saveFromLayer(ctx, field)
    }
    if (!Object.values(imported).includes('saved')) throw new HttpError(400, '当前没有可导入的环境变量或文件值')
    return { ...(await status()), imported }
  }

  const verify = async () => {
    const credentials = await resolveCredentials(ctx)
    if (credentials.clientId === undefined || credentials.apiKey === undefined) {
      throw new HttpError(400, '还没有可用的凭证，先保存 Client ID 与 API Key。')
    }
    const result = await imaPost({
      baseUrl: config.baseUrl,
      apiPath: VERIFY_PATH,
      body: VERIFY_BODY,
      credentials: /** @type {{clientId: {value: string}, apiKey: {value: string}}} */ (credentials),
      skillVersion: skillVersion(),
      timeoutMs: config.timeoutMs,
    })
    let parsed
    try {
      parsed = JSON.parse(result.text)
    } catch {
      parsed = undefined
    }
    const code = parsed === undefined ? undefined : parsed.code
    const failed = result.status < 200 || result.status >= 300 || (typeof code === 'number' && code !== 0)
    return {
      ok: !failed,
      httpStatus: result.status,
      code: code === undefined ? null : code,
      msg: parsed === undefined ? excerpt(result.text) : String(parsed.msg ?? ''),
      sources: {
        clientId: credentials.clientId.source,
        apiKey: credentials.apiKey.source,
      },
      durationMs: result.durationMs,
    }
  }

  return { status, save, clear, importFrom, verify }
}

/**
 * Which layers hold a value while another one is in effect.
 *
 * @param {{ store: unknown, env: string | null, file: string | null }} layers - layers holding a value.
 * @param {string} _field - credential name (kept for call-site clarity).
 * @param {string | undefined} effective - source label currently in effect.
 * @returns {string[]} shadowed layer labels.
 */
function shadowedOf(layers, effective) {
  const winner = effective ?? ''
  // The provider names its own layers: `file` is the store it manages, `env` is
  // the launch environment, and `project-env` / `user-env` are `.env` fallbacks.
  const envInEffect = winner === 'credential:env' || winner.startsWith('env:')
  const shadowed = []
  if (layers.store !== null && !winner.startsWith('credential:file')) shadowed.push('DSH 凭据库')
  if (layers.env !== null && !envInEffect) shadowed.push(`环境变量 ${layers.env}`)
  if (layers.dotenv !== null && winner !== `credential:${layers.dotenv.source}`) shadowed.push(`.env（${layers.dotenv.source}）`)
  if (layers.file !== null && !winner.startsWith('file:')) shadowed.push(layers.file)
  return shadowed
}

/**
 * Trim and bound one submitted credential.
 *
 * @param {unknown} value - submitted value.
 * @param {string} label - field name for the error message.
 * @returns {string | undefined} the trimmed value, or undefined when omitted.
 */
function cleanSecret(value, label) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new HttpError(400, `${label} 必须是字符串`)
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (trimmed.length > MAX_FIELD_LENGTH) throw new HttpError(400, `${label} 过长（上限 ${MAX_FIELD_LENGTH} 字符）`)
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(trimmed)) throw new HttpError(400, `${label} 含控制字符`)
  return trimmed
}

/**
 * Cut a value down for an error message without pretending it was not there.
 *
 * @param {string} text - response text.
 * @param {number} limit - character budget.
 * @returns {string} the excerpt.
 */
function excerpt(text, limit = 400) {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`
}

/**
 * Write one JSON response.
 *
 * @param {import('node:http').ServerResponse} res - response.
 * @param {number} httpStatus - HTTP status.
 * @param {unknown} body - JSON-serializable payload.
 */
function sendJson(res, httpStatus, body) {
  const payload = JSON.stringify(body)
  res.writeHead(httpStatus, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

/**
 * Read a request body, refusing anything oversized.
 *
 * @param {import('node:http').IncomingMessage} req - request.
 * @returns {Promise<string>} raw body text.
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, '请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
    req.on('aborted', () => reject(new Error('aborted')))
  })
}

/**
 * Whether an address belongs to the loopback interface.
 *
 * @param {string | undefined} address - socket peer address.
 * @returns {boolean} true for IPv4/IPv6 loopback forms.
 */
function isLoopbackAddress(address) {
  if (typeof address !== 'string' || address.length === 0) return false
  return address === '::1' || address === '::ffff:127.0.0.1' || address.startsWith('127.')
}

/**
 * Whether the Host header names this machine's loopback interface.
 *
 * @param {string | undefined} host - Host header.
 * @returns {boolean} true for localhost and loopback literal names.
 */
function isLocalHostHeader(host) {
  if (typeof host !== 'string' || host.length === 0) return false
  // `[::1]:3000` must yield `::1`, not `[`: split the port off only outside brackets.
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(host)
  const name = (bracketed === null ? host.split(':')[0] : bracketed[1]).toLowerCase()
  return name === 'localhost' || name === '127.0.0.1' || name === '::1'
}

/**
 * Admit one request, or answer 403 and return false.
 *
 * @param {import('node:http').IncomingMessage} req - request.
 * @param {import('node:http').ServerResponse} res - response.
 * @returns {boolean} whether the handler may continue.
 */
function guard(req, res) {
  if (!isLoopbackAddress(req.socket === undefined ? undefined : req.socket.remoteAddress)) {
    sendJson(res, 403, { ok: false, error: 'loopback only' })
    return false
  }
  const host = /** @type {string | undefined} */ (req.headers.host)
  if (!isLocalHostHeader(host)) {
    sendJson(res, 403, { ok: false, error: 'unexpected host' })
    return false
  }
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin.length > 0) {
    let originHost
    try {
      originHost = new URL(origin).host
    } catch {
      originHost = undefined
    }
    if (originHost !== host) {
      sendJson(res, 403, { ok: false, error: 'cross-origin request' })
      return false
    }
  }
  return true
}

/**
 * Register the credential routes on the browser HTTP carrier.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ baseUrl: string, timeoutMs: number, maxOutputBytes: number }} config - plugin config.
 * @returns {void}
 */
export function registerRoutes(ctx, config) {
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (webServer === undefined) return
  const effect = typeof ctx.effect === 'function' ? ctx.effect.bind(ctx) : (register) => { register() }
  const api = createCredentialApi(ctx, config)

  /**
   * @param {string} path - route suffix.
   * @param {'GET' | 'POST'} method - accepted method.
   * @param {(body: any) => Promise<Record<string, unknown>>} handle - business call.
   */
  const route = (path, method, handle) => {
    effect(() => webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}${path}`,
      handler: async (req, res) => {
        try {
          if (!guard(req, res)) return
          if (req.method !== method) throw new HttpError(405, `${method} only`)
          let body = {}
          if (method === 'POST') {
            const raw = await readBody(req)
            try {
              body = raw === '' ? {} : JSON.parse(raw)
            } catch {
              throw new HttpError(400, '请求体不是合法 JSON')
            }
          }
          sendJson(res, 200, await handle(body))
        } catch (error) {
          if (res.headersSent || res.writableEnded) return
          sendJson(res, error instanceof HttpError ? error.status : 500, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    }))
  }

  route('/status', 'GET', () => api.status())
  route('/save', 'POST', body => api.save(body))
  route('/import', 'POST', body => api.importFrom(body))
  route('/clear', 'POST', body => api.clear(body))
  route('/verify', 'POST', () => api.verify())
}
