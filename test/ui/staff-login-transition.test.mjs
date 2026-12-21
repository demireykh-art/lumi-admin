// 통합앱 로그인 전환 박자 (2026-12-22) — 세션 확인 게이트 · 복원 가드 경합 · 공용계정 재고→홈 플래시
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = readFileSync(join(ROOT, 'staff.html'), 'utf8');

function fnBody(sig) {
  const i = html.indexOf(sig);
  assert.ok(i > 0, sig);
  // 다음 최상위 함수 선언(8칸 들여쓰기)까지
  const rest = html.slice(i + sig.length);
  const m = rest.match(/\n {8}(async )?function [\w$]+\(/);
  return html.slice(i, i + sig.length + (m ? m.index : rest.length));
}

test('P0-1 게이트: #loginScreen data-auth="checking" · 세션 확인 중 문구 · 폼 disabled', () => {
  assert.match(html, /id="loginScreen" data-auth="checking"/);
  assert.ok(html.includes('세션 확인 중'));
  assert.match(html, /id="empIdInput"[^>]*\bdisabled\b/);
  assert.match(html, /id="empPwInput"[^>]*\bdisabled\b/);
  assert.match(html, /id="loginBtn"[^>]*\bdisabled\b/);
  assert.ok(html.includes('.login-screen[data-auth="checking"] .login-form{'));
  // 게이트 해제 함수 + 메인 스크립트가 못 뜰 때의 안전 해제
  assert.ok(html.includes('window._setLoginGate'));
  assert.match(html, /_setLoginGate\('ready'\);\s*\}, 15000\)/);
});

test('P0-1 관리자 재인증 선행: lumi_last_login 캐시 → 네트워크 전 즉시 signOut', () => {
  assert.ok(html.includes("const LAST_LOGIN_KEY='lumi_last_login'"));
  const h = fnBody('async function _handleAuthState(user){');
  const pre = h.indexOf('last.admin && last.email===email && !_adminPassOk(email)');
  const tok = h.indexOf('user.getIdToken()');
  assert.ok(pre > 0 && tok > 0 && pre < tok, '캐시 기반 signOut 이 토큰·Firestore 조회보다 먼저');
  // 로그인 성공(관리자·직원 모두) 때 캐시 갱신
  assert.ok(h.includes('_writeLastLogin(email, isBizAdmin || isAdminHigh)'));
});

test('P0-1 null 분기: 입력·제출 중이면 값·포커스·문구를 덮어쓰지 않음, 비번칸 강제 클리어 없음', () => {
  const h = fnBody('async function _handleAuthState(user){');
  const nullBranch = h.slice(0, h.indexOf("const errEl=document.getElementById('loginError');\n                const email"));
  assert.ok(nullBranch.includes('const busy=_loggingIn || _interactiveLogin'));
  assert.ok(nullBranch.includes('!busy && idEl && !idEl.value'));
  assert.ok(nullBranch.includes('_adminReauthNoticed'));
  assert.ok(!/pwEl\.value\s*=\s*''/.test(nullBranch), '비밀번호 칸을 지우지 않는다');
  assert.ok(nullBranch.includes('_authGateReady()'));
});

test('P0-1 복원 콜백: await 뒤마다 _loginSeq 확인 · 실패 분기 signOut 도 확인 후', () => {
  const h = fnBody('async function _handleAuthState(user){');
  assert.ok(h.includes('const _superseded=()=>_loginSeq!==_seqAtEntry'));
  assert.ok(/user\.getIdToken\(\); \}catch\(_\)\{\}\s*if\(_superseded\(\)\) return;/.test(h), '토큰 뒤');
  assert.ok(/let _bizOk=await _bizP;\s*if\(_superseded\(\)\) return;/.test(h), 'settings 뒤');
  assert.ok(/findEmployeeByEmail\(email\);\s*if\(_superseded\(\)\) return;/.test(h), '직원 조회 뒤');
  assert.equal((h.match(/if\(!_superseded\(\)\)\{ try\{await auth\.signOut\(\);\}catch\(_\)\{\} \}/g) || []).length, 3);
  // 가드는 유지(보안) + 직접 로그인 진행 중이면 양보
  assert.ok(h.includes('!_staffAppInitialized && !_interactiveLogin && !_loggingIn && !_passOk && _loginSeq===_seqAtEntry'));
});

test('P0-2 attemptLogin: 재진입 가드 · 잠금/플래그가 setPersistence await 보다 먼저', () => {
  const a = fnBody('async function attemptLogin(){');
  const guard = a.indexOf('if(_loggingIn) return;');
  const lock = a.indexOf('_loggingIn=true;');
  const seq = a.indexOf('_loginSeq++;');
  const inter = a.indexOf('_interactiveLogin=true;');
  const busy = a.indexOf('_setLoginBusy(true);');
  const persist = a.indexOf('await auth.setPersistence');
  assert.ok(guard > 0 && lock > guard);
  for (const [k, v] of Object.entries({ lock, seq, inter, busy })) assert.ok(v > 0 && v < persist, k);
  assert.ok(a.includes('_loggingIn=false;'), 'finally 에서 해제');
  assert.ok(html.includes("b.textContent='로그인 중…'"));
  // 같은 계정 재로그인 = 이벤트 없음 → 직접 처리
  assert.ok(a.includes('_authEventCount===_evBefore') && a.includes('_handleAuthState(auth.currentUser)'));
});

test('P0-3 showApp: 버튼 원복 · 공용계정 홈이 재고 로딩보다 먼저 · 로그인 화면은 첫 화면 세팅 뒤에 걷음', () => {
  const s = fnBody('async function showApp(){');
  assert.ok(s.indexOf('_setLoginBusy(false)') < s.indexOf('displayTabs('));
  const home = s.indexOf('showTopHome();');
  const inv = s.indexOf('await initInventoryTab();');
  const hide = s.indexOf("getElementById('loginScreen').classList.add('hidden')");
  const after = s.indexOf('MobileUi.afterLogin()');
  assert.ok(home > 0 && inv > home, 'showTopHome 이 initInventoryTab 보다 먼저');
  assert.ok(hide > after && hide > home && hide < inv, '로그인 화면 숨김 = 홈·afterLogin 뒤, 재고 로딩 전');
  assert.ok(hide > s.indexOf('displayTabs('));
});

test('P1: checkAuth() 호출은 mobile-ui.js 태그 뒤 · 토큰 캐시 · role/settings 병렬', () => {
  const call = html.lastIndexOf('\n        checkAuth();');
  const ui = html.indexOf('<script src="mobile-ui.js');
  assert.ok(ui > 0 && call > ui, 'checkAuth 가 mobile-ui.js 뒤');
  assert.equal((html.match(/\n\s+checkAuth\(\);/g) || []).length, 1, '호출은 한 곳');
  const h = fnBody('async function _handleAuthState(user){');
  const bizP = h.indexOf('const _bizP=refreshBizAdminStatus(email)');
  const loop = h.indexOf('role=await resolveRole(email)');
  assert.ok(bizP > 0 && bizP < loop, 'settings 조회를 화이트리스트 조회 전에 시작(병렬)');
  assert.ok(!h.slice(0, h.indexOf('for(let i=0;i<8')).includes('getIdToken(true)'), '복원은 캐시 토큰');
});
