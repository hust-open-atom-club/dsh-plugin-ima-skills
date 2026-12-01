/**
 * Loopback HTTP endpoints behind the plugin's credential card.
 *
 * The browser half cannot reach the credential seam or run an API call on its
 * own, so the host offers four routes under one prefix:
 *
 *   GET  /dsh-plugin-ima-skills/status   - which references are configured, from
 *                                          where, and what each one resolves to.
 *   POST /dsh-plugin-ima-skills/save     - store a Client ID and/or API Key in the
 *                                          DSH credential store (never echoed back).
 *   POST /dsh-plugin-ima-skills/clear    - forget one stored reference.
 *   POST /dsh-plugin-ima-skills/verify   - one read-only IMA request with the
 *                                          credentials that are in effect now.
 *
 * Every route answers only a loopback socket with a loopback Host header and a
 * same-origin `Origin`, on the same terms as the other local-only plugins in
 * this profile: a tunneled or cross-site page gets 403 before any credential
 * is read or written.
 */

import {
  API_KEY_STORE_REF,
  CLIENT_ID_STORE_REF,
  describeCredentials,
  imaPost,
  resolveCredentials,
  skillVersion,
} from './core.js'

/** Route prefix; the browser half hard-codes the same value. */
export const ROUTE_PREFIX = '/dsh-plugin-ima-skills'

const MAX_FIELD_LENGTH = 4096
const MAX_BODY_BYTES = 64 * 1024
const STATUS_URL = 'https://ima.qq.com/agent-interface'
/** Cheapest read-only call: one notebook row, no note content. */
const VERIFY_PATH = 'openapi/note/v1/list_notebook'
const VERIFY_BODY = { cursor: '0', limit: 1 }

/**
 * Write one JSON response.
 *
 * @param {import('node:http').ServerResponse} res - response.
 * @param {number} status - HTTP status.
 * @param {unknown} body - JSON-serializable payload.
 */
function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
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
        reject(new Error('request body too large'))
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

  /** @type {(path: string, handler: (req: any, res: any) => Promise<void>) => void} */
  const route = (path, handler) => {
    effect(() => webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}${path}`,
      handler: async (req, res) => {
        try {
          if (!guard(req, res)) return
          await handler(req, res)
        } catch (error) {
          if (res.headersSent || res.writableEnded) return
          const status = error instanceof HttpError ? error.status : 500
          sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    }))
  }

  /**
   * The payload both the card and the save/clear answers use.
   *
   * @returns {Promise<Record<string, unknown>>} current credential state.
   */
  const snapshot = async () => {
    const [store, effective] = await Promise.all([describeCredentials(ctx), resolveCredentials(ctx)])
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
      ready: effective.clientId !== undefined && effective.apiKey !== undefined,
    }
  }

  route('/status', async (req, res) => {
    if (req.method !== 'GET') throw new HttpError(405, 'GET only')
    sendJson(res, 200, await snapshot())
  })

  route('/save', async (req, res) => {
    if (req.method !== 'POST') throw new HttpError(405, 'POST only')
    const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
    if (credentials === undefined || typeof credentials.set !== 'function') {
      throw new HttpError(501, '这个 profile 没有启用凭据存储，无法保存；请改用 ~/.config/ima 文件或环境变量。')
    }
    const raw = await readBody(req)
    let body
    try {
      body = raw === '' ? {} : JSON.parse(raw)
    } catch {
      throw new HttpError(400, '请求体不是合法 JSON')
    }
    const clientId = cleanSecret(body.clientId, 'Client ID')
    const apiKey = cleanSecret(body.apiKey, 'API Key')
    if (clientId === undefined && apiKey === undefined) throw new HttpError(400, '没有要保存的内容')
    if (clientId !== undefined) await credentials.set(CLIENT_ID_STORE_REF, clientId)
    if (apiKey !== undefined) await credentials.set(API_KEY_STORE_REF, apiKey)
    sendJson(res, 200, await snapshot())
  })

  route('/clear', async (req, res) => {
    if (req.method !== 'POST') throw new HttpError(405, 'POST only')
    const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
    if (credentials === undefined || typeof credentials.unset !== 'function') {
      throw new HttpError(501, '这个 profile 没有启用凭据存储，无法清除。')
    }
    const raw = await readBody(req)
    let body
    try {
      body = raw === '' ? {} : JSON.parse(raw)
    } catch {
      throw new HttpError(400, '请求体不是合法 JSON')
    }
    if (body.field === 'clientId') await credentials.unset(CLIENT_ID_STORE_REF)
    else if (body.field === 'apiKey') await credentials.unset(API_KEY_STORE_REF)
    else if (body.field === 'both') {
      await credentials.unset(CLIENT_ID_STORE_REF)
      await credentials.unset(API_KEY_STORE_REF)
    } else throw new HttpError(400, 'field 必须是 clientId、apiKey 或 both')
    sendJson(res, 200, await snapshot())
  })

  route('/verify', async (req, res) => {
    if (req.method !== 'POST') throw new HttpError(405, 'POST only')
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
    sendJson(res, 200, {
      ok: !failed,
      httpStatus: result.status,
      code: code === undefined ? null : code,
      msg: parsed === undefined ? excerpt(result.text) : String(parsed.msg ?? ''),
      sources: {
        clientId: credentials.clientId.source,
        apiKey: credentials.apiKey.source,
      },
      durationMs: result.durationMs,
    })
  })
}
