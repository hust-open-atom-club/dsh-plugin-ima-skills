/**
 * IMA plugin - client half.
 *
 * One card on the plugin's own configuration page (`plugins.row.config`, keyed
 * by `<package>#<row id>`). It shows which credential source the `ima` tool
 * currently resolves, lets the user save a Client ID / API Key into the DSH
 * credential store, and runs one read-only IMA request to prove the pair works.
 *
 * The card never receives a stored value: the host reports only a configured
 * flag, the source label, and a provider-masked preview.
 */
window.__ModuleLoader__.load({
  id: '@hust-open-atom-club/dsh-plugin-ima-skills',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    const ROUTE = '/dsh-plugin-ima-skills'
    const STATUS_URL = 'https://ima.qq.com/agent-interface'

    /**
     * Call one of the plugin's loopback endpoints.
     *
     * @param {string} path - route after the prefix.
     * @param {object} [body] - JSON body; omitted for GET.
     * @returns {Promise<Record<string, unknown>>} parsed answer.
     */
    async function request(path, body) {
      const response = await fetch(`${ROUTE}${path}`, body === undefined
        ? { method: 'GET' }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
      const text = await response.text()
      let parsed
      try {
        parsed = text === '' ? {} : JSON.parse(text)
      } catch {
        parsed = { ok: false, error: text.slice(0, 300) }
      }
      return { response, parsed }
    }

    /**
     * Call an endpoint that reports failure as a thrown error.
     *
     * @param {string} path - route after the prefix.
     * @param {object} [body] - JSON body; omitted for GET.
     * @returns {Promise<Record<string, unknown>>} parsed answer.
     */
    async function call(path, body) {
      const { response, parsed } = await request(path, body)
      if (!response.ok || parsed.ok !== true) {
        throw new Error(typeof parsed.error === 'string' ? parsed.error : `HTTP ${response.status}`)
      }
      return parsed
    }

    const styles = {
      card: {
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '16px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '12px',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '13px',
        lineHeight: '1.55',
      },
      title: { margin: 0, fontSize: '14px', fontWeight: 600 },
      hint: { margin: 0, color: 'var(--dsw-alias-label-secondary)' },
      field: { display: 'flex', flexDirection: 'column', gap: '4px' },
      label: { fontWeight: 600 },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '7px 9px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
      button: {
        padding: '6px 12px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        cursor: 'pointer',
      },
      primary: {
        padding: '6px 12px',
        borderRadius: '8px',
        border: '1px solid transparent',
        background: 'var(--dsw-alias-brand-primary)',
        color: '#ffffff',
        font: 'inherit',
        cursor: 'pointer',
      },
      good: { color: 'var(--dsw-alias-state-success-primary)' },
      bad: { color: 'var(--dsw-alias-state-error-primary)' },
      mono: { fontFamily: 'var(--dsw-font-family-mono, monospace)', fontSize: '12px' },
    }

    /**
     * Human-readable description of one credential slot.
     *
     * @param {Record<string, unknown> | undefined} info - `describe()` result for the reference.
     * @param {string | null | undefined} effective - source label actually in effect.
     * @returns {{ text: string, configured: boolean }} summary.
     */
    function describeSlot(info, effective) {
      const configured = info !== undefined && info.configured === true
      if (effective === undefined || effective === null) {
        return { text: configured ? '已保存，但当前未生效' : '未配置', configured }
      }
      const where = effective.startsWith('credential:')
        ? 'DSH 凭据库'
        : effective.startsWith('env:')
          ? '环境变量'
          : effective.startsWith('file:')
            ? '~/.config/ima 文件'
            : effective
      const masked = info !== undefined && typeof info.masked === 'string' ? `（${info.masked}）` : ''
      return { text: `生效来源：${where}${masked}`, configured: true }
    }

    /**
     * The credential card itself.
     *
     * @param {{ view?: 'summary' | 'page' }} props - the slot's owner props.
     * @returns {import('react').ReactElement} the card.
     */
    function CredentialCard(props) {
      const view = props !== null && typeof props === 'object' && props.view === 'summary' ? 'summary' : 'page'
      const [status, setStatus] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [clientId, setClientId] = React.useState('')
      const [apiKey, setApiKey] = React.useState('')
      const [busy, setBusy] = React.useState(null)
      const [verdict, setVerdict] = React.useState(null)

      const refresh = React.useCallback(async () => {
        try {
          setStatus(await call('/status'))
          setError(null)
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      }, [])

      React.useEffect(() => {
        let live = true
        void (async () => {
          try {
            const next = await call('/status')
            if (live) setStatus(next)
          } catch (failure) {
            if (live) setError(failure instanceof Error ? failure.message : String(failure))
          }
        })()
        return () => { live = false }
      }, [])

      const ready = status !== null && status.ready === true
      const store = status === null ? null : status.store
      const writable = store !== null && store.writable === true

      if (view === 'summary') {
        const tone = ready ? styles.good : undefined
        return h('span', { style: tone }, ready ? 'IMA 凭据已配置' : 'IMA 凭据未配置')
      }

      const effective = status === null ? {} : (status.effective ?? {})
      const refs = store === null || store.refs === undefined ? {} : store.refs
      const clientSlot = describeSlot(refs.IMA_OPENAPI_CLIENTID, effective.clientId)
      const keySlot = describeSlot(refs.IMA_OPENAPI_APIKEY, effective.apiKey)

      /**
       * Run one action and keep the card's notices in step.
       *
       * @param {string} name - action label for the busy state.
       * @param {() => Promise<void>} work - the action.
       */
      const run = async (name, work) => {
        setBusy(name)
        setError(null)
        setVerdict(null)
        try {
          await work()
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
          setBusy(null)
        }
      }

      const clear = (field, label) => run(`clear:${field}`, async () => {
        setStatus(await call('/clear', { field }))
        setVerdict({ ok: true, text: `已清除 ${label}。` })
      })

      const verify = () => run('verify', async () => {
        // A rejected credential pair is an ordinary 200 answer with `ok: false`
        // and its diagnostics, so this path must not go through `call`.
        const { response, parsed } = await request('/verify', {})
        if (!response.ok) {
          throw new Error(typeof parsed.error === 'string' ? parsed.error : `HTTP ${response.status}`)
        }
        setVerdict({
          ok: parsed.ok === true,
          text: parsed.ok === true
            ? `连通：HTTP ${parsed.httpStatus}，code ${parsed.code}，耗时 ${parsed.durationMs}ms。`
            : `未通过：HTTP ${parsed.httpStatus}，code ${parsed.code ?? '—'}，${String(parsed.msg ?? '')}`,
        })
        await refresh()
      })

      const field = (label, slot, value, setValue, placeholder, clearField, clearLabel) => h('div', { style: styles.field },
        h('div', { style: styles.row },
          h('span', { style: styles.label }, label),
          h('span', { style: slot.configured ? styles.good : styles.hint }, slot.text)),
        h('div', { style: styles.row },
          h('input', {
            style: styles.input,
            type: label === 'API Key' ? 'password' : 'text',
            autoComplete: 'off',
            spellCheck: false,
            placeholder: writable ? placeholder : '当前 profile 不支持写入凭据',
            disabled: !writable,
            value,
            onChange: (event) => setValue(event.target.value),
          }),
          h('button', {
            style: styles.button,
            disabled: !writable || busy !== null || value.trim() === '',
            onClick: () => run('save', async () => {
              const next = await call('/save', label === 'API Key' ? { apiKey: value.trim() } : { clientId: value.trim() })
              setStatus(next)
              setValue('')
            }),
            type: 'button',
          }, '保存'),
          h('button', {
            style: styles.button,
            disabled: !writable || busy !== null,
            onClick: () => clear(clearField, clearLabel),
            type: 'button',
          }, '清除已存储')))

      if (store === null) {
        // The first `/status` either lands or fails; a failed read must not look
        // like a read still in flight.
        return h('div', { style: styles.card },
          h('p', { style: styles.title }, 'IMA 凭据'),
          error === null
            ? h('p', { style: styles.hint }, '正在读取凭据状态…')
            : h('p', { style: styles.bad }, `读取凭据状态失败：${error}`),
          error === null ? null : h('button', {
            style: styles.button,
            type: 'button',
            onClick: () => { setError(null); void refresh() },
          }, '重试'))
      }

      return h('div', { style: styles.card },
        h('p', { style: styles.title }, 'IMA 凭据'),
        h('p', { style: styles.hint },
          '在 ', h('a', { href: STATUS_URL, target: '_blank', rel: 'noreferrer', style: { color: 'var(--dsw-alias-brand-primary)' } }, 'ima.qq.com/agent-interface'),
          ' 点「获取API Key」拿到 Client ID 与 API Key。密钥只写不读，保存后不会再显示明文。'),
        !store.available && h('p', { style: styles.bad }, '这个 profile 没有启用凭据存储：请改用 ~/.config/ima 文件或环境变量。'),
        field('Client ID', clientSlot, clientId, setClientId, '粘贴 Client ID', 'clientId', 'Client ID'),
        field('API Key', keySlot, apiKey, setApiKey, '粘贴 API Key', 'apiKey', 'API Key'),
        h('div', { style: styles.row },
          h('button', { style: styles.primary, disabled: busy !== null || status.ready !== true, onClick: verify, type: 'button' },
            busy === 'verify' ? '验证中…' : '验证连接')),
        verdict !== null && h('p', { style: verdict.ok ? styles.good : styles.bad }, verdict.text),
        error !== null && h('p', { style: styles.bad }, error),
        h('p', { style: { ...styles.hint, ...styles.mono } },
          '验证会调用 openapi/note/v1/list_notebook（limit=1，只读）。'))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: '@hust-open-atom-club/dsh-plugin-ima-skills#ima-skills',
        }, CredentialCard))
      },
    }
  },
})
