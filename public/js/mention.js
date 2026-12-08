// 메시지 맨 앞의 `@neon` / `@hydrogen` 같은 멘션으로 보낼 대상을 고른다. (DOM 없이 테스트할 수 있게 따로 둔다)

// Why: JS 정규식의 \b는 [A-Za-z0-9_]만 글자로 보므로 `@네온 ` 뒤에서 경계를 못 찾는다. 공백·구두점·끝으로 경계를 직접 확인한다.
const MENTION = /^@(neon|네온|ultra|울트라|gemini-ultra|hydrogen|하이드로젠|수소|pro|프로|gemini-pro)(?=[\s,:]|$)[\s,:]*/i

/** @returns {{agent:'ultra'|'pro', text:string} | null} */
export function parseMention(text) {
  const m = text.match(MENTION)
  if (!m) return null
  return { agent: /neon|네온|ultra|울트라/i.test(m[1]) ? 'ultra' : 'pro', text: text.slice(m[0].length).trim() }
}
