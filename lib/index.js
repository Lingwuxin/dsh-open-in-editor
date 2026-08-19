import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

/**
 * Host half of dsh-open-in-vscode: the `openInEditor` Typert Remote service.
 *
 * The service extends `TypertRemoteService`, so the API Gateway discovers the
 * `openInEditor/open` endpoint from the live Service binding plus its `Remote`
 * method marker (SRC-mode discovery) — no generated `./typert` artifact is
 * required. The single business parameter `payload` crosses the wire as one
 * JSON field; the trailing `signal` parameter opts into cancellation.
 *
 * Window modes:
 * - `new`   → `code --new-window`
 * - `reuse` → `code --reuse-window` (default)
 * - `smart` → reuse when the target lives inside a registered DSH workspace,
 *             otherwise a new window
 *
 * Any failure returns `{ ok: false, reason }` so the Client half falls back to
 * the native `host.openPath` behavior.
 */
export default class OpenInEditorGateway extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, 'openInEditor')
    for (const initializer of openInitializers) initializer.call(this)
  }

  async open(payload, signal) {
    const subprocess = this.ctx.get('subprocess')
    if (subprocess === undefined) return { ok: false, reason: 'subprocess-unavailable' }
    const raw = payload !== null && typeof payload === 'object' && typeof payload.path === 'string' ? payload.path : ''
    if (raw === '') return { ok: false, reason: 'empty-path' }
    const mode = payload !== null && typeof payload === 'object' && (payload.mode === 'new' || payload.mode === 'smart') ? payload.mode : 'reuse'
    try {
      let isDirectory = false
      let openPath = raw
      const fss = this.ctx.get('fs')
      if (fss !== undefined) {
        try {
          const target = await fss.resolve(raw)
          const info = await fss.stat(target)
          isDirectory = info !== undefined && info.type === 'directory'
          openPath = fss.processPath(target)
        } catch {
          openPath = raw
        }
      }
      let windowFlag = '--reuse-window'
      if (mode === 'new') {
        windowFlag = '--new-window'
      } else if (mode === 'smart') {
        let sameProject = false
        const registry = this.ctx.get('workspaceRegistry')
        if (registry !== undefined) {
          try {
            const list = await registry.list()
            for (const ws of list) {
              const wp = ws !== null && typeof ws === 'object' && typeof ws.path === 'string' ? ws.path : ''
              if (wp !== '' && (openPath === wp || openPath.indexOf(wp + '/') === 0)) {
                sameProject = true
                break
              }
            }
          } catch {
            sameProject = false
          }
        }
        windowFlag = sameProject ? '--reuse-window' : '--new-window'
      }
      if (signal !== undefined && signal.aborted) return { ok: false, reason: 'aborted' }
      const exe = await subprocess.resolveExecutable('code')
      const argv = isDirectory ? [exe, windowFlag, openPath] : [exe, windowFlag, '--goto', openPath]
      const handle = subprocess.spawn({
        argv,
        cwd: '/',
        stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
        graceMs: 2000,
      })
      const outcome = await handle.done
      if (outcome.exitCode === 0) return { ok: true, window: windowFlag }
      let detail = ''
      if (handle.collected.stderr !== undefined) detail = handle.collected.stderr.readFrom(0).text.slice(0, 300)
      return { ok: false, reason: 'exit-' + String(outcome.exitCode), detail }
    } catch (error) {
      return { ok: false, reason: 'spawn-failed', detail: String(error && error.message ? error.message : error).slice(0, 300) }
    }
  }
}

/**
 * Apply the `Remote('open')` method decorator by hand. This package ships no
 * build step, so instead of decorator syntax it feeds the standard decorator
 * context manually and runs the collected initializers at construction time,
 * which is exactly what the TC39 decorator runtime would do.
 */
const openInitializers = []
Remote('open')(OpenInEditorGateway.prototype.open, {
  kind: 'method',
  name: 'open',
  static: false,
  private: false,
  addInitializer: (initializer) => { openInitializers.push(initializer) },
})
