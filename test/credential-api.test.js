// Tests for the credential surface behind the plugin-page card: layer
// precedence, shadow reporting, the store writes, and the read-only verify call.
// They run on plain Node (the Host modules import nothing from DSH), with a
// fake credential seam and a stub HTTP server standing in for ima.qq.com.

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'

/** @type {string} */
let home
/** @type {ReturnType<typeof createServer>} */
let imaStub
/** @type {number} */
let imaPort
/** @type {string} */
let lastAuthorization = ''
/** @type {() => Record<string, unknown>} */
let imaAnswer = () => ({ code: 0, msg: 'success', data: {} })

/** A credential seam with the two halves the plugin uses. */
function fakeCredentials() {
  /** @type {Map<string, string>} */
  const store = new Map()
  return {
    store,
    async resolve(ref) {
      return store.has(ref) ? { value: store.get(ref), source: 'file' } : undefined
    },
    async describe(ref) {
      return store.has(ref)
        ? { configured: true, source: 'file', writable: true, masked: '••••' }
        : { configured: false, writable: true }
    },
    async set(ref, value) {
      store.set(ref, value)
    },
    async unset(ref) {
      store.delete(ref)
    },
    async readRecord() {
      return undefined
    },
  }
}

/** @param {string} body */
function json(body) {
  return JSON.parse(body)
}

describe('credential api', () => {
  /** @type {ReturnType<typeof fakeCredentials>} */
  let credentials
  /** @type {ReturnType<typeof import('../routes.js').createCredentialApi>} */
  let api

  before(async () => {
    home = mkdtempSync(join(tmpdir(), 'ima-plugin-test-'))
    mkdirSync(join(home, '.config', 'ima'), { recursive: true })
    process.env.HOME = home
    imaStub = createServer((req, res) => {
      lastAuthorization = String(req.headers['ima-openapi-clientid'] ?? '')
      const answer = imaAnswer()
      res.writeHead(Number(answer.status ?? 200), { 'content-type': 'application/json' })
      res.end(JSON.stringify(answer.body ?? answer))
    })
    await new Promise(resolve => imaStub.listen(0, '127.0.0.1', resolve))
    imaPort = /** @type {import('node:net').AddressInfo} */ (imaStub.address()).port
    const credsModule = await import('../core.js')
    const routes = await import('../routes.js')
    credentials = fakeCredentials()
    const ctx = { get: (name) => (name === 'credentials' ? credentials : undefined) }
    api = routes.createCredentialApi(
      /** @type {any} */ (ctx),
      { baseUrl: `http://127.0.0.1:${imaPort}`, timeoutMs: 2000, maxOutputBytes: 65536 },
    )
    // `core.js` resolves the compatibility file under the process home.
    void credsModule
  })

  after(() => {
    imaStub.close()
    rmSync(home, { recursive: true, force: true })
    delete process.env.IMA_OPENAPI_CLIENTID
    delete process.env.IMA_OPENAPI_APIKEY
  })

  it('reports nothing configured when no layer holds a value', async () => {
    const status = await api.status()
    assert.equal(status.ready, false)
    assert.deepEqual(status.effective, { clientId: null, apiKey: null })
    assert.equal(status.layers.clientId.env, null)
    assert.equal(status.layers.clientId.file, null)
  })

  it('prefers the store, then env, then the compatibility file', async () => {
    writeFileSync(join(home, '.config', 'ima', 'client_id'), 'file-client\n')
    writeFileSync(join(home, '.config', 'ima', 'api_key'), 'file-key\n')

    let status = await api.status()
    assert.equal(status.effective.clientId, `file:${join(home, '.config', 'ima', 'client_id')}`)
    assert.equal(status.ready, true)
    assert.deepEqual(status.shadowed.clientId, [])

    process.env.IMA_OPENAPI_CLIENTID = 'env-client'
    status = await api.status()
    assert.equal(status.effective.clientId, 'env:IMA_OPENAPI_CLIENTID')
    assert.deepEqual(status.shadowed.clientId, [join(home, '.config', 'ima', 'client_id')])

    await credentials.set('IMA_OPENAPI_CLIENTID', 'store-client')
    status = await api.status()
    assert.equal(status.effective.clientId, 'credential:file')
    assert.deepEqual(
      status.shadowed.clientId.sort(),
      ['环境变量 IMA_OPENAPI_CLIENTID', join(home, '.config', 'ima', 'client_id')].sort(),
    )
    delete process.env.IMA_OPENAPI_CLIENTID
  })

  it('does not present an exported variable as a stored credential', async () => {
    const envOnly = {
      async resolve(ref) {
        return ref === 'IMA_OPENAPI_CLIENTID' ? { value: 'exported-client', source: 'env' } : undefined
      },
      async describe(ref) {
        return ref === 'IMA_OPENAPI_CLIENTID'
          ? { configured: true, source: 'env', writable: true }
          : { configured: false, writable: true }
      },
      async set() {},
      async unset() {},
    }
    const routes = await import('../routes.js')
    const scoped = routes.createCredentialApi(
      /** @type {any} */ ({ get: (name) => (name === 'credentials' ? envOnly : undefined) }),
      { baseUrl: `http://127.0.0.1:${imaPort}`, timeoutMs: 2000, maxOutputBytes: 65536 },
    )
    const status = await scoped.status()
    assert.equal(status.effective.clientId, 'credential:env')
    assert.equal(status.store.refs.IMA_OPENAPI_CLIENTID.stored, false)
    assert.equal(status.layers.clientId.store, null)
    assert.equal(status.layers.clientId.env, 'IMA_OPENAPI_CLIENTID')
    // The env layer is the one in effect, so it must not be reported as shadowed.
    assert.equal(status.shadowed.clientId.some(entry => entry.startsWith('环境变量')), false)
  })

  it('saves only a non-empty value and never echoes it', async () => {
    const status = await api.save({ apiKey: '  typed-key  ' })
    assert.equal(status.ok, true)
    assert.equal(credentials.store.get('IMA_OPENAPI_APIKEY'), 'typed-key')
    assert.equal(JSON.stringify(status).includes('typed-key'), false)
    await assert.rejects(() => api.save({}), /没有要保存的内容/)
  })

  it('promotes an env or file value into the store', async () => {
    credentials.store.delete('IMA_OPENAPI_CLIENTID')
    const imported = await api.importFrom({ field: 'clientId' })
    assert.equal(imported.imported.clientId, 'saved')
    assert.equal(credentials.store.get('IMA_OPENAPI_CLIENTID'), 'file-client')
    // The value is stored now, so a second import refuses instead of hiding it.
    await assert.rejects(() => api.importFrom({ field: 'clientId' }), /已经存有 Client ID/)
    await assert.rejects(() => api.importFrom({ field: 'nope' }), /field 必须是/)
  })

  it('imports a provider .env value instead of the compatibility file', async () => {
    const dotenvProvider = {
      async resolve(ref) {
        if (ref === 'IMA_OPENAPI_APIKEY') return { value: 'from-dotenv', source: 'project-env' }
        return undefined
      },
      async describe(ref) {
        if (ref === 'IMA_OPENAPI_APIKEY') return { configured: true, source: 'project-env', writable: true }
        return { configured: false, writable: true }
      },
      async set(ref, value) {
        credentials.store.set(ref, value)
      },
      async unset(ref) {
        credentials.store.delete(ref)
      },
    }
    const routes = await import('../routes.js')
    const scoped = routes.createCredentialApi(
      /** @type {any} */ ({ get: (name) => (name === 'credentials' ? dotenvProvider : undefined) }),
      { baseUrl: `http://127.0.0.1:${imaPort}`, timeoutMs: 2000, maxOutputBytes: 65536 },
    )
    // The compatibility file holds `file-key`; the .env value must win.
    writeFileSync(join(home, '.config', 'ima', 'api_key'), 'file-key\n')
    const imported = await scoped.importFrom({ field: 'apiKey' })
    assert.equal(imported.imported.apiKey, 'saved')
    assert.equal(credentials.store.get('IMA_OPENAPI_APIKEY'), 'from-dotenv')
    credentials.store.delete('IMA_OPENAPI_APIKEY')
  })

  it('treats a value stored under the legacy alias as stored', async () => {
    // The provider only knows the alias; the card must not offer an import that
    // would hide it, and clearing has to remove it.
    credentials.store.set('IMA_CLIENT_ID', 'aliased-client')
    let status = await api.status()
    assert.equal(status.layers.clientId.stored, true)
    assert.equal(status.effective.clientId, 'credential:file')
    await assert.rejects(() => api.importFrom({ field: 'clientId' }), /已经存有 Client ID/)
    status = await api.clear({ field: 'clientId' })
    assert.equal(credentials.store.has('IMA_CLIENT_ID'), false)
    assert.equal(status.layers.clientId.stored, false)
  })

  it('rejects an unknown clear target and accepts both', async () => {
    await assert.rejects(() => api.clear({ field: 'nope' }), /field 必须是/)
    const status = await api.clear({ field: 'both' })
    assert.equal(status.store.refs.IMA_OPENAPI_CLIENTID.stored, false)
  })

  it('maps a business failure to ok:false with its diagnostics', async () => {
    imaAnswer = () => ({ status: 401, body: { code: 200002, msg: 'skill auth failed' } })
    const verdict = await api.verify()
    assert.equal(verdict.ok, false)
    assert.equal(verdict.httpStatus, 401)
    assert.equal(verdict.code, 200002)
    assert.equal(verdict.msg, 'skill auth failed')
    // The credentials actually used came from the compatibility file.
    assert.equal(lastAuthorization, 'file-client')

    imaAnswer = () => ({ code: 0, msg: 'success', data: {} })
    const healthy = await api.verify()
    assert.equal(healthy.ok, true)
    assert.equal(healthy.code, 0)
  })

  it('refuses verification when a credential is missing', async () => {
    rmSync(join(home, '.config', 'ima', 'api_key'))
    await assert.rejects(() => api.verify(), /还没有可用的凭证/)
    writeFileSync(join(home, '.config', 'ima', 'api_key'), 'file-key\n')
  })

  it('serializes the transport payload without secrets', async () => {
    const status = await api.status()
    const text = JSON.stringify(status)
    assert.equal(text.includes('file-key'), false)
    assert.equal(text.includes('file-client'), false)
    assert.equal(typeof status.statusUrl, 'string')
    void json
  })
})
