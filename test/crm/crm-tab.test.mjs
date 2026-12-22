/**
 * crm-tab.js 단위 테스트 — 통합앱 💬 상담 CRM(lumi-crm 임베드)
 *   실행: node --test test/
 *   확인: 토큰을 보낼 출처 제한 · 우리 iframe 이 보낸 요청에만 응답 · 노출 대상(개인계정·관리자)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { lib } = require('../../crm-tab.js');

test('허용 출처만 통과 (토큰 유출 방지)', () => {
  assert.equal(lib.normalizeOrigin('https://crm.lumiclinic.co.kr/'), 'https://crm.lumiclinic.co.kr');
  assert.equal(lib.normalizeOrigin('https://lumi-crm.vercel.app'), 'https://lumi-crm.vercel.app');
  assert.equal(lib.normalizeOrigin('https://lumi-crm-abc123-du.a.run.app'), 'https://lumi-crm-abc123-du.a.run.app');
  assert.equal(lib.normalizeOrigin('http://localhost:3000'), 'http://localhost:3000');
  for (const bad of ['https://evil.com', 'https://lumiclinic.co.kr.evil.com', 'http://crm.lumiclinic.co.kr', 'https://crm.lumiclinic.co.kr/inquiries', 'javascript:alert(1)', '', null, 'https://evil.vercel.app']) {
    assert.equal(lib.normalizeOrigin(bad), '', String(bad));
  }
});

test('출처 결정: 덮어쓰기(허용 형태) > 기본값, 둘 다 없으면 빈 값(버튼 숨김)', () => {
  assert.equal(lib.resolveOrigin('', ''), '');
  assert.equal(lib.resolveOrigin('https://crm.lumiclinic.co.kr', ''), 'https://crm.lumiclinic.co.kr');
  assert.equal(lib.resolveOrigin('https://crm.lumiclinic.co.kr', 'http://localhost:3000'), 'http://localhost:3000');
  assert.equal(lib.resolveOrigin('https://crm.lumiclinic.co.kr', 'https://evil.com'), 'https://crm.lumiclinic.co.kr');
});

test('iframe 주소', () => {
  assert.equal(lib.frameUrl('https://crm.lumiclinic.co.kr', 'inquiries'), 'https://crm.lumiclinic.co.kr/inquiries?embed=1');
  assert.equal(lib.frameUrl('https://crm.lumiclinic.co.kr', 'inbox'), 'https://crm.lumiclinic.co.kr/?embed=1');
  assert.equal(lib.frameUrl('https://crm.lumiclinic.co.kr', 'zzz'), 'https://crm.lumiclinic.co.kr/inquiries?embed=1');
  assert.equal(lib.frameUrl('', 'inbox'), '');
});

test('토큰 응답 조건: 출처·발신 창·메시지 타입 모두 일치', () => {
  const frame = {}, other = {};
  const O = 'https://crm.lumiclinic.co.kr';
  const ok = { origin: O, source: frame, data: { type: 'lumi-crm:need-token' } };
  assert.equal(lib.shouldAnswer(ok, O, frame), true);
  assert.equal(lib.shouldAnswer({ ...ok, origin: 'https://evil.com' }, O, frame), false);
  assert.equal(lib.shouldAnswer({ ...ok, source: other }, O, frame), false);
  assert.equal(lib.shouldAnswer({ ...ok, data: { type: 'x' } }, O, frame), false);
  assert.equal(lib.shouldAnswer(ok, '', frame), false);
  assert.equal(lib.shouldAnswer(ok, O, null), false);
});

test('노출 대상 = 관리자 ∥ crmAccess (12/22 — 일반 직원 개인계정은 숨김)', () => {
  assert.equal(lib.canSee({ role: 'employee' }, false, false), false);
  assert.equal(lib.canSee({ role: 'nurse' }, false, false, false), false);
  assert.equal(lib.canSee({ role: 'doctor' }, true, false), true);    // 관리자 개인계정은 그대로
  assert.equal(lib.canSee({ role: 'employee' }, false, true), true);
  assert.equal(lib.canSee({ role: 'employee' }, false, false, true), true);
  assert.equal(lib.canSee({ role: 'shared' }, false, false), false);
  assert.equal(lib.canSee({ role: 'shared' }, true, false), true);
  assert.equal(lib.canSee({ role: 'shared' }, false, true), true);
  assert.equal(lib.canSee(null, true, true), false);
  // ⚙ 관리자 설정 › 💬 상담 CRM 권한(settings/crmAccess)으로 켠 공용계정
  assert.equal(lib.canSee({ role: 'shared' }, false, false, true), true);
  assert.equal(lib.canSee({ role: 'shared' }, false, false, false), false);
  assert.equal(lib.canSee(null, false, false, true), false);
});

test('배지 메시지: 출처·발신 창·타입·숫자 모두 맞아야 적용', () => {
  const frame = {}, other = {};
  const O = 'https://crm.lumiclinic.co.kr';
  const ok = { origin: O, source: frame, data: { type: 'lumi-crm:badge', count: 3 } };
  assert.deepEqual(lib.parseBadgeMessage(ok, O, frame), { ok: true, count: 3 });
  assert.deepEqual(lib.parseBadgeMessage({ ...ok, data: { type: 'lumi-crm:badge', count: 0 } }, O, frame), { ok: true, count: 0 });
  assert.deepEqual(lib.parseBadgeMessage({ ...ok, data: { type: 'lumi-crm:badge', count: 2.7 } }, O, frame), { ok: true, count: 2 });
  // 다른 출처 · 다른 창 · 출처 미설정 · iframe 없음
  assert.equal(lib.parseBadgeMessage({ ...ok, origin: 'https://evil.com' }, O, frame), null);
  assert.equal(lib.parseBadgeMessage({ ...ok, source: other }, O, frame), null);
  assert.equal(lib.parseBadgeMessage(ok, '', frame), null);
  assert.equal(lib.parseBadgeMessage(ok, O, null), null);
  // 음수 · NaN · Infinity · 문자열 · 없음
  for (const count of [-1, NaN, Infinity, '3', null, undefined, {}]) {
    assert.equal(lib.parseBadgeMessage({ ...ok, data: { type: 'lumi-crm:badge', count } }, O, frame), null, String(count));
  }
  // 타입 불일치 (토큰 요청은 배지가 아님)
  assert.equal(lib.parseBadgeMessage({ ...ok, data: { type: 'lumi-crm:need-token', count: 3 } }, O, frame), null);
  assert.equal(lib.parseBadgeMessage({ ...ok, data: null }, O, frame), null);
  assert.equal(lib.parseBadgeMessage(null, O, frame), null);
});

test('배지 숫자 정규화 (저장값·푸시 문자열)', () => {
  assert.equal(lib.normalizeBadgeCount('5'), 5);
  assert.equal(lib.normalizeBadgeCount(0), 0);
  assert.equal(lib.normalizeBadgeCount('0'), 0);
  assert.equal(lib.normalizeBadgeCount(4.9), 4);
  for (const bad of ['', null, undefined, 'abc', -2, NaN, Infinity]) assert.equal(lib.normalizeBadgeCount(bad), null, String(bad));
});

test('CrmTab.reset 노출 (로그아웃·계정 전환 시 iframe 세션 초기화)', () => {
  const mod = require('../../crm-tab.js');
  assert.equal(typeof mod.reset, 'function');
  assert.equal(typeof mod.open, 'function');
});
