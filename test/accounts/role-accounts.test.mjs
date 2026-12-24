import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const RA = require('../../role-accounts.js');
const CCL = require('../../consult-chart-lib.js');
const root = new URL('../../', import.meta.url);

test('5종 계정 표시명·차트 창·기본 창·편집 범위', () => {
  const exp = { desk: ['데스크', '', 'doctor'], nurse: ['간호팀', 'staff', 'staff'], skin: ['피부팀', 'staff', 'staff'],
    dr1: ['Dr1', 'doctor', 'doctor'], ct1: ['Ct1', 'consultant', 'consult'] };
  for (const [k, [label, role, tab]] of Object.entries(exp)) {
    const u = RA.sharedUser(`${k.toUpperCase()}@lumiclinic.co.kr`);
    assert.equal(u.role, 'shared'); assert.equal(u.name, label); assert.equal(u.chartRole || '', role);
    assert.equal(RA.defaultTab(u.chartRole), tab);
    assert.equal(RA.chartVisible(u.email), true);
  }
  // 12/24 원장님 00:25 "전 스텝 모든 창다 수정가능" — 모든 chartRole 이 세 창 편집
  assert.equal(RA.CHART_EDIT_ALL, true);
  for (const r of ['doctor', 'consultant', 'staff', '', 'multi', undefined])
    assert.deepEqual(['doctor', 'consult', 'staff'].map(s => RA.canEditSection(r, s)), [true, true, true], String(r));
});

test('역할 계정 아님 → 예전 공용계정 그대로 · 도메인 다르면 아님', () => {
  const u = RA.sharedUser('staff@lumiclinic.co.kr', 'lumistaff');
  assert.deepEqual(u, { id: 'lumistaff', name: '공용계정', role: 'shared', email: 'staff@lumiclinic.co.kr' });
  assert.equal(RA.accountFor('nurse@gmail.com'), null);
  assert.equal(RA.chartVisible('ceo@lumiclinic.co.kr'), false);
});

test('관리자 화면 차단 목록', () => {
  for (const v of ['staffAdmin', 'stockAlerts', 'erpDashboard', 'sns', 'dailySales'])
    for (const k of ['desk', 'nurse', 'skin', 'dr1', 'ct1']) {
      assert.equal(RA.isBlockedView(`${k}@lumiclinic.co.kr`, v), true);
      assert.equal(RA.isBlockedView(`${k}@lumiclinic.co.kr`, v, { canDailySales: false }), true);
    }
  for (const v of ['booking', 'consultChart', 'notice', 'inventory']) assert.equal(RA.isBlockedView('dr1@lumiclinic.co.kr', v), false);
  assert.equal(RA.isBlockedView('clinic.lumi@gmail.com', 'staffAdmin'), false);
});

test('dr1 담당의 기본값 = 김민정, 다른 공용계정 빈값', () => {
  assert.equal(CCL.defaultDoctorName(RA.sharedUser('dr1@lumiclinic.co.kr')), '김민정');
  assert.equal(CCL.defaultDoctorName(RA.sharedUser('ct1@lumiclinic.co.kr')), '');
  assert.equal(CCL.defaultDoctorName(RA.sharedUser('desk@lumiclinic.co.kr')), '');
});

test('생성 계획 멱등 — 기존 Auth skip, 목록 중복 추가 없음, 관리자 목록 안 씀', () => {
  const p0 = RA.planProvision({});
  assert.deepEqual(p0.auth.map(a => a.email), ['nurse', 'skin', 'dr1', 'ct1'].map(k => `${k}@lumiclinic.co.kr`));
  assert.equal(p0.summary.create, 4); assert.equal(p0.summary.staffAdd, 5);
  assert.deepEqual(p0.lists.crmAccess.add, ['desk@lumiclinic.co.kr', 'ct1@lumiclinic.co.kr']);
  assert.deepEqual(Object.keys(p0.lists).sort(), ['crmAccess', 'staff']);
  const p1 = RA.planProvision({ authEmails: ['DR1@lumiclinic.co.kr'], lists: { staff: ['desk@lumiclinic.co.kr', 'Nurse@lumiclinic.co.kr'], crmAccess: ['desk@lumiclinic.co.kr'] } });
  assert.equal(p1.summary.create, 3); assert.equal(p1.summary.skipped, 1);
  assert.deepEqual(p1.lists.staff.add, ['skin@lumiclinic.co.kr', 'dr1@lumiclinic.co.kr', 'ct1@lumiclinic.co.kr']);
  assert.deepEqual(p1.lists.crmAccess.add, ['ct1@lumiclinic.co.kr']);
});

test('비밀번호 검증 · 스크립트에 기본 비밀번호·관리자 목록 쓰기 없음', () => {
  assert.equal(RA.validatePassword('abc', 'nurse@lumiclinic.co.kr'), 'TOO_SHORT');
  assert.equal(RA.validatePassword('ab cdef', 'x@y'), 'HAS_SPACE');
  assert.equal(RA.validatePassword('nurse', 'nurse@lumiclinic.co.kr'), 'TOO_SHORT');
  assert.equal(RA.validatePassword('dr1@lumiclinic.co.kr', 'dr1@lumiclinic.co.kr'), 'SAME_AS_EMAIL');
  assert.equal(RA.validatePassword('Xy7!kq2p', 'dr1@lumiclinic.co.kr'), '');
  const src = readFileSync(new URL('scripts/provision-role-accounts.mjs', root), 'utf8');
  assert.match(src, /WRITE_LISTS = \['staff', 'crmAccess'\]/);
  assert.doesNotMatch(src, /doc\(['"](bizAdmins|adminHigh|dailySales|snsAccess)['"]\)/);
  assert.doesNotMatch(src, /password\s*[:=]\s*['"][^'"]+['"]/);
  assert.doesNotMatch(src, /console\.log\([^)]*password/);
});

test('staff.html 연결 마커', () => {
  const html = readFileSync(new URL('staff.html', root), 'utf8');
  assert.match(html, /<script src="role-accounts\.js\?v=\d+[a-z]"><\/script>/);
  assert.match(html, /RoleAccounts\.sharedUser\(email, SHARED_ACCOUNT_ID\)/);
  assert.match(html, /RoleAccounts\.isBlockedView\(currentUser\.email, view, \{canDailySales: \(typeof _dsCanSeeSales==='function'\) && _dsCanSeeSales\(\)\}\)/);
  assert.match(html, /RoleAccounts\.chartVisible\(currentUser\.email\)/);
});

// ── 12/24 상담 차트 3창 전체 편집 개방 ──
function staffFn(name) {
  const src = readFileSync(new URL('staff.html', root), 'utf8');
  const i = src.indexOf('function ' + name + '(');
  assert.ok(i > 0, name);
  let d = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}' && --d === 0) return src.slice(i, k + 1); }
}
function chartHelpers(ctx) {
  const body = [staffFn('_chartMyRole'), staffFn('_chartCanEdit'), staffFn('_chartDefaultTab')].join('\n');
  return new Function('isAdminHigh', 'currentUser', body + '; return {_chartMyRole, _chartCanEdit, _chartDefaultTab};')(ctx.isAdminHigh, ctx.currentUser);
}

test('staff.html _chartCanEdit — 공용계정 5종·직원·관리자 모두 세 창 편집, 기본 창은 그대로', () => {
  const exp = { desk: 'doctor', nurse: 'staff', skin: 'staff', dr1: 'doctor', ct1: 'consult' };
  for (const [k, tab] of Object.entries(exp)) {
    const h = chartHelpers({ isAdminHigh: false, currentUser: RA.sharedUser(k + '@lumiclinic.co.kr') });
    assert.deepEqual(['doctor', 'consult', 'staff'].map(h._chartCanEdit), [true, true, true], k);
    assert.equal(h._chartDefaultTab(), tab, k);
  }
  // 개인계정(employees.chartRole) · 관리자(adminHigh → multi)
  for (const [role, tab] of [['doctor', 'doctor'], ['consultant', 'consult'], ['staff', 'staff'], ['', 'doctor']]) {
    const h = chartHelpers({ isAdminHigh: false, currentUser: { id: 'e1', name: '직원', role: 'staff', chartRole: role } });
    assert.deepEqual(['doctor', 'consult', 'staff'].map(h._chartCanEdit), [true, true, true], role);
    assert.equal(h._chartDefaultTab(), tab);
  }
  const adm = chartHelpers({ isAdminHigh: true, currentUser: { chartRole: 'staff' } });
  assert.equal(adm._chartMyRole(), 'multi');
  assert.deepEqual(['doctor', 'consult', 'staff'].map(adm._chartCanEdit), [true, true, true]);
});

test('민감 메뉴 차단 유지 — BLOCKED_VIEWS·FORBIDDEN_LISTS·권한 목록 쓰기 규칙·staff.html 연결', () => {
  assert.deepEqual(RA.BLOCKED_VIEWS, ['staffAdmin', 'stockAlerts', 'erpDashboard', 'sns', 'dailySales']);
  assert.deepEqual(RA.FORBIDDEN_LISTS, ['bizAdmins', 'adminHigh', 'dailySales', 'snsAccess']);
  const html = readFileSync(new URL('staff.html', root), 'utf8');
  assert.match(html, /role-accounts\.js\?v=20261224c/);
  assert.match(html, /RoleAccounts\.sharedUser/);
  assert.match(html, /RoleAccounts\.isBlockedView/);
  assert.match(html, /RoleAccounts\.chartVisible/);
  const rules = readFileSync(new URL('firestore.rules', root), 'utf8');
  for (const l of ['bizAdmins', 'adminHigh', 'snsAccess', 'dailySales', 'crmAccess']) assert.ok(rules.includes(l), l);
});

// ── 12/24 17:53 💵 매출 결산 스위치 ON 인 업무용 공용계정은 dailySales 통과 ──
test('매출 결산 스위치 ON → dailySales 만 통과, 다른 관리자 화면 4종은 계속 차단', () => {
  // 스위치 ON desk@ → 통과
  assert.equal(RA.isBlockedView('desk@lumiclinic.co.kr', 'dailySales', { canDailySales: true }), false);
  assert.equal(RA.isBlockedView('DESK@lumiclinic.co.kr', 'dailySales', { canDailySales: true }), false);
  // 스위치 OFF desk@·nurse@·skin@·dr1@·ct1@ → 차단
  for (const k of ['desk', 'nurse', 'skin', 'dr1', 'ct1']) {
    assert.equal(RA.isBlockedView(`${k}@lumiclinic.co.kr`, 'dailySales'), true, k);
    assert.equal(RA.isBlockedView(`${k}@lumiclinic.co.kr`, 'dailySales', {}), true, k);
    assert.equal(RA.isBlockedView(`${k}@lumiclinic.co.kr`, 'dailySales', { canDailySales: 'yes' }), true, k); // true 만 인정
  }
  // 스위치 ON 이어도 다른 관리자 화면은 그대로 차단
  for (const v of ['staffAdmin', 'stockAlerts', 'erpDashboard', 'sns'])
    for (const k of ['desk', 'nurse', 'skin', 'dr1', 'ct1'])
      assert.equal(RA.isBlockedView(`${k}@lumiclinic.co.kr`, v, { canDailySales: true }), true, k + ' ' + v);
  // 역할 계정 아님(대표원장·staff@) → 예전처럼 가드 대상 아님
  assert.equal(RA.isBlockedView('ceo@lumiclinic.co.kr', 'dailySales'), false);
  assert.equal(RA.isBlockedView('staff@lumiclinic.co.kr', 'dailySales'), false);
});

test('staff.html showTop 가드 — _dsCanSeeSales() 결과를 넘겨 스위치 ON 계정만 매출 결산 진입', () => {
  const src = readFileSync(new URL('staff.html', root), 'utf8');
  const i = src.indexOf('RoleAccounts.isBlockedView(currentUser.email, view,');
  assert.ok(i > 0);
  const line = src.slice(src.lastIndexOf('if(', i), src.indexOf('}', src.indexOf('{', i + 60)) + 1);
  const run = (email, canDS) => {
    let home = 0;
    const fn = new Function('window', 'currentUser', 'RoleAccounts', '_dsCanSeeSales', 'showTopHome', 'console', 'view',
      line + '; return true;');
    const r = fn({ RoleAccounts: RA }, { email }, RA, () => canDS, () => { home++; }, { warn() {} }, 'dailySales');
    return { passed: r === true, home };
  };
  assert.deepEqual(run('desk@lumiclinic.co.kr', true), { passed: true, home: 0 });
  assert.deepEqual(run('desk@lumiclinic.co.kr', false), { passed: false, home: 1 });
  assert.deepEqual(run('nurse@lumiclinic.co.kr', false), { passed: false, home: 1 });
  assert.deepEqual(run('dr1@lumiclinic.co.kr', false), { passed: false, home: 1 });
  // _dsCanSeeSales 는 isBizAdmin·isAdminHigh·canDailySales(settings/dailySales) 판정
  assert.match(src, /function _dsCanSeeSales\(\)\{ return !!\(isBizAdmin\|\|isAdminHigh\|\|canDailySales\); \}/);
});
