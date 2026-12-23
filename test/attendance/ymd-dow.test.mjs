// 📅 근태·연차 날짜 옆 요일 표시 + ceo@(bizAdmins) STAFF 관리 제한 개방 (2026-12-23)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ymdWithDow, dowOf } = require('../../ymd-dow.js');
const html = readFileSync(new URL('../../staff.html', import.meta.url), 'utf8');

test('캡처 날짜 요일', () => {
  assert.equal(ymdWithDow('2026-12-21'), '2026-12-21(월)');
  assert.equal(ymdWithDow('2026-12-19'), '2026-12-19(토)');
  assert.equal(ymdWithDow('2026-12-18'), '2026-12-18(금)');
  assert.equal(ymdWithDow('2026-12-23'), '2026-12-23(수)');
});
test('월·연 경계 · 윤년', () => {
  assert.equal(ymdWithDow('2026-11-30'), '2026-11-30(월)');
  assert.equal(ymdWithDow('2026-12-01'), '2026-12-01(화)');
  assert.equal(ymdWithDow('2026-12-31'), '2026-12-31(목)');
  assert.equal(ymdWithDow('2027-01-01'), '2027-01-01(금)');
  assert.equal(ymdWithDow('2028-02-29'), '2028-02-29(화)');
});
test('빈 값·다른 형식은 원문 그대로', () => {
  assert.equal(ymdWithDow(''), '');
  assert.equal(ymdWithDow(null), '');
  assert.equal(ymdWithDow(undefined), '');
  assert.equal(ymdWithDow('2026-12'), '2026-12');
  assert.equal(ymdWithDow('2026/12/21'), '2026/12/21');
  assert.equal(ymdWithDow('2026-02-30'), '2026-02-30');
  assert.equal(dowOf('abc'), '');
});
test('타임존과 무관 (UTC 파싱 안 씀)', () => {
  const prev = process.env.TZ;
  for (const tz of ['UTC', 'America/Los_Angeles', 'Asia/Seoul']) {
    process.env.TZ = tz;
    assert.equal(ymdWithDow('2026-12-21'), '2026-12-21(월)', tz);
  }
  process.env.TZ = prev;
});
test('staff.html — 근태·연차 날짜에 요일 · 스크립트 태그', () => {
  assert.match(html, /<script src="ymd-dow\.js\?v=\d+\w*"><\/script>/);
  assert.equal((html.match(/_esc\(_ymdWithDow\(a\.date\|\|''\)\)/g) || []).length, 2);
  assert.match(html, /const dateLabel=dates\.length===1\?_ymdWithDow\(dates\[0\]\)/);
});
test('staff.html — STAFF 관리 bizAdmins 제한 개방', () => {
  assert.match(html, /STAFF_LIMITED_TABS=\['pending','attendance'\]/);
  assert.match(html, /function _canStaffApprove\(\)\{ return !!\(isAdminHigh\|\|isBizAdmin\); \}/);
  assert.match(html, /staffBtn\.style\.display=_canStaffApprove\(\)\?'flex':'none'/);
  assert.match(html, /if\(!_canStaffApprove\(\)\)\{ alert\('관리자 권한이 필요합니다/);
  assert.doesNotMatch(html, /if\(!isAdminHigh\)\{ alert\('대표원장급 권한이 필요합니다/);
  // 승인·반려 핸들러는 실제 승인자를 남긴다
  for (const fn of ['_staffApproveLeave', '_staffApproveCheckout', '_staffRejectCheckout', '_staffApproveCheckin', '_staffRejectCheckin']) {
    const i = html.indexOf('async function ' + fn + '(');
    const body = html.slice(i, html.indexOf('\n        }\n', i));
    assert.match(body, /_staffApproverName\(/, fn);
  }
});
test('_staffTabAllowed 판정', () => {
  const i = html.indexOf("const STAFF_LIMITED_TABS=");
  const src = html.slice(i, html.indexOf('function _staffApproverName', i));
  const mk = (high, biz) => new Function('isAdminHigh', 'isBizAdmin', src + 'return {_canStaffApprove,_staffAdminLimited,_staffTabAllowed};')(high, biz);
  const ceo = mk(false, true), high = mk(true, false), staff = mk(false, false);
  assert.equal(ceo._canStaffApprove(), true);
  assert.equal(ceo._staffTabAllowed('pending'), true);
  assert.equal(ceo._staffTabAllowed('attendance'), true);
  for (const t of ['calendar', 'ot', 'payroll', 'revenue', 'employees', 'closing']) assert.equal(ceo._staffTabAllowed(t), false, t);
  assert.equal(high._staffTabAllowed('payroll'), true);
  assert.equal(staff._canStaffApprove(), false);
  assert.equal(staff._staffTabAllowed('pending'), false);
});
