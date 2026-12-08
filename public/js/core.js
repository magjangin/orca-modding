// 화면 모듈들이 함께 쓰는 상수·상태·저장·API·작은 도우미.
import { escapeHtml } from './markdown.js'

export const esc = escapeHtml
export const $ = (sel) => document.querySelector(sel)

const TOKEN = document.querySelector('meta[name="duo-token"]').content
export const AGENTS = ['ultra', 'pro']
export const LABEL = { ultra: 'Gemini 4 Neon', pro: 'Gemini 4 Hydrogen' }
export const OTHER = { ultra: 'pro', pro: 'ultra' }
export const ICON = {
  ultra:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3c.6 4.4 2.6 6.4 7 7-4.4.6-6.4 2.6-7 7-.6-4.4-2.6-6.4-7-7 4.4-.6 6.4-2.6 7-7Z" fill="currentColor"/><path d="M18.5 14c.3 1.7 1.1 2.5 2.8 2.8-1.7.3-2.5 1.1-2.8 2.8-.3-1.7-1.1-2.5-2.8-2.8 1.7-.3 2.5-1.1 2.8-2.8Z" fill="currentColor"/></svg>',
  pro:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c.7 5.2 3.1 7.6 8.3 8.3-5.2.7-7.6 3.1-8.3 8.3-.7-5.2-3.1-7.6-8.3-8.3 5.2-.7 7.6-3.1 8.3-8.3Z" fill="currentColor"/></svg>'
}
// 노력(effort) 단계 — 서버 agents/shared.js의 EFFORT_LEVELS와 같은 순서.
export const EFFORT_LABEL = { low: '낮음', medium: '중간', high: '높음', xhigh: '엑스트라', max: '최대' }

// ── 상태 ──────────────────────────────────────────────
export const state = {
  agents: {},
  conversations: [],
  settings: {},
  running: {},
  current: null,
  draftCwd: '',
  dataDir: '',
  target: 'ultra',
  prefs: {
    ultra: { model: 'gemini-4-neon', effort: 'medium', permission: 'edit' },
    pro: { model: 'gemini-4-hydrogen', effort: 'medium', permission: 'edit' }
  },
  autoAlternate: true,
  relayRounds: 0
}

export function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem('duo.prefs') || 'null')
    if (saved) {
      if (AGENTS.includes(saved.target)) state.target = saved.target
      for (const a of AGENTS) if (saved.prefs && saved.prefs[a]) Object.assign(state.prefs[a], saved.prefs[a])
      if (typeof saved.autoAlternate === 'boolean') state.autoAlternate = saved.autoAlternate
      // 권한 동기화: 한 에이전트에서 선택한 권한(전체 자동 등)을 양쪽 모두에 일관되게 유지
      const perm =
        (saved.prefs &&
          (saved.prefs[state.target]?.permission ||
            saved.prefs.ultra?.permission ||
            saved.prefs.pro?.permission ||
            saved.prefs.claude?.permission)) ||
        state.prefs[state.target].permission ||
        'edit'
      for (const a of AGENTS) state.prefs[a].permission = perm
    }
    if (!saved || saved.pinnedModel !== 'agy-neon-hydrogen-v1') {
      state.prefs.ultra.model = 'gemini-4-neon'
      state.prefs.ultra.effort = 'medium'
      state.prefs.pro.model = 'gemini-4-hydrogen'
      state.prefs.pro.effort = 'medium'
      savePrefs()
    }
  } catch {}
}
export function savePrefs() {
  try {
    localStorage.setItem(
      'duo.prefs',
      JSON.stringify({ target: state.target, prefs: state.prefs, autoAlternate: state.autoAlternate, pinnedModel: 'agy-neon-hydrogen-v1' })
    )
  } catch {}
}
export function remember(key, value) {
  try {
    localStorage.setItem(key, value)
  } catch {}
}
export function recall(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function isRunning(convId) {
  return Boolean(convId && state.running[convId])
}
export function currentCwd() {
  return state.current ? state.current.cwd : state.draftCwd
}

// ── API ───────────────────────────────────────────────
export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'x-duo-token': TOKEN, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || res.statusText)
  return data
}
export function eventsUrl() {
  return `/api/events?token=${encodeURIComponent(TOKEN)}`
}

// ── 유틸 ──────────────────────────────────────────────
export function el(html) {
  const t = document.createElement('template')
  t.innerHTML = html.trim()
  return t.content.firstElementChild
}
export function baseName(p) {
  if (!p) return ''
  const parts = String(p).split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || p
}
export function fmtDuration(ms) {
  if (ms == null) return ''
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}초`
  return `${Math.floor(s / 60)}분 ${Math.round(s % 60)}초`
}
export function fmtAgo(ts) {
  const d = (Date.now() - ts) / 1000
  if (d < 60) return '방금'
  if (d < 3600) return `${Math.floor(d / 60)}분 전`
  if (d < 86400) return `${Math.floor(d / 3600)}시간 전`
  if (d < 86400 * 7) return `${Math.floor(d / 86400)}일 전`
  return new Date(ts).toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' })
}
/** 앞으로 남은 시간 ("3시간 12분 후"). */
export function fmtUntil(ts) {
  const ms = new Date(ts).getTime() - Date.now()
  if (!Number.isFinite(ms)) return ''
  if (ms <= 60 * 1000) return '곧'
  const m = Math.round(ms / 60000)
  if (m < 60) return `${m}분 후`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}시간 ${m % 60}분 후`
  return `${Math.floor(h / 24)}일 ${h % 24}시간 후`
}
export function toast(message, level = 'info') {
  const t = el(`<div class="toast ${level}">${esc(message)}</div>`)
  $('#toasts').appendChild(t)
  setTimeout(() => t.classList.add('hide'), 4200)
  setTimeout(() => t.remove(), 4700)
}
