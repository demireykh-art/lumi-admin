// 🩺 desk@ 개방 (원장님 12/23 #26395) — _chartVisibleNow: 개인계정·관리자·crmAccess 공용계정만 상담 차트·차팅·설문을 본다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../../staff.html', import.meta.url), 'utf8');
const src = html.match(/function _chartVisibleNow\(\)\{[^\n]*\}/)[0];
const make = (ctx) => new Function('ctx', `let {currentUser,isBizAdmin,isAdminHigh,canCrm}=ctx; ${src}; return _chartVisibleNow();`)(ctx);
const base = { isBizAdmin: false, isAdminHigh: false, canCrm: false };

test('crmAccess 켠 공용계정(desk@)은 열린다', () => {
  assert.equal(make({ ...base, currentUser: { role: 'shared', email: 'desk@lumiclinic.co.kr' }, canCrm: true }), true);
});
test('crmAccess 없는 공용계정(staff@)은 계속 숨김', () => {
  assert.equal(make({ ...base, currentUser: { role: 'shared', email: 'staff@lumiclinic.co.kr' } }), false);
});
test('관리자 공용계정·개인계정은 예전처럼 열림, 로그아웃은 숨김', () => {
  assert.equal(make({ ...base, currentUser: { role: 'shared' }, isBizAdmin: true }), true);
  assert.equal(make({ ...base, currentUser: { role: 'shared' }, isAdminHigh: true }), true);
  assert.equal(make({ ...base, currentUser: { role: 'staff' } }), true);
  assert.equal(make({ ...base, currentUser: null }), false);
});
test('홈 행 3개와 ?open=consult 가 같은 판정을 쓴다', () => {
  assert.ok(html.includes('const _chartVisible=_chartVisibleNow();'));
  assert.ok(html.includes('const chartOk=_chartVisibleNow() && _consultAllowed();'));
  assert.ok(!html.includes("((currentUser.role!=='shared') || isBizAdmin || isAdminHigh) && _consultAllowed()"));
});
