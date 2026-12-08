'use strict'
// 대화 저장소: <데이터 폴더>/conversations/<id>.json 한 파일에 대화 하나.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')

const DATA_DIR = process.env.ORCA_DUO_DATA || path.join(os.homedir(), '.orca-duo')
const CONV_DIR = path.join(DATA_DIR, 'conversations')
const ATTACHMENTS_DIR = path.join(DATA_DIR, 'attachments')
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json')
const MODEL_CACHE_FILE = path.join(DATA_DIR, 'models.json')

fs.mkdirSync(CONV_DIR, { recursive: true })
fs.mkdirSync(ATTACHMENTS_DIR, { recursive: true })

const cache = new Map()
const pending = new Map()

const DEFAULT_REPOS_ROOT = 'H:\\source\\repos'
const initialCwd = fs.existsSync(DEFAULT_REPOS_ROOT) ? DEFAULT_REPOS_ROOT : os.homedir()

const DEFAULT_SETTINGS = {
  lastCwd: initialCwd,
  antigravityPath: '',
  autoFailover: true,
  relayPrompt:
    '직전 에이전트의 작업 내역과 실제 파일 상태를 감사하고 아래 항목을 순서대로 수행해줘.\n' +
    '1. 공용 체크리스트(`계획문서.md`): 없으면 현재 목표와 남은 작업을 `- [ ]`로 만들고, 있으면 미완료 항목을 이어서 구현하며 완료 항목은 `- [x]`로 갱신해. 상대 기록이 실제 코드와 다르면 바로잡아.\n' +
    '2. 모든 파일 감사 & 개선점 찾기: 프로젝트 전체 파일을 훑어 버그, 누락된 요구사항, 엣지케이스, 데드코드를 찾아 수정해.\n' +
    '3. 업데이트 내성 강화: 게임·엔진·외부 의존성 업데이트에 깨지기 쉬운 하드코딩·취약한 패턴이 있다면 방어 로직과 폴백을 보강해 (해당 없는 프로젝트면 생략).\n' +
    '4. 병목 해결: 성능 저하, 불필요한 I/O·중복 호출, 메모리/리소스 누수가 있으면 최적화해.\n' +
    '5. 문서화 강화: 변경 사항에 맞게 `README.md`, `AGENTS.md`/`CLAUDE.md`, 핵심 주석을 최신화해.\n' +
    '6. 검증·청소·Git/릴리즈: 빌드와 테스트를 실행해 통과를 확인한 뒤 임시/찌꺼기 파일을 청소하고, 변경이 있으면 커밋·푸시·머지까지 정리해. (배포 가능한 프로젝트이고 실질적인 변경이 완료됐다면 릴리즈 버전 업·배포도 진행)\n' +
    '7. 모든 감사·검증·정리가 끝나 더 손댈 곳이 없다면 억지로 코드를 고치지 말고 완료 브리핑 마지막에 `[DONE]`을 붙여 핑퐁을 종료해.\n' +
    '불필요한 인사말이나 중복 요약은 생략하고 반드시 한국어로만 답변해.'
}

function newId() {
  return crypto.randomUUID()
}

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, data, 'utf8')
  fs.renameSync(tmp, file)
}

function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function saveSettings(settings) {
  writeAtomic(SETTINGS_FILE, JSON.stringify(settings, null, 2))
}

/** 에이전트별 마지막 모델 목록 ({ ultra: [...], pro: [...] }). */
function loadModelCache() {
  try {
    return JSON.parse(fs.readFileSync(MODEL_CACHE_FILE, 'utf8')) || {}
  } catch {
    return {}
  }
}

function saveModelCache(cache) {
  writeAtomic(MODEL_CACHE_FILE, JSON.stringify(cache, null, 2))
}

function convFile(id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('잘못된 대화 ID')
  return path.join(CONV_DIR, `${id}.json`)
}

function loadAll() {
  for (const name of fs.readdirSync(CONV_DIR)) {
    if (!name.endsWith('.json')) continue
    try {
      const conv = JSON.parse(fs.readFileSync(path.join(CONV_DIR, name), 'utf8'))
      conv.sessions = { ultra: null, pro: null, ...(conv.sessions || {}) }
      conv.seen = { ultra: -1, pro: -1, ...(conv.seen || {}) }
      // Why: 앱이 응답 도중 꺼졌다면 그 메시지는 더 이상 스트리밍 중이 아니다.
      for (const m of conv.messages) {
        if (m.status === 'streaming') {
          m.status = 'stopped'
          for (const p of m.parts || []) if (p.kind === 'tool' && p.status === 'running') p.status = 'error'
        }
      }
      cache.set(conv.id, conv)
    } catch {
      // 깨진 파일은 건너뛴다
    }
  }
}

function summary(conv) {
  const agents = [...new Set(conv.messages.filter((m) => m.role === 'assistant').map((m) => m.agent))]
  return {
    id: conv.id,
    title: conv.title,
    cwd: conv.cwd,
    updatedAt: conv.updatedAt,
    agents,
    count: conv.messages.length
  }
}

function list() {
  return [...cache.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(summary)
}

function get(id) {
  return cache.get(id) || null
}

function create(cwd) {
  const now = Date.now()
  const conv = {
    id: newId(),
    title: '새 대화',
    cwd,
    createdAt: now,
    updatedAt: now,
    sessions: { ultra: null, pro: null },
    seen: { ultra: -1, pro: -1 },
    messages: []
  }
  cache.set(conv.id, conv)
  saveNow(conv)
  return conv
}

function saveNow(conv) {
  clearTimeout(pending.get(conv.id))
  pending.delete(conv.id)
  writeAtomic(convFile(conv.id), JSON.stringify(conv))
}

/** 스트리밍 중에는 너무 자주 쓰지 않도록 묶어서 저장. */
function saveSoon(conv) {
  if (pending.has(conv.id)) return
  pending.set(
    conv.id,
    setTimeout(() => {
      pending.delete(conv.id)
      if (cache.has(conv.id)) saveNow(conv)
    }, 1500)
  )
}

function remove(id) {
  clearTimeout(pending.get(id))
  pending.delete(id)
  cache.delete(id)
  try {
    fs.unlinkSync(convFile(id))
  } catch {
    // 이미 없음
  }
}

function flushAll() {
  for (const id of [...pending.keys()]) {
    const conv = cache.get(id)
    if (conv) saveNow(conv)
  }
}

loadAll()

module.exports = {
  DATA_DIR,
  ATTACHMENTS_DIR,
  newId,
  list,
  get,
  create,
  saveNow,
  saveSoon,
  remove,
  flushAll,
  loadSettings,
  saveSettings,
  loadModelCache,
  saveModelCache,
  DEFAULT_SETTINGS,
  DEFAULT_REPOS_ROOT
}
