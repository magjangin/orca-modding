'use strict'
// 에이전트 목록: Antigravity(agy) CLI 찾기, 버전·모델 목록 확인, 사용량·MCP·플러그인 조회.
// Ultra / Pro 두 슬롯은 같은 agy CLI를 공유하지만 독립 세션·독립 모델로 협업한다.
const fs = require('node:fs')
const os = require('node:os')
const { execFile } = require('node:child_process')
const store = require('../store')
const { resolveBinary } = require('./binary')
const { createAntigravityAdapter } = require('./antigravity')

const ADAPTERS = {
  ultra: createAntigravityAdapter('ultra'),
  pro: createAntigravityAdapter('pro')
}
const STATUS_TTL_MS = 60 * 1000

/** CLI를 한 번 실행한다. → { ok, stdout, error } */
function runOnce(info, args, { stdin = null, cwd = store.DATA_DIR, timeout }) {
  return new Promise((resolve) => {
    const child = execFile(
      info.binary.path,
      [...(info.binary.args || []), ...args],
      { cwd, env: info.adapter.buildEnv(process.env), timeout, windowsHide: true, shell: info.binary.shell, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const detail = String(stderr || '').trim() || (err && err.killed ? '시간 초과' : err ? err.message : '')
        resolve({ ok: !err, stdout: String(stdout || ''), error: err ? detail.slice(-400) : null })
      }
    )
    child.stdin.on('error', () => {})
    child.stdin.end(stdin || undefined)
  })
}

function versionAtLeast(version, min) {
  const m = String(version || '').match(/(\d+)\.(\d+)\.(\d+)/)
  if (!m) return false
  const a = m.slice(1).map(Number)
  const b = min.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}

function isDir(p) {
  try {
    return Boolean(p) && fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

function createAgentRegistry({ getSettings, onChange }) {
  const modelCache = store.loadModelCache()
  const cachedModels = modelCache.ultra || modelCache.pro || modelCache.antigravity || null
  const agents = {}
  for (const [id, adapter] of Object.entries(ADAPTERS)) {
    agents[id] = { adapter, binary: null, version: null, versionCheck: null, models: cachedModels || adapter.models }
  }
  const statusCache = new Map() // `${kind}:${cwd}` → { at, promise }

  async function checkSharedVersion(primary) {
    const r = await runOnce(primary, ['--version'], { timeout: 15000 })
    const ver = r.ok ? r.stdout.trim().split(/\r?\n/)[0].slice(0, 60) : null
    for (const info of Object.values(agents)) info.version = ver
    onChange()
  }

  async function refreshSharedModels(primary) {
    const probe = primary.adapter.modelProbe
    const r = await runOnce(primary, probe.args, { stdin: probe.stdin, timeout: 45000 })
    const models = r.ok ? probe.parse(r.stdout) : []
    if (!models.length) return
    for (const [id, info] of Object.entries(agents)) {
      info.models = models
      modelCache[id] = models
    }
    store.saveModelCache(modelCache)
    onChange()
  }

  /** 설정의 CLI 경로로 agy 실행 파일을 찾고, 버전·모델 목록을 백그라운드로 확인한다. */
  function detect() {
    const settings = getSettings()
    statusCache.clear()
    const binary = resolveBinary('agy', settings.antigravityPath || '')
    for (const info of Object.values(agents)) {
      info.binary = binary
      info.version = null
      info.versionCheck = null
    }
    if (!binary) {
      onChange()
      return
    }
    const primary = agents.ultra
    const verPromise = checkSharedVersion(primary)
    for (const info of Object.values(agents)) info.versionCheck = verPromise
    refreshSharedModels(primary)
  }

  function cached(key, force, load) {
    const hit = statusCache.get(key)
    if (hit && !force && Date.now() - hit.at < STATUS_TTL_MS) return hit.promise
    const promise = load().then((result) => {
      if (result.error) statusCache.delete(key)
      return { ...result, checkedAt: Date.now() }
    })
    statusCache.set(key, { at: Date.now(), promise })
    return promise
  }

  /** 남은 사용량(쿼터). 두 슬롯이 같은 agy를 쓰므로 조회를 공유해 중복 호출을 피한다. */
  function fetchUsage(id, { force = false } = {}) {
    const info = agents[id]
    return cached('usage:agy', force, async () => {
      if (!info.binary) return { error: 'Antigravity CLI(agy)를 찾을 수 없습니다' }
      const probe = info.adapter.usageProbe
      if (probe.minVersion) {
        await info.versionCheck
        if (!versionAtLeast(info.version, probe.minVersion)) {
          return { error: `${info.adapter.binaryName} ${probe.minVersion} 이상에서만 확인할 수 있습니다 (현재 ${info.version || '알 수 없음'})` }
        }
      }
      const r = await runOnce(info, probe.args, { stdin: probe.stdin, timeout: 30000 })
      const usage = r.ok ? probe.parse(r.stdout) : null
      return usage || { error: r.error || '사용량 응답을 읽지 못했습니다' }
    })
  }

  /** 쓸 수 있는 MCP 서버. */
  function fetchMcp(id, { cwd, force = false } = {}) {
    const info = agents[id]
    const dir = isDir(cwd) ? cwd : os.homedir()
    return cached(`mcp:agy:${dir}`, force, async () => {
      if (!info.binary) return { error: 'Antigravity CLI(agy)를 찾을 수 없습니다' }
      const probe = info.adapter.mcpProbe
      const r = await runOnce(info, probe.args, { cwd: dir, timeout: 60000 })
      const servers = probe.parse(r.stdout)
      return r.ok || servers.length ? { servers, cwd: dir } : { error: r.error || 'MCP 목록을 읽지 못했습니다' }
    })
  }

  /** 설치된 플러그인·스킬. */
  function fetchPlugins(id, { force = false } = {}) {
    const info = agents[id]
    return cached('plugins:agy', force, async () => {
      if (!info.binary) return { error: 'Antigravity CLI(agy)를 찾을 수 없습니다' }
      const probe = info.adapter.pluginProbe
      if (!probe) return { plugins: [] }
      const r = await runOnce(info, probe.args, { timeout: 30000 })
      const plugins = probe.parse(r.stdout)
      return r.ok || plugins.length ? { plugins } : { error: r.error || '플러그인 목록을 읽지 못했습니다' }
    })
  }

  function publicInfo() {
    const out = {}
    for (const [id, info] of Object.entries(agents)) {
      out[id] = {
        id,
        label: info.adapter.label,
        available: Boolean(info.binary),
        path: info.binary ? info.binary.path : null,
        version: info.version,
        models: info.models
      }
    }
    return out
  }

  return { agents, detect, publicInfo, fetchUsage, fetchMcp, fetchPlugins }
}

module.exports = { createAgentRegistry, versionAtLeast }
