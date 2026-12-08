'use strict'
// Antigravity CLI(agy) 기반 Gemini Ultra / Gemini Pro 듀오 파서, 모델 그룹핑, 컨텍스트 전달을 검증한다.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// Why: orchestrator가 store를 불러오면 데이터 폴더를 만들고 읽는다. 실제 ~/.orca-duo를 건드리지 않게 임시 폴더로 돌린다.
process.env.ORCA_DUO_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-duo-test-'))

const antigravity = require('../server/agents/antigravity')
const ultra = antigravity.createAntigravityAdapter('ultra')
const { resolveLaunch } = require('../server/agents/shared')
const { fromCmdShim } = require('../server/agents/binary')
const { versionAtLeast } = require('../server/agents')
const { explorerArg } = require('../server/desktop')
const { buildPrompt } = require('../server/handoff')
const { QUOTA_ERROR_RE, normalizePrefs, createOrchestrator, isRelayDone } = require('../server/orchestrator')
const store = require('../server/store')

function collect(adapter, lines) {
  const events = []
  const onLine = adapter.createParser((e) => events.push(e))
  for (const l of lines) onLine(JSON.parse(l))
  return events
}

test('antigravity: init·도구 step·텍스트 step·result', () => {
  const events = collect(ultra, [
    '{"event":"init","conversation_id":"c-1","init":{"model":"gemini-4-neon-medium"}}',
    '{"event":"step_update","step_update":{"conversation_id":"c-1","step_index":0,"state":"DONE","step_type":"user_input"}}',
    '{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"view_file","tool_info":{"name":"view_file","parameters":{"AbsolutePath":"C:\\\\x\\\\sample.txt"}}}}',
    '{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"view_file","tool_info":{"name":"view_file","parameters":{"AbsolutePath":"C:\\\\x\\\\sample.txt"},"output":"2 lines, 6 bytes"}}}',
    '{"event":"step_update","step_update":{"step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"내용은 "}}',
    '{"event":"step_update","step_update":{"step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"`hello`"}}',
    '{"event":"result","result":{"conversation_id":"c-1","status":"SUCCESS","response":"내용은 `hello`","duration_seconds":5.07,"usage":{"total_tokens":19963}}}'
  ])
  assert.deepEqual(events[0], { type: 'session', sessionId: 'c-1', model: 'gemini-4-neon-medium' })
  const tools = events.filter((e) => e.type === 'tool')
  assert.equal(tools.length, 2)
  assert.equal(tools[0].id, tools[1].id)
  assert.equal(tools[0].status, 'running')
  assert.equal(tools[1].status, 'done')
  assert.equal(tools[1].output, '2 lines, 6 bytes')
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), '내용은 `hello`')
  const done = events.at(-1)
  assert.equal(done.isError, false)
  assert.equal(done.durationMs, 5070)
  assert.equal(done.tokens, 19963)
})

test('antigravity: 오류 result는 isError', () => {
  const events = collect(ultra, [
    '{"event":"result","result":{"conversation_id":"x","status":"ERROR","response":"","error":"boom"}}'
  ])
  assert.equal(events[0].isError, true)
  assert.equal(events[0].error, 'boom')
})

test('antigravity: stdin 페이로드와 인자', () => {
  const payload = JSON.parse(antigravity.stdinPayload('안녕 "따옴표"'))
  assert.deepEqual(payload, { event: 'user', message: { role: 'user', content: '안녕 "따옴표"' } })
  const args = antigravity.buildArgs({ sessionId: 'c-1', model: 'gemini-4-neon-medium', permission: 'plan' })
  assert.deepEqual(args, [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--conversation',
    'c-1',
    '--model',
    'gemini-4-neon-medium',
    '--mode',
    'plan'
  ])
  assert.deepEqual(antigravity.parseModels('Fetching available models...\na-1\tA One\nb-2\tB Two\n'), [
    { id: 'a-1', label: 'A One' },
    { id: 'b-2', label: 'B Two' }
  ])
})

test('antigravity: 노력 단계별 모델을 계열 하나로 묶는다', () => {
  const models = antigravity.MODEL_PROBE.parse(
    'Fetching available models...\ngemini-4-neon-medium\tGemini 4 Neon (Medium)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-4-neon-high\tGemini 4 Neon (High)\nsolo\tSolo\n'
  )
  assert.equal(models[0].id, 'default')
  assert.deepEqual(models[1], {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    efforts: ['low', 'medium', 'high'],
    variants: { medium: 'gemini-4-neon-medium', low: 'gemini-4-neon-low', high: 'gemini-4-neon-high' },
    defaultEffort: 'high'
  })
  assert.deepEqual(models[2], { id: 'solo', label: 'Solo', efforts: [] })
  assert.deepEqual(antigravity.MODEL_PROBE.parse('Fetching available models...\n'), [])
})

test('antigravity: /usage 남은 비율을 사용률로, mcp list 표와 plugin list를 읽는다', () => {
  const usage = antigravity.USAGE_PROBE.parse(
    JSON.stringify({
      status: 'SUCCESS',
      num_turns: 0,
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { window: '5h', name: 'Five Hour Limit Remaining', remaining_fraction: 0.895, reset_time: '2026-10-16T05:14:36Z' },
                { window: 'weekly', name: 'Weekly', remaining_fraction: 1 }
              ]
            }
          ]
        }
      }
    })
  )
  assert.deepEqual(usage.groups[0].windows, [
    { label: '5시간', usedPercent: 10.5, resetsAt: '2026-10-16T05:14:36Z' },
    { label: '주간', usedPercent: 0, resetsAt: null }
  ])
  assert.equal(antigravity.USAGE_PROBE.parse('{"status":"SUCCESS","response":"모델 답변"}'), null, '명령 응답이 아니면 버린다')
  assert.ok(!antigravity.USAGE_PROBE.args.includes('--disable-slash-commands'))

  const servers = antigravity.MCP_PROBE.parse(
    'NAME                  TYPE   STATUS    COMMAND/URL\nmodding-support-tool  stdio  enabled   H:\\tools\\Modding Tool.exe mcp\nweb                   http   disabled  https://x.dev/mcp\n'
  )
  assert.deepEqual(servers, [
    { name: 'modding-support-tool', type: 'stdio', target: 'H:\\tools\\Modding Tool.exe mcp', status: 'enabled' },
    { name: 'web', type: 'http', target: 'https://x.dev/mcp', status: 'disabled' }
  ])

  const plugins = antigravity.PLUGIN_PROBE.parse(
    'Installed plugins:\n- universal-modder (enabled, 0.2.0)\n    Source:     antigravity\n    Components: 12 skills\n'
  )
  assert.deepEqual(plugins, [{ name: 'universal-modder', status: 'enabled', version: '0.2.0', detail: '12 skills' }])
  assert.ok(versionAtLeast('1.5.21', '1.1.11'))
  assert.ok(!versionAtLeast('1.1.9', '1.1.11'))
  assert.ok(!versionAtLeast(null, '1.1.11'))
})

test('resolveLaunch: agy 계열은 변형 ID로 해석', () => {
  const agy = antigravity.groupModels([
    { id: 'g-low', label: 'G (Low)' },
    { id: 'g-high', label: 'G (High)' }
  ])
  assert.deepEqual(resolveLaunch(agy, 'g', 'low'), { model: 'g-low', effort: null, level: 'low' })
  assert.deepEqual(resolveLaunch(agy, 'g', 'max'), { model: 'g-high', effort: null, level: 'high' })
  assert.deepEqual(resolveLaunch(agy, 'unknown-model', 'high'), { model: 'unknown-model', effort: null, level: null })
})

test('normalizePrefs: 모르는 노력·권한 값은 기본값으로', () => {
  const p = normalizePrefs({
    ultra: { model: 'gemini-4-neon', effort: 'high', permission: 'full' },
    pro: { effort: 'turbo', permission: 'root' }
  })
  assert.deepEqual(p.ultra, { model: 'gemini-4-neon', effort: 'high', permission: 'full' })
  assert.deepEqual(p.pro, { model: 'default', effort: 'default', permission: 'edit' })
})

test('orchestrator: 고른 모델·노력이 변형 ID로 CLI까지 전달되고 세션이 저장된다', async () => {
  const calls = []
  const fake = {
    ...ultra,
    buildArgs(o) {
      calls.push(o)
      return [
        '-e',
        `process.stdout.write(JSON.stringify({event:'init',conversation_id:'c-99',init:{model:'gemini-4-neon-high'}})+'\\n'+JSON.stringify({event:'result',result:{conversation_id:'c-99',status:'SUCCESS',response:'ok',usage:{total_tokens:10}}})+'\\n')`
      ]
    }
  }
  const binary = { path: process.execPath, shell: false }
  const models = antigravity.groupModels([
    { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }
  ])
  const agents = {
    ultra: { adapter: fake, binary, models },
    pro: { adapter: fake, binary, models }
  }
  let resolveDone
  const done = new Promise((r) => (resolveDone = r))
  const orch = createOrchestrator({
    agents,
    broadcast: (e) => e.type === 'message' && e.message.role === 'assistant' && e.message.status !== 'streaming' && resolveDone(e.message),
    getSettings: () => ({ relayPrompt: '', autoFailover: false })
  })
  const c = store.create(os.tmpdir())
  orch.send(c.id, { agent: 'ultra', text: 'hi', prefs: { ultra: { model: 'gemini-4-neon', effort: 'high', permission: 'plan' } } })
  const reply = await done
  assert.equal(calls[0].model, 'gemini-4-neon-high')
  assert.equal(calls[0].effort, null)
  assert.equal(calls[0].permission, 'plan')
  assert.equal(reply.status, 'done')
  assert.equal(reply.meta.effort, 'high')
  assert.equal(c.sessions.ultra, 'c-99')
})

test('mention: @neon / @hydrogen 한글·영문 멘션을 대상과 본문으로 나눈다', async () => {
  const { parseMention } = await import('../public/js/mention.js')
  assert.deepEqual(parseMention('@네온 버그 찾아줘'), { agent: 'ultra', text: '버그 찾아줘' })
  assert.deepEqual(parseMention('@하이드로젠 고쳐줘'), { agent: 'pro', text: '고쳐줘' })
  assert.deepEqual(parseMention('@neon: 검토'), { agent: 'ultra', text: '검토' })
  assert.deepEqual(parseMention('@hydrogen, 해줘'), { agent: 'pro', text: '해줘' })
  assert.deepEqual(parseMention('@ultra'), { agent: 'ultra', text: '' })
  assert.equal(parseMention('@neonx 안녕'), null)
  assert.equal(parseMention('@프로그래밍 책'), null)
  assert.equal(parseMention('메일은 a@neon 로'), null)
})

test('markdown: 로컬 파일 링크 및 Windows 드라이브 경로 링크를 지원한다', async () => {
  const { renderMarkdown } = await import('../public/js/markdown.js')
  const out1 = renderMarkdown('[Mod.cs](file:///H:/source/repos/mod/Mod.cs#L10)')
  assert.ok(out1.includes('class="file-link"'))
  assert.ok(out1.includes('href="file:///H:/source/repos/mod/Mod.cs#L10"'))

  const out2 = renderMarkdown('[Main.cs](H:\\source\\repos\\Main.cs)')
  assert.ok(out2.includes('class="file-link"'))

  const out3 = renderMarkdown('[index.js](server/index.js)')
  assert.ok(out3.includes('class="file-link"'))

  const out4 = renderMarkdown('[Docs](https://example.com)')
  assert.ok(out4.includes('href="https://example.com"'))
  assert.ok(!out4.includes('class="file-link"'))
})

test('desktop: 탐색기 /select 인자는 경로만 따옴표로 감싼다', () => {
  assert.equal(explorerArg('C:\\a b\\c.txt', false), '/select,"C:\\a b\\c.txt"')
  assert.equal(explorerArg('C:\\a b', true), '"C:\\a b"')
})

test('binary: npm .cmd 셈에서 실제 대상을 꺼낸다 (node.exe 줄은 건너뜀)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-duo-shim-'))
  const touch = (rel) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), '')
  }
  const shim = (name, body) => {
    fs.writeFileSync(path.join(dir, name), body)
    return path.join(dir, name)
  }
  touch('node.exe')
  touch('node_modules/tool/cli.js')
  touch('node_modules/native/bin/native.exe')
  const jsShim = shim(
    'tool.cmd',
    '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & "%_prog%"  "%dp0%\\node_modules\\tool\\cli.js" %*\r\n'
  )
  assert.deepEqual(fromCmdShim(jsShim), { path: path.join(dir, 'node.exe'), shell: false, args: [path.join(dir, 'node_modules', 'tool', 'cli.js')] })
  const exeShim = shim('native.cmd', '@ECHO off\r\n"%~dp0\\node_modules\\native\\bin\\native.exe" %*\r\n')
  assert.deepEqual(fromCmdShim(exeShim), { path: path.join(dir, 'node_modules', 'native', 'bin', 'native.exe'), shell: false, args: [] })
  assert.equal(fromCmdShim(shim('none.cmd', '@ECHO off\r\n"%dp0%\\missing.exe" %*\r\n')), null)
})

function conv(messages, seen, sessions) {
  return { messages, seen, sessions }
}
const u = (agent, text) => ({ role: 'user', agent, text })
const a = (agent, text) => ({ role: 'assistant', agent, status: 'done', parts: [{ kind: 'text', text }] })

test('handoff: 처음 보내는 에이전트에게는 다른 쪽 대화를 넘긴다', () => {
  const c = conv(
    [u('ultra', '버그 찾아줘'), a('ultra', 'foo.js 12행이 원인'), u('pro', '고쳐줘')],
    { ultra: 1, pro: -1 },
    { ultra: 's1', pro: null }
  )
  const { prompt, handoffCount } = buildPrompt(c, 'pro', 2)
  assert.equal(handoffCount, 2)
  assert.match(prompt, /\[사용자 → Gemini 4 Neon\]\n버그 찾아줘/)
  assert.match(prompt, /\[Gemini 4 Neon의 답변\]\nfoo.js 12행이 원인/)
  assert.ok(prompt.endsWith('[사용자 → Gemini 4 Hydrogen]\n고쳐줘'))
})

test('handoff: 이미 본 대화는 다시 넘기지 않는다', () => {
  const c = conv(
    [u('ultra', 'A'), a('ultra', 'B'), u('pro', 'C'), a('pro', 'D'), u('ultra', 'E')],
    { ultra: 1, pro: 3 },
    { ultra: 's1', pro: 'c1' }
  )
  const { prompt, handoffCount } = buildPrompt(c, 'ultra', 4)
  assert.equal(handoffCount, 2)
  assert.ok(!prompt.includes('[사용자 → Gemini 4 Neon]\nA'))
  assert.match(prompt, /\[Gemini 4 Hydrogen의 답변\]\nD/)

  const same = conv([u('ultra', 'A'), a('ultra', 'B'), u('ultra', 'C')], { ultra: 1, pro: -1 }, { ultra: 's1', pro: null })
  assert.deepEqual(buildPrompt(same, 'ultra', 2), { prompt: 'C', handoffCount: 0 })
})

test('handoff: 세션이 없으면(폴더 변경 등) 자기 대화까지 전체를 넘긴다', () => {
  const c = conv(
    [u('ultra', 'A'), a('ultra', 'B'), { role: 'system', text: '폴더 변경' }, u('ultra', 'C')],
    { ultra: -1, pro: -1 },
    { ultra: null, pro: null }
  )
  const { handoffCount, prompt } = buildPrompt(c, 'ultra', 3)
  assert.equal(handoffCount, 2)
  assert.ok(!prompt.includes('폴더 변경'))
})

test('failover: 쿼터/사용량 초과/Rate limit 에러 패턴을 정확히 감지한다', () => {
  const quotaErrors = [
    'rate_limit_error: You have exceeded your current quota',
    'Error: credit balance is too low to complete this request',
    'ResourceExhausted: 429 Resource has been exhausted (e.g. check quota)',
    'Model was overloaded: please try again later',
    'insufficient_quota: check your plan and billing details',
    'You have hit your limit for today'
  ]
  for (const err of quotaErrors) {
    assert.ok(QUOTA_ERROR_RE.test(err), `패턴 매칭 성공: ${err}`)
  }

  const normalErrors = [
    'SyntaxError: Unexpected token',
    'File not found: calc.js',
    'Command failed with exit code 1'
  ]
  for (const err of normalErrors) {
    assert.ok(!QUOTA_ERROR_RE.test(err), `일반 에러는 쿼터로 오인하지 않음: ${err}`)
  }
})

test('attachments: 첨부 이미지가 있으면 프롬프트에 경로를 포함한다', () => {
  const attachUser = (agent, text, attachments) => ({
    id: 'u',
    role: 'user',
    agent,
    text,
    attachments,
    createdAt: Date.now()
  })
  const c = conv(
    [attachUser('ultra', '이 스크린샷 에러 분석해줘', [{ path: 'C:\\test\\shot.png', name: 'shot.png' }])],
    { ultra: -1, pro: -1 },
    { ultra: null, pro: null }
  )
  const { prompt } = buildPrompt(c, 'ultra', 0)
  assert.match(prompt, /\[첨부 이미지: C:\\test\\shot\.png\]\n\n이 스크린샷 에러 분석해줘/)

  const c2 = conv(
    [attachUser('ultra', '에러 났어', [{ path: 'C:\\img\\1.png' }]), a('ultra', '확인해볼게요'), u('pro', '수정해줘')],
    { ultra: 1, pro: -1 },
    { ultra: 's1', pro: null }
  )
  const p2 = buildPrompt(c2, 'pro', 2).prompt
  assert.match(p2, /\[사용자 → Gemini 4 Neon\]\n\[첨부 이미지: C:\\img\\1\.png\]/)
})

test('relay: [DONE] 조기 종료 트리거를 감지한다', () => {
  assert.ok(isRelayDone({ parts: [{ kind: 'text', text: '모든 수정 및 검증이 완료되었습니다.\n[DONE]' }] }))
  assert.ok(isRelayDone({ parts: [{ kind: 'text', text: '[done]' }] }))
  assert.ok(isRelayDone({ parts: [{ kind: 'text', text: '작업 완료. [DONE] ' }] }))
  assert.ok(!isRelayDone({ parts: [{ kind: 'text', text: '진행 중입니다 (not done yet)' }] }))
  assert.ok(!isRelayDone({ parts: [{ kind: 'tool', name: 'Bash' }] }))
  assert.ok(!isRelayDone(null))
})
