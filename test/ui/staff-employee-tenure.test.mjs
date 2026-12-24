// 👥 STAFF 관리 직원 카드 — 입사일·몇년차 표시 + 비번/수정/삭제 → ⋯ 관리 메뉴 1개 (2026-12-25 원장님 02:36)
//   staff.html 실제 소스에서 함수를 잘라 vm 으로 실행한다. 합성 가짜 데이터만 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = readFileSync(join(ROOT, 'staff.html'), 'utf8');
const coreSrc = readFileSync(join(ROOT, 'annual-leave-core.js'), 'utf8');

function slice(startSig, endSig) {
  const i = html.indexOf(startSig);
  assert.ok(i > 0, startSig);
  const j = html.indexOf(endSig, i);
  assert.ok(j > i, endSig);
  return html.slice(i, j);
}

const metaSrc = slice('function _seValidYmd(v){', '// ── 👥 직원 카드 관리 메뉴');
const menuItemsSrc = slice('function _seEmpMenuItemsHtml(emp){', 'function _seEmpMenuIsSheet(){');
const renderSrc = slice('function _renderStaffEmployees(el){', 'function _seOpenEmployeeModal(id){');

const ctx = { window: {} };
ctx.self = ctx.window;
vm.createContext(ctx);
vm.runInContext(coreSrc, ctx);
vm.runInContext('var AnnualLeaveCore = this.AnnualLeaveCore || window.AnnualLeaveCore;' + metaSrc + menuItemsSrc
  + ';this.meta=_seEmployeeTenureMeta;this.items=_seEmpMenuItemsHtml;', ctx);
const meta = (emp, today) => ctx.meta(emp, today);

test('AnnualLeaveCore 를 읽었다', () => {
  assert.equal(vm.runInContext('typeof AnnualLeaveCore.cycleIndexOf', ctx), 'function');
});

test('오늘 입사 → 1년차 · 1개월 미만', () => {
  const r = meta({ joinDate: '2026-12-25' }, '2026-12-25');
  assert.equal(r.kind, 'active'); assert.equal(r.years, 1);
  assert.equal(r.text, '입사 2026.12.25 · 1개월 미만 (1년차)');
});

test('입사 N개월 → 1년차', () => {
  const r = meta({ joinDate: '2026-05-10' }, '2026-12-25');
  assert.equal(r.years, 1); assert.equal(r.text, '입사 2026.05.10 · 7개월 (1년차)');
});

test('1주년 하루 전 → 1년차 · 1주년 당일 → 2년차', () => {
  assert.equal(meta({ joinDate: '2025-12-26' }, '2026-12-25').years, 1);
  assert.equal(meta({ joinDate: '2025-12-26' }, '2026-12-25').text, '입사 2025.12.26 · 11개월 (1년차)');
  const r = meta({ joinDate: '2025-12-25' }, '2026-12-25');
  assert.equal(r.years, 2); assert.equal(r.text, '입사 2025.12.25 · 1년 (2년차)');
});

test('3년차·4년차 경계 (cycleIndexOf+1 과 같다)', () => {
  assert.equal(meta({ joinDate: '2023-12-26' }, '2026-12-25').years, 3);
  assert.equal(meta({ joinDate: '2023-12-25' }, '2026-12-25').years, 4);
  assert.equal(meta({ joinDate: '2023-05-01' }, '2026-12-25').text, '입사 2023.05.01 · 3년 7개월 (4년차)');
  for (const [j, d] of [['2020-02-29', '2024-02-28'], ['2019-07-31', '2026-07-30'], ['2022-01-01', '2026-12-31']]) {
    const k = vm.runInContext(`AnnualLeaveCore.cycleIndexOf('${j}','${d}')`, ctx);
    assert.equal(meta({ joinDate: j }, d).years, k + 1, j + ' ' + d);
  }
});

test('2/29 입사 → 평년엔 3/1 이 기념일', () => {
  assert.equal(meta({ joinDate: '2024-02-29' }, '2025-02-28').years, 1);
  assert.equal(meta({ joinDate: '2024-02-29' }, '2025-03-01').years, 2);
  assert.equal(meta({ joinDate: '2024-02-29' }, '2028-02-29').years, 5);
});

test('입사일 미등록 · 잘못된 형식 → "입사일 미등록", NaN/undefined 없음', () => {
  for (const j of [undefined, null, '', '   ', '2026/01/01', '2026-13-01', '2026-02-30', 'abc', 20260101]) {
    const r = meta({ joinDate: j }, '2026-12-25');
    assert.equal(r.text, '입사일 미등록', String(j)); assert.equal(r.kind, 'none');
    assert.ok(!/NaN|undefined|Invalid/.test(r.text));
  }
  assert.equal(meta(null, '2026-12-25').text, '입사일 미등록');
});

test('레거시 hireDate 폴백', () => {
  assert.equal(meta({ hireDate: '2024-01-02' }, '2026-12-25').years, 3);
});

test('퇴사자 → 근무기간만, 년차 없음', () => {
  const r = meta({ joinDate: '2023-05-01', resignDate: '2025-02-28' }, '2026-12-25');
  assert.equal(r.kind, 'retired'); assert.equal(r.text, '입사 2023.05.01 ~ 퇴사 2025.02.28');
  assert.ok(!/년차/.test(r.text));
  assert.equal(meta({ joinDate: '2023-05-01', status: 'inactive' }, '2026-12-25').text, '입사 2023.05.01 · 퇴사일 미등록');
  // 퇴사일 당일까지는 재직 (다음날부터 퇴사 — _seIsRetired 와 같은 기준)
  assert.equal(meta({ joinDate: '2023-05-01', resignDate: '2026-12-25' }, '2026-12-25').kind, 'active');
});

test('미래 입사일 → 입사 예정', () => {
  const r = meta({ joinDate: '2027-01-02' }, '2026-12-25');
  assert.equal(r.kind, 'future'); assert.equal(r.text, '입사 예정 2027.01.02');
});

test('테스트 계정도 같은 규칙', () => {
  assert.equal(meta({ joinDate: '2025-12-25', isTestAccount: true }, '2026-12-25').years, 2);
});

test('관리 메뉴 항목 3개 → 기존 핸들러 호출, 로그인 없으면 비번 비활성', () => {
  const h = ctx.items({ id: "emp_1'x", email: 'fake@example.test' });
  assert.match(h, /_seCloseEmpMenu\(\);_seResetEmployeePassword\('emp_1\\'x'\)/);
  assert.match(h, /_seCloseEmpMenu\(\);_seOpenEmployeeModal\('emp_1\\'x'\)/);
  assert.match(h, /_seCloseEmpMenu\(\);_seDeleteEmployee\('emp_1\\'x'\)/);
  assert.match(h, /class="se-emp-mi danger"[^>]*>🗑️ 삭제/);
  assert.match(h, /role="separator"/);
  const n = ctx.items({ id: 'emp_2' });
  assert.ok(!/_seResetEmployeePassword/.test(n));
  assert.match(n, /disabled aria-disabled="true"/);
});

test('카드: 상시 🔑 비번·수정·삭제 버튼 없음, ⋯ 트리거 1개 + 입사 메타', () => {
  assert.ok(!/>🔑 비번</.test(renderSrc));
  assert.ok(!/>수정<\/button>/.test(renderSrc));
  assert.ok(!/>삭제<\/button>/.test(renderSrc));
  assert.ok(!/_seDeleteEmployee|_seResetEmployeePassword/.test(renderSrc), '카드에서 직접 호출하지 않음');
  assert.equal((renderSrc.match(/class="se-emp-more"/g) || []).length, 1);
  assert.match(renderSrc, /aria-haspopup="menu" aria-expanded="false" aria-label="직원 관리"/);
  assert.match(renderSrc, /_seEmployeeTenureMeta\(e,getToday\(\)\)/);
  assert.match(renderSrc, /^function _renderStaffEmployees\(el\)\{\s*_seCloseEmpMenu\(\);/);
  // 필터·직원 등록 유지
  assert.match(renderSrc, /_fbtn\('active','재직'/); assert.match(renderSrc, /_seOpenEmployeeModal\(''\)/);
});

test('렌더 하네스 — 가짜 직원 4명', () => {
  const c = {
    window: {}, getToday: () => '2026-12-25', roleLabels: { nurse: '간호사' }, _seEmpFilter: 'all',
    _esc: s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])),
    _staffAdminEmployees: [
      { id: 'a', name: '가짜A', role: 'nurse', email: 'a@example.test', joinDate: '2023-05-01' },
      { id: 'b', name: '가짜B', role: 'nurse', joinDate: '' , isTestAccount: true },
      { id: 'c', name: '가짜C', role: 'nurse', joinDate: '2022-01-01', resignDate: '2025-02-28', status: 'inactive' },
      { id: 'd', name: '가짜D', role: 'nurse', joinDate: '2027-03-01' },
    ],
  };
  vm.createContext(c);
  vm.runInContext(coreSrc, c);
  vm.runInContext('var AnnualLeaveCore=window.AnnualLeaveCore||this.AnnualLeaveCore;' + metaSrc
    + 'function _seIsRetired(e){return e.status==="inactive"||(!!e.resignDate&&getToday()>e.resignDate);}'
    + 'function _seCloseEmpMenu(){this.__closed=(this.__closed||0)+1;}' + renderSrc
    + ';var el={innerHTML:""};_renderStaffEmployees(el);this.out=el.innerHTML;', c);
  const out = c.out;
  assert.equal((out.match(/class="se-emp-more"/g) || []).length, 4);
  assert.match(out, /입사 2023\.05\.01 · 3년 7개월 \(4년차\)/);
  assert.match(out, /입사일 미등록/);
  assert.match(out, /입사 2022\.01\.01 ~ 퇴사 2025\.02\.28/);
  assert.match(out, /입사 예정 2027\.03\.01/);
  assert.ok(!/NaN|undefined/.test(out));
  assert.equal(c.__closed, 1, '렌더 시작 때 열린 메뉴 정리');
});

test('모바일 FAB 하단 여백 · 메뉴 스타일', () => {
  assert.match(html, /body\.mui-on #staffAdminBody\{padding-bottom:calc\(var\(--fab-size,54px\) \+ 24px \+ env\(safe-area-inset-bottom\)\)\}/);
  assert.match(html, /\.se-emp-more\{[^}]*min-width:40px;min-height:40px/);
  assert.match(html, /\.se-emp-menu\.sheet \.se-emp-mi\{min-height:48px/);
});
