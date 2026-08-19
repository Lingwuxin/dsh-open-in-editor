import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

/**
 * Host half of dsh-open-in-vscode: the `openInEditor` Typert Remote service.
 *
 * The service extends `TypertRemoteService`, so the API Gateway discovers the
 * `openInEditor/open` and `openInEditor/describe` endpoints from the live
 * Service binding plus their `Remote` method markers (SRC-mode discovery) — no
 * generated `./typert` artifact is required. The single business parameter
 * `payload` crosses the wire as one JSON field; the trailing `signal`
 * parameter opts into cancellation.
 *
 * Open flow (first success wins, failure falls through):
 *   1. extension rules from `~/.dsh/open-in-editor.json` (override with the
 *      `DSH_OPEN_IN_EDITOR_CONFIG` env var), matched against the lowercased
 *      file extension, in declaration order — rules never apply to
 *      directories, and `payload.force === 'default'` skips them entirely;
 *   2. the built-in `code` CLI candidate, where `payload.mode` picks the
 *      window flag:
 *      - `new`   → `code --new-window`
 *      - `reuse` → `code --reuse-window` (default)
 *      - `smart` → reuse when the target lives inside a registered DSH
 *                  workspace, otherwise a new window
 *   3. any overall failure returns `{ ok: false, reason }` so the Client half
 *      falls back to the native `host.openPath` behavior.
 *
 * Config file shape:
 * ```json
 * {
 *   "rules": [
 *     { "extensions": [".md"], "command": "typora", "args": ["$path"] }
 *   ]
 * }
 * ```
 * Every `$path` placeholder in `args` is replaced by the resolved target; if
 * no argument mentions `$path`, the target is appended. The file is re-read
 * on every call, so edits take effect immediately.
 */
export default class OpenInEditorGateway extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, 'openInEditor')
    for (const initializer of remoteInitializers) initializer.call(this)
  }

  async describe(signal) {
    if (signal !== undefined && signal.aborted) return { ok: false, reason: 'aborted' }
    const config = await loadConfig()
    return {
      ok: true,
      configPath: config.path,
      exists: config.exists,
      error: config.error,
      rules: config.rules.map((rule) => ({
        extensions: rule.extensions,
        command: rule.command,
        args: rule.args,
      })),
    }
  }

  async open(payload, signal) {
    const subprocess = this.ctx.get('subprocess')
    if (subprocess === undefined) return { ok: false, reason: 'subprocess-unavailable' }
    const raw = payload !== null && typeof payload === 'object' && typeof payload.path === 'string' ? payload.path : ''
    if (raw === '') return { ok: false, reason: 'empty-path' }
    const mode = payload !== null && typeof payload === 'object' && (payload.mode === 'new' || payload.mode === 'smart') ? payload.mode : 'reuse'
    const forceDefault = payload !== null && typeof payload === 'object' && payload.force === 'default'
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
      const candidates = []
      if (!isDirectory && !forceDefault) {
        const extension = extname(openPath).toLowerCase()
        if (extension !== '') {
          const config = await loadConfig()
          for (const rule of config.rules) {
            if (rule.extensions.indexOf(extension) !== -1) candidates.push(ruleCandidate(rule, openPath))
          }
        }
      }
      candidates.push({
        command: 'code',
        args: isDirectory ? [windowFlag, openPath] : [windowFlag, '--goto', openPath],
        builtin: true,
      })
      const attempts = []
      for (const candidate of candidates) {
        const attempt = await tryOpen(subprocess, candidate)
        if (attempt.ok === true) {
          const result = { ok: true, program: candidate.command }
          if (candidate.builtin === true) result.window = windowFlag
          return result
        }
        attempts.push(candidate.command + ': ' + attempt.reason)
      }
      return { ok: false, reason: 'all-candidates-failed', attempts }
    } catch (error) {
      return { ok: false, reason: 'spawn-failed', detail: String(error && error.message ? error.message : error).slice(0, 300) }
    }
  }
}

const DEFAULT_CONFIG_PATH = join(homedir(), '.dsh', 'open-in-editor.json')

function ruleCandidate(rule, openPath) {
  let substituted = false
  const args = []
  for (const argument of rule.args) {
    if (argument.indexOf('$path') !== -1) {
      substituted = true
      args.push(argument.split('$path').join(openPath))
    } else {
      args.push(argument)
    }
  }
  if (!substituted) args.push(openPath)
  return { command: rule.command, args, builtin: false }
}

async function tryOpen(subprocess, candidate) {
  try {
    const exe = await subprocess.resolveExecutable(candidate.command)
    const handle = subprocess.spawn({
      argv: [exe].concat(candidate.args),
      cwd: '/',
      stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
      graceMs: 2000,
    })
    const outcome = await handle.done
    if (outcome.exitCode === 0) return { ok: true }
    let detail = ''
    if (handle.collected.stderr !== undefined) detail = handle.collected.stderr.readFrom(0).text.slice(0, 200)
    return { ok: false, reason: 'exit-' + String(outcome.exitCode) + (detail === '' ? '' : ' ' + detail) }
  } catch (error) {
    return { ok: false, reason: String(error && error.message ? error.message : error).slice(0, 200) }
  }
}

function normalizeExtension(value) {
  const extension = String(value).trim().toLowerCase()
  if (extension === '') return undefined
  return extension.charAt(0) === '.' ? extension : '.' + extension
}

async function loadConfig() {
  const path = process.env.DSH_OPEN_IN_EDITOR_CONFIG !== undefined && process.env.DSH_OPEN_IN_EDITOR_CONFIG !== ''
    ? process.env.DSH_OPEN_IN_EDITOR_CONFIG
    : DEFAULT_CONFIG_PATH
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return { path, exists: false, error: undefined, rules: [] }
  }
  let json
  try {
    json = JSON.parse(text)
  } catch (error) {
    return { path, exists: true, error: 'invalid JSON: ' + String(error && error.message ? error.message : error).slice(0, 200), rules: [] }
  }
  const rawRules = Array.isArray(json) ? json : (json !== null && typeof json === 'object' && Array.isArray(json.rules) ? json.rules : [])
  const rules = []
  for (const raw of rawRules) {
    if (raw === null || typeof raw !== 'object') continue
    const command = typeof raw.command === 'string' ? raw.command.trim() : ''
    if (command === '') continue
    const extensions = (Array.isArray(raw.extensions) ? raw.extensions : []).map(normalizeExtension).filter((ext) => ext !== undefined)
    if (extensions.length === 0) continue
    const args = Array.isArray(raw.args) ? raw.args.filter((argument) => typeof argument === 'string') : []
    rules.push({ extensions, command, args })
  }
  return { path, exists: true, error: undefined, rules }
}

/**
 * Apply the `Remote` method decorators by hand. This package ships no build
 * step, so instead of decorator syntax it feeds the standard decorator
 * context manually and runs the collected initializers at construction time,
 * which is exactly what the TC39 decorator runtime would do.
 */
const remoteInitializers = []
Remote('open')(OpenInEditorGateway.prototype.open, {
  kind: 'method',
  name: 'open',
  static: false,
  private: false,
  addInitializer: (initializer) => { remoteInitializers.push(initializer) },
})
Remote('describe')(OpenInEditorGateway.prototype.describe, {
  kind: 'method',
  name: 'describe',
  static: false,
  private: false,
  addInitializer: (initializer) => { remoteInitializers.push(initializer) },
})
