// 👑 대표원장 계정 2개 (원장님 2026-12-24 11:25) — 표시만 '대표원장', 권한·메뉴는 예전 'shared' 분기 그대로
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const RA = require('../../role-accounts.js');
const CCL = require('../../consult-chart-lib.js');
const root = new URL('../../', import.meta.url);
const html = readFileSync(new URL('staff.html', root), 'utf8');
const OWNERS = ['clinic.lumi@gmail.com', 'ceo@lumiclinic.co.kr'];

// staff.html resolveRole 을 잘라 모의 Firestore 로 실행
function makeResolveRole(lists) {
  const src = html.match(/async function resolveRole\(email\)\{[\s\S]*?\n        \}/)[0];
  const doc = (name) => ({ exists: !!lists[name], data: () => ({ emails: lists[name] || [] }) });
  const db = { collection: () => ({ doc: (n) => ({ get: async () => doc(n) }) }) };
  const window = { RoleAccounts: RA };
  return new Function('db', 'window', 'RoleAccounts', src + '; return resolveRole;')(db, window, RA);
}

test('대표원장 목록 = 정확히 2개 · 소문자 정확 일치', () => {
  assert.deepEqual(RA.OWNER_ACCOUNTS, OWNERS);
  assert.equal(RA.isOwnerAccount(' CLINIC.LUMI@gmail.com '), true);
  assert.equal(RA.isOwnerAccount('ceo@lumiclinic.co.kr'), true);
  for (const e of ['ceo@gmail.com', 'clinic.lumi@lumiclinic.co.kr', 'staff@lumiclinic.co.kr', 'desk@lumiclinic.co.kr', 'dr1@lumiclinic.co.kr', ''])
    assert.equal(RA.isOwnerAccount(e), false, e);
});

test('대표원장 currentUser = 이름 대표원장 · role shared 유지(권한 분기 동일) · 역할계정 아님', () => {
  for (const e of OWNERS) {
    const u = RA.sharedUser(e, 'lumistaff');
    assert.deepEqual(u, { id: 'lumistaff', name: '대표원장', role: 'shared', email: e, isOwner: true });
    assert.notEqual(u.name, '공용계정');
    assert.equal(RA.accountKindLabel(u), '대표원장');
    assert.equal(RA.isRoleAccount(e), false);
    assert.equal(RA.chartVisible(e), false);          // 예전과 같음(관리자 판정으로 상담 차트 노출)
    for (const v of RA.BLOCKED_VIEWS) assert.equal(RA.isBlockedView(e, v), false); // 관리자 화면 그대로 열림
    assert.equal(CCL.defaultDoctorName(u), '');       // 예전 '공용계정' 과 같은 담당의 기본값
  }
});

test('resolveRole: settings/staff 에 있든 없든·employees 에 없어도 대표원장은 shared (null 차단 없음)', async () => {
  for (const lists of [{ staff: OWNERS.concat(['staff@lumiclinic.co.kr']), employees: [] }, { staff: ['staff@lumiclinic.co.kr'], employees: [] }, {}]) {
    const rr = makeResolveRole(lists);
    for (const e of OWNERS) assert.equal(await rr(e), 'shared');
    assert.equal(await rr('stranger@gmail.com'), null);
  }
  const rr = makeResolveRole({ staff: ['staff@lumiclinic.co.kr', 'desk@lumiclinic.co.kr'], employees: ['kim@lumiclinic.co.kr'] });
  assert.equal(await rr('staff@lumiclinic.co.kr'), 'shared');
  assert.equal(await rr('desk@lumiclinic.co.kr'), 'shared');
  assert.equal(await rr('kim@lumiclinic.co.kr'), 'employee');
});

test('다른 계정 변화 없음 — 5종·staff@·개인계정', () => {
  assert.deepEqual(RA.sharedUser('staff@lumiclinic.co.kr', 'lumistaff'), { id: 'lumistaff', name: '공용계정', role: 'shared', email: 'staff@lumiclinic.co.kr' });
  const exp = { desk: '데스크', nurse: '간호팀', skin: '피부팀', dr1: 'Dr1', ct1: 'Ct1' };
  for (const [k, label] of Object.entries(exp)) {
    const u = RA.sharedUser(`${k}@lumiclinic.co.kr`);
    assert.equal(u.name, label); assert.equal(u.isOwner, undefined);
    assert.equal(RA.accountKindLabel(u), '공용계정');
  }
  assert.equal(RA.accountKindLabel({ role: 'employee', name: '김민정', email: 'x@lumiclinic.co.kr' }), '개인계정');
});

test('staff.html·mobile-ui.js 가 role-accounts.js 의 대표원장 상수를 쓴다 · 직원 명단 로직에 넣지 않는다', () => {
  assert.ok(html.includes('RoleAccounts.isOwnerAccount(e)) return \'shared\''));
  assert.ok(html.includes('RoleAccounts.sharedUser(email, SHARED_ACCOUNT_ID)'));
  assert.ok(html.includes('role-accounts.js?v=20261224b'));
  assert.equal((html.match(/isOwnerAccount\(e\)\)\?'대표원장':'공용'/g) || []).length, 2);
  // 대표원장 이메일을 직접 하드코딩해 직원 명단·employees 에 넣는 코드가 없다
  assert.ok(!/employees[^\n]*clinic\.lumi@gmail\.com/.test(html));
  const mui = readFileSync(new URL('mobile-ui.js', root), 'utf8');
  assert.ok(mui.includes("u.isOwner ? '대표원장'"));
});
