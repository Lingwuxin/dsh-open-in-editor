/*
 * Browser half of dsh-open-in-vscode, served by dsh-client-modules at
 * /plugins/open-in-vscode/client.js and loaded as a classic script. The
 * factory contract matches the platform's built client bundles: only platform
 * seed words (here: "react") may be required; the module's public face is
 * `exports.apply` plus the Cordis service names in `exports.inject`.
 *
 * The hand-written TYPERT_REMOTE contribution is the supported manual form of
 * a generated `/remote` artifact: descriptors carry strict codecs whose
 * schemas only need the zod-compatible `parse` method, so a build step (and a
 * bundled zod copy) stays unnecessary. On the wire the call lands on the Host
 * Gateway's SRC-mode dispatch against the live `openInEditor` Service.
 */
window.__ModuleLoader__.load({
  id: 'dsh-open-in-vscode',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')

    function invalid(message) {
      throw new Error('dsh-open-in-vscode: invalid openInEditor/open wire value: ' + message)
    }

    const payloadSchema = {
      parse(value) {
        if (value === null || typeof value !== 'object') invalid('payload must be an object')
        if (typeof value.path !== 'string' || value.path === '') invalid('payload.path must be a non-empty string')
        const mode = value.mode
        if (mode !== undefined && mode !== 'new' && mode !== 'reuse' && mode !== 'smart') {
          invalid('payload.mode must be one of "new", "reuse", "smart"')
        }
        if (value.force !== undefined && value.force !== 'default') invalid('payload.force must be "default"')
        const payload = { path: value.path }
        if (mode !== undefined) payload.mode = mode
        if (value.force !== undefined) payload.force = value.force
        return payload
      },
    }

    const resultSchema = {
      parse(value) {
        if (value === null || typeof value !== 'object' || typeof value.ok !== 'boolean') {
          invalid('result must be an object with a boolean ok field')
        }
        return value
      },
    }

    const TYPERT_REMOTE = {
      package: 'dsh-open-in-vscode',
      descriptors: [
        {
          id: 'dsh-open-in-vscode#openInEditor/open',
          service: 'openInEditor',
          namespace: 'openInEditor',
          method: 'open',
          invocation: { kind: 'direct' },
          parameters: [
            {
              name: 'payload',
              wire: 'payload',
              source: 'json',
              codec: {
                mode: 'strict',
                typeSymbol: 'dsh-open-in-vscode#openInEditor/open:payload',
                schema: payloadSchema,
              },
            },
          ],
          cancellation: { parameter: 'signal' },
          result: {
            mode: 'strict',
            typeSymbol: 'dsh-open-in-vscode#openInEditor/open:result',
            schema: resultSchema,
          },
        },
        {
          id: 'dsh-open-in-vscode#openInEditor/describe',
          service: 'openInEditor',
          namespace: 'openInEditor',
          method: 'describe',
          invocation: { kind: 'direct' },
          parameters: [],
          cancellation: { parameter: 'signal' },
          result: {
            mode: 'strict',
            typeSymbol: 'dsh-open-in-vscode#openInEditor/describe:result',
            schema: resultSchema,
          },
        },
      ],
    }

    const inject = ['remote', 'typert', 'workspaces', 'slots']

    let mode = 'reuse'
    const OPTIONS = [
      { value: 'new', title: '总是新窗口', hint: '每次都在新开的 VS Code 窗口中打开' },
      { value: 'reuse', title: '复用当前窗口', hint: '总是在最近使用的 VS Code 窗口中打开' },
      { value: 'smart', title: '同项目复用，否则新窗口', hint: '文件位于任一 DSH 工作区内则复用窗口，否则新开窗口' },
    ]

    async function apply(ctx) {
      await ctx.remote.$mount(TYPERT_REMOTE)

      ctx.effect(() => {
        const workspaces = ctx.workspaces
        const hadOwn = Object.prototype.hasOwnProperty.call(workspaces, 'openPath')
        const original = workspaces.openPath
        workspaces.openPath = async (path) => {
          try {
            const result = await ctx.remote.openInEditor.open({ path: String(path), mode })
            if (result.ok === true) {
              const value = result.value
              if (value !== null && typeof value === 'object' && value.ok === true) return
              console.log('open-in-vscode: host declined, falling back to native open', value)
            } else {
              console.log('open-in-vscode: remote call failed, falling back to native open', result.error)
            }
          } catch (error) {
            console.log('open-in-vscode: rpc failed, falling back to native open', error)
          }
          return original.call(workspaces, path)
        }
        return () => {
          if (hadOwn) workspaces.openPath = original
          else delete workspaces.openPath
        }
      }, 'open-in-vscode: patch-workspaces-openPath')

      function RulesSection() {
        const pair = React.useState(null)
        const info = pair[0]
        const setInfo = pair[1]
        React.useEffect(() => {
          let live = true
          ;(async () => {
            try {
              const result = await ctx.remote.openInEditor.describe()
              if (!live) return
              if (result.ok === true) setInfo(result.value)
              else setInfo({ failed: true })
            } catch (error) {
              if (live) setInfo({ failed: true })
            }
          })()
          return () => { live = false }
        }, [])
        const rows = []
        rows.push(React.createElement('div', { key: 'title', style: { fontSize: 13, fontWeight: 600, marginTop: 10 } }, '按文件后缀使用其他程序打开'))
        if (info === null) {
          rows.push(React.createElement('div', { key: 'loading', style: { fontSize: 12, opacity: 0.55 } }, '正在读取规则配置…'))
        } else if (info.failed === true) {
          rows.push(React.createElement('div', { key: 'failed', style: { fontSize: 12, opacity: 0.55 } }, '规则配置读取失败。'))
        } else {
          if (typeof info.error === 'string') {
            rows.push(React.createElement('div', { key: 'error', style: { fontSize: 12, color: '#d4380d' } }, '配置文件解析失败：' + info.error))
          }
          if (Array.isArray(info.rules) && info.rules.length > 0) {
            for (const rule of info.rules) {
              const line = rule.extensions.join(' ') + '  →  ' + rule.command + (rule.args.length > 0 ? ' ' + rule.args.join(' ') : '')
              rows.push(React.createElement('div', { key: line, style: { fontSize: 12, fontFamily: 'monospace', opacity: 0.8 } }, line))
            }
          } else if (info.error === undefined) {
            const hint = info.exists === true ? '配置文件中还没有规则，所有文件都用 VS Code 打开。' : '配置文件不存在，所有文件都用 VS Code 打开。'
            rows.push(React.createElement('div', { key: 'empty', style: { fontSize: 12, opacity: 0.55 } }, hint))
          }
          if (typeof info.configPath === 'string') {
            rows.push(React.createElement('div', { key: 'path', style: { fontSize: 11, fontFamily: 'monospace', opacity: 0.45 } }, info.configPath))
            rows.push(React.createElement('button', {
              key: 'edit',
              type: 'button',
              style: { alignSelf: 'flex-start', fontSize: 12, cursor: 'pointer' },
              onClick: () => { ctx.remote.openInEditor.open({ path: info.configPath, force: 'default' }).catch(() => {}) },
            }, '在 VS Code 中编辑规则配置'))
          }
        }
        return React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, rows)
      }

      function OpenInEditorRow() {
        const pair = React.useState(mode)
        const current = pair[0]
        const setCurrent = pair[1]
        return React.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 0' } },
          React.createElement('div', { style: { fontSize: 13, fontWeight: 600 } }, '点击文件链接时在 VS Code 中打开'),
          OPTIONS.map((opt) => React.createElement(
            'label',
            { key: opt.value, style: { display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 13, cursor: 'pointer' } },
            React.createElement('input', {
              type: 'radio',
              name: 'openin-mode',
              checked: current === opt.value,
              onChange: () => { mode = opt.value; setCurrent(opt.value) },
            }),
            React.createElement('span', null, opt.title),
            React.createElement('span', { style: { opacity: 0.55, fontSize: 12 } }, opt.hint),
          )),
          React.createElement(RulesSection),
        )
      }

      ctx.slots.inject('settings.general.item', () => ctx.slots.register(
        { name: 'settings.general.item', id: 'openin-vscode-mode', order: 30, label: 'Open in VS Code' },
        () => React.createElement(OpenInEditorRow),
      ))
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
