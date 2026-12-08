# orca-modding — 인수인계 문서 (AGENTS.md)

> 최종 갱신일 2026-12-08.

## 0. 프로젝트 개요

- **무엇인가:** Orca Duo — Antigravity CLI(`agy`) 기반으로 **Gemini 4 Neon**(`ultra` 슬롯)과 **Gemini 4 Hydrogen**(`pro` 슬롯)을 한 대화창에서 번갈아 부르는 Electron 데스크톱/웹 앱(Orca 에이전트 코어 이식). 서버 `server/`, 프론트 `public/`, 테스트 `test/`.
- **종류:** 게임 모드가 아닌 앱/도구
- **git 원격:**
  - `origin`: `https://github.com/magjangin/orca-modding.git`
  - `local`: `H:\local-repos\orca-modding.git`
- **먼저 읽을 기존 문서:**
  - [README.md](README.md)

## 1. 게임 버전 및 고정 여부

- 게임 모드가 아니므로 해당 없음.

## 2. 런타임 백엔드 및 디컴파일 경로

- 런타임/언어: Node.js 20+ (`package.json`), Electron 데스크톱 셸 (`electron/main.js`), 의존성 없는 바닐라 ES 모듈 프론트엔드 (`public/`).
- 에이전트 CLI: Antigravity CLI (`agy`).

## 3. 설계 의도와 우회 사유 (Rationale)

- **Windows 32KB 명령줄 제한 극복**: `agy`에 긴 `<shared-context>` 프롬프트를 안정적으로 넘기기 위해 CLI 인자 대신 **stdin NDJSON (`--input-format stream-json`)**을 사용한다 (`server/agents/antigravity.js`).
- **단일 `agy` 공유 + 듀얼 슬롯 분리**: 내부 슬롯 ID는 `ultra` (`Gemini 4 Neon`, 기본 `gemini-4-neon` + `medium`) / `pro` (`Gemini 4 Hydrogen`, 기본 `gemini-4-hydrogen` + `medium`). 두 슬롯이 같은 `agy` 바이너리와 버전/모델/사용량/MCP 조회 캐시를 공유하되, 대화마다 독립 `conversation_id`와 독립 모델·노력 설정을 유지한다 (`server/agents/index.js`, `public/js/core.js`).
- **핑퐁 강화**: 핑퐁 선택지는 `0 / 1 / 2 / 3 / 5 / 7회` (`public/js/composer.js`), 서버 상한 10회 (`server/orchestrator.js`). 기본 `relayPrompt`에 공용 `계획문서.md` 관리, 전체 파일 감사, 업데이트 내성 강화, 병목 해결, 문서화, 검증·청소·Git/릴리즈 배포, `[DONE]` 조기 종료 지침을 포함한다 (`server/store.js`).

## 4. 핵심 소스 구조

- `server/agents/antigravity.js` — `agy` 헤드리스 어댑터 (`stream-json` 파싱, `agy models` 변형 그룹핑, `/usage`·`mcp list`·`plugin list` 파서)
- `server/agents/index.js` — `ultra` / `pro` 듀얼 슬롯 레지스트리 및 1분 캐시
- `server/agents/shared.js` — `AGENT_IDS = ['ultra', 'pro']`, `LABEL`, `OTHER`, `resolveLaunch`
- `server/orchestrator.js` — 턴 제어, 세션 자동 복구, 자동 핑퐁(`[DONE]` 조기 종료), 쿼터 Failover
- `server/handoff.js` — `<shared-context>` 생성 및 슬라이싱
- `server/store.js` — `%USERPROFILE%\.orca-duo\` 대화·설정·모델 캐시 저장 (구 `claude`/`antigravity` 대화 호환)
- `public/js/core.js`, `composer.js`, `messages.js`, `mention.js`, `dialogs.js`, `status.js` — UI 상태, 드롭다운, `@neon`/`@hydrogen` 멘션

## 5. 시도했다가 실패한 것들 (Dead Ends)

- **`@google/gemini-cli` 개인 Google OAuth (`Sign in with Google`) 불가 (실측 2026-12-08)**: Google이 개인 계정용 Gemini Code Assist OAuth를 종료하고 Antigravity로 이관함 (`IneligibleTierError: This client is no longer supported for Gemini Code Assist for individuals`). 개인 구독(Ultra/Pro)은 `gemini` CLI OAuth로 로그인할 수 없으며, `gemini` CLI는 API Key 또는 Vertex AI 전용이다.
- **`agy` 복제본 / `USERPROFILE`·`APPDATA` 변경으로 2개 계정 동시 로그인 불가 (실측 2026-12-08)**: `agy`는 Windows 자격 증명 관리자(OS 키링)의 단일 슬롯을 공유하므로, `USERPROFILE`·`APPDATA`·`LOCALAPPDATA`를 격리하거나 바이너리를 복제해도 같은 로그인 계정을 공유한다.
- **Electron `Menu.setApplicationMenu(null)`과 `Ctrl + R`**: 기본 애플리케이션 메뉴를 제거했기 때문에 Electron 창에서 `Ctrl + R` 새로고침 단축키가 동작하지 않는다. 프론트 변경 반영 시 앱을 재시작한다.

## 6. 빌드 명령 및 배포 경로

- 테스트: `npm test` (`node --test test/*.test.js`, 현재 18개 테스트)
- 실행: `npm start` (`Orca Duo 실행.bat`) 또는 `npm run web` (`Orca Duo 웹으로 실행.bat`)
- 데이터 경로: `%USERPROFILE%\.orca-duo\` (`conversations/`, `attachments/`, `settings.json`, `models.json`)
