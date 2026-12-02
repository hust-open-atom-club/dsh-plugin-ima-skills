/**
 * IMA plugin - client half.
 *
 * One card, registered on both plugin-manager seats: the bundle page
 * (`plugins.bundle.config`, keyed by the package name) and the row page
 * (`plugins.row.config`, keyed by `<package>#<row id>`). The bundle seat is the
 * one a user reaches by opening the plugin's card in the Plugins page. It shows which credential layer is in effect, warns
 * about layers that are shadowed by a stored value, lets the user save a Client
 * ID / API Key into the DSH credential store, promote an existing env/file value
 * into that store, and run one read-only IMA request to prove the pair works.
 *
 * The card never receives a stored value: the host reports only which layers
 * hold a value, the provider-masked preview, and the source label in effect.
 */
window.__ModuleLoader__.load({
  id: '@hust-open-atom-club/dsh-plugin-ima-skills',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    /** Package name; also the key of this bundle's configuration seat. */
    const PACKAGE = '@hust-open-atom-club/dsh-plugin-ima-skills'
    const ROUTE = '/dsh-plugin-ima-skills'
    const STATUS_URL = 'https://ima.qq.com/agent-interface'
    const FIELDS = [
      { key: 'clientId', label: 'Client ID', placeholder: '粘贴 Client ID', secret: false },
      { key: 'apiKey', label: 'API Key', placeholder: '粘贴 API Key', secret: true },
    ]

    /**
     * Turn one effective-source label into words a user can act on.
     *
     * @param {string | null | undefined} source - host source label.
     * @returns {string} display label.
     */
    function sourceLabel(source) {
      if (typeof source !== 'string' || source === '') return '未配置'
      // The provider's own layer ids: only `file` is the store it manages.
      if (source === 'credential:file') return 'DSH 凭据库'
      if (source === 'credential:env') return '环境变量'
      if (source === 'credential:project-env') return '.env（项目）'
      if (source === 'credential:user-env') return '.env（用户）'
      if (source.startsWith('credential:')) return 'DSH 凭据库'
      if (source.startsWith('env:')) return `环境变量 ${source.slice('env:'.length)}`
      if (source.startsWith('file:')) return '~/.config/ima 文件'
      return source
    }

    /**
     * Short label for one non-effective layer.
     *
     * @param {string} layer - shadowed layer label from the host.
     * @returns {string} display label.
     */
    function shadowLabel(layer) {
      if (layer === 'DSH 凭据库') return 'DSH 凭据库'
      if (layer.startsWith('环境变量 ') || layer.startsWith('.env')) return layer
      return '~/.config/ima 文件'
    }

    /**
     * Name the layer an import would come from.
     *
     * @param {{ env?: string | null, dotenv?: string | null, file?: string | null } | undefined} layer - layer labels.
     * @returns {string | null} button text, or null when there is nothing to import.
     */
    function importLabel(layer) {
      if (layer === undefined) return null
      if (layer.env != null) return '从环境变量导入'
      if (layer.dotenv != null) return '从 .env 导入'
      if (layer.file != null) return '从文件导入'
      return null
    }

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
      banner: {
        padding: '8px 10px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
      },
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
      warn: { color: 'var(--dsw-alias-state-warn-primary)' },
      mono: { fontFamily: 'var(--dsw-font-family-mono, monospace)', fontSize: '12px' },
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
      const [drafts, setDrafts] = React.useState({ clientId: '', apiKey: '' })
      const [busy, setBusy] = React.useState(null)
      const [verdict, setVerdict] = React.useState(null)
      const [pending, setPending] = React.useState(null)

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

      const setDraft = (key, value) => setDrafts(current => ({ ...current, [key]: value }))

      if (view === 'summary') {
        const ready = status !== null && status.ready === true
        return h('span', { style: ready ? styles.good : undefined }, ready ? 'IMA 凭据已配置' : 'IMA 凭据未配置')
      }

      if (status === null) {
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

      const store = status.store
      const writable = store !== null && store.writable === true
      const effective = status.effective ?? {}
      const layers = status.layers ?? {}
      const shadowed = status.shadowed ?? {}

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
        setPending(null)
        try {
          await work()
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
          setBusy(null)
        }
      }

      const saveField = (field, value) => run(`save:${field.key}`, async () => {
        const next = await call('/save', { [field.key]: value.trim() })
        setStatus(next)
        setDraft(field.key, '')
        setVerdict({ ok: true, text: `${field.label} 已保存到 DSH 凭据库，下一次调用立即生效。` })
      })

      const importField = (field) => run(`import:${field.key}`, async () => {
        const next = await call('/import', { field: field.key })
        setStatus(next)
        setVerdict({ ok: true, text: `${field.label} 已从现有来源导入到 DSH 凭据库。` })
      })

      const clearField = (field) => run(`clear:${field.key}`, async () => {
        setStatus(await call('/clear', { field: field.key }))
        setVerdict({ ok: true, text: `已清除 DSH 凭据库中的 ${field.label}。` })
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

      const renderField = (field) => {
        const layer = layers[field.key]
        // `stored` is the provider-managed layer only, under either reference
        // name, so an exported variable or a `.env` entry leaves it false.
        const stored = layer !== undefined && layer.stored === true
        const storeMasked = stored && typeof layer.store === 'string' && layer.store !== '已保存' ? layer.store : null
        const importText = importLabel(layer)
        const draft = drafts[field.key]
        const shadow = Array.isArray(shadowed[field.key]) ? shadowed[field.key] : []
        const confirmable = pending === field.key

        return h('div', { style: styles.field, key: field.key },
          h('div', { style: styles.row },
            h('span', { style: styles.label }, field.label),
            h('span', { style: stored ? styles.good : styles.hint },
              stored
                ? `凭据库已存${storeMasked === null ? '' : `（${storeMasked}）`}`
                : `生效来源：${sourceLabel(effective[field.key])}`),
            shadow.length === 0
              ? null
              : h('span', { style: styles.warn }, `已被覆盖：${shadow.map(shadowLabel).join('、')}`)),
          h('div', { style: styles.row },
            h('input', {
              style: styles.input,
              type: field.secret ? 'password' : 'text',
              autoComplete: 'off',
              spellCheck: false,
              placeholder: writable ? field.placeholder : '当前 profile 不支持写入凭据',
              disabled: !writable,
              value: draft,
              onChange: (event) => { setPending(null); setDraft(field.key, event.target.value) },
            }),
            confirmable
              ? h('span', { style: styles.row },
                  h('span', { style: styles.warn }, '这会覆盖已保存的值'),
                  h('button', {
                    style: styles.primary,
                    type: 'button',
                    disabled: busy !== null,
                    onClick: () => saveField(field, draft),
                  }, '确认覆盖'),
                  h('button', {
                    style: styles.button,
                    type: 'button',
                    disabled: busy !== null,
                    onClick: () => setPending(null),
                  }, '取消'))
              : h('button', {
                  style: styles.button,
                  type: 'button',
                  disabled: !writable || busy !== null || draft.trim() === '',
                  onClick: () => {
                    if (stored) setPending(field.key)
                    else void saveField(field, draft)
                  },
                }, '保存'),
            !stored && importText !== null
              ? h('button', {
                  style: styles.button,
                  type: 'button',
                  disabled: !writable || busy !== null,
                  onClick: () => importField(field),
                }, importText)
              : null,
            stored
              ? h('button', {
                  style: styles.button,
                  type: 'button',
                  disabled: !writable || busy !== null,
                  onClick: () => clearField(field),
                }, '清除已存储')
              : null))
      }

      return h('div', { style: styles.card },
        h('p', { style: styles.title }, 'IMA 凭据'),
        h('p', { style: styles.hint },
          '在 ', h('a', { href: STATUS_URL, target: '_blank', rel: 'noreferrer', style: { color: 'var(--dsw-alias-brand-primary)' } }, 'ima.qq.com/agent-interface'),
          ' 点「获取API Key」拿到 Client ID 与 API Key。密钥只写不读，保存后不会再显示明文。'),
        !store.available && h('p', { style: styles.bad }, '这个 profile 没有启用凭据存储：请改用 ~/.config/ima 文件或环境变量。'),
        h('div', { style: styles.banner },
          h('p', { style: { ...styles.hint, margin: 0 } },
            '当前生效：',
            h('strong', { style: styles.good }, `${sourceLabel(effective.clientId)} + ${sourceLabel(effective.apiKey)}`)),
          h('p', { style: { ...styles.hint, margin: 0 } },
            '优先级：DSH 凭据库 → 环境变量 → ~/.config/ima 文件。保存过的值会盖住后两层，卡片会指出被覆盖的那一份。')),
        FIELDS.map(renderField),
        h('div', { style: styles.row },
          h('button', {
            style: styles.primary,
            type: 'button',
            disabled: busy !== null || status.ready !== true,
            onClick: verify,
          }, busy === 'verify' ? '验证中…' : '验证连接')),
        verdict !== null && h('p', { style: verdict.ok ? styles.good : styles.bad }, verdict.text),
        error !== null && h('p', { style: styles.bad }, error),
        h('p', { style: { ...styles.hint, ...styles.mono } },
          '验证会调用 openapi/note/v1/list_notebook（limit=1，只读）。'))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // The bundle page renders this seat between the description and the
        // row list, which is where a user lands after clicking the plugin card.
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE,
        }, CredentialCard))
        // The row's own page keeps the same card.
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: `${PACKAGE}#ima-skills`,
        }, CredentialCard))
      },
    }
  },
})
