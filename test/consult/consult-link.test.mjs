/**
 * 🩺 상담 차트 Phase 3 (2/3) — 바로 열기(?open=consult) · CRM 초안 prefill · consultClients.phone (2026-12-23)
 *   실행: node --test test/consult
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../../consult-chart-lib.js');
const NOW = Date.parse('2026-12-23T03:00:00Z');
const DAY = 86400000;

test('normalizePhone: 하이픈·공백·괄호 제거, +82 → 0, 없으면 빈 값', () => {
  assert.equal(C.normalizePhone('010-1234-5678'), '01012345678');
  assert.equal(C.normalizePhone(' 010 1234 5678 '), '01012345678');
  assert.equal(C.normalizePhone('+82 10-1234-5678'), '01012345678');
  assert.equal(C.normalizePhone('82-2-419-1900'), '024191900');
  assert.equal(C.normalizePhone('(02) 419-1900'), '024191900');
  assert.equal(C.normalizePhone(''), '');
  assert.equal(C.normalizePhone(null), '');
  assert.equal(C.normalizePhone('없음'), '');
});

test('formatPhone: 휴대폰·서울·지역·070 표시, 모르는 형태는 숫자 그대로', () => {
  assert.equal(C.formatPhone('01012345678'), '010-1234-5678');
  assert.equal(C.formatPhone('0111234567'), '011-123-4567');
  assert.equal(C.formatPhone('024191900'), '02-419-1900');
  assert.equal(C.formatPhone('0212345678'), '02-1234-5678');
  assert.equal(C.formatPhone('07052776355'), '070-5277-6355');
  assert.equal(C.formatPhone('12345'), '12345');
  assert.equal(C.formatPhone(''), '');
});

test('isValidPhone · isPhoneQuery: 차트번호(짧은 숫자)는 전화 검색으로 보지 않는다', () => {
  assert.equal(C.isValidPhone('010-1234-5678'), true);
  assert.equal(C.isValidPhone(''), true);           // 빈 값 = 지우기
  assert.equal(C.isValidPhone('12345'), false);
  assert.equal(C.isValidPhone('1012345678'), false);
  assert.equal(C.isPhoneQuery('01012345678'), true);
  assert.equal(C.isPhoneQuery('010-1234-5678'), true);
  assert.equal(C.isPhoneQuery('02-419-1900'), true);
  assert.equal(C.isPhoneQuery('12345'), false);
  assert.equal(C.isPhoneQuery('024191900'), false);  // 하이픈 없는 지역번호는 차트번호와 헷갈려 제외
  assert.equal(C.isPhoneQuery('김하나'), false);
});

test('baseClient·addMemo: phone 없는 기존 문서는 모양 그대로, 있으면 정규화해 유지', () => {
  const ctx = { chartNo: '1', name: '김', text: 'm', id: 'x', by: 'b', now: 'n' };
  assert.equal('phone' in C.addMemo({ chartNo: '1', name: '김' }, ctx), false);
  assert.equal(C.addMemo({ chartNo: '1', name: '김', phone: '010-1234-5678' }, ctx).phone, '01012345678');
});

test('setClientPhone: 정규화 저장 · 빈 값 = null(지움) · onlyIfEmpty 는 기존 번호를 덮지 않음 · 입력 불변', () => {
  const doc = { chartNo: '12345', name: '김하나', cautions: [], memos: [{ id: 'm' }] };
  const out = C.setClientPhone(doc, '010 1234-5678', { by: '유경훈', now: 'T' });
  assert.equal(out.phone, '01012345678');
  assert.equal(out.chartNo, '12345');
  assert.deepEqual(out.memos, [{ id: 'm' }]);
  assert.equal(out.updatedBy, '유경훈');
  assert.equal('phone' in doc, false);
  assert.equal(C.setClientPhone(out, '', {}).phone, null);
  const keep = C.setClientPhone(out, '01099998888', { onlyIfEmpty: true });
  assert.equal(keep.phone, '01012345678');
  assert.equal(C.setClientPhone(null, '01099998888', { chartNo: '7', name: '이', onlyIfEmpty: true }).phone, '01099998888');
  assert.equal(C.clientDocId('12345', '김하나'), '12345');   // id 규칙은 그대로
  assert.equal(C.clientDocId('', '김하나'), 'name:김하나');
});

test('parseOpenQuery: crm · consult patient/draft · patient 우선 · 이상한 id 거부', () => {
  assert.deepEqual(C.parseOpenQuery('?open=crm'), { open: 'crm' });
  assert.deepEqual(C.parseOpenQuery('?open=consult&patient=12345'), { open: 'consult', patient: '12345', draft: '' });
  assert.deepEqual(C.parseOpenQuery('?open=consult&patient=' + encodeURIComponent('name:김하나')), { open: 'consult', patient: 'name:김하나', draft: '' });
  assert.deepEqual(C.parseOpenQuery('?open=consult&draft=naver_talk_abc-1'), { open: 'consult', patient: '', draft: 'naver_talk_abc-1' });
  assert.deepEqual(C.parseOpenQuery('?open=consult&patient=1&draft=t'), { open: 'consult', patient: '1', draft: '' });
  assert.deepEqual(C.parseOpenQuery('?open=consult&patient=a%2Fb'), { open: 'consult', patient: '', draft: '' });
  assert.deepEqual(C.parseOpenQuery('?open=consult&draft=..'), { open: 'consult', patient: '', draft: '' });
  assert.deepEqual(C.parseOpenQuery('?open=consult&draft=' + 'x'.repeat(201)), { open: 'consult', patient: '', draft: '' });
  assert.equal(C.parseOpenQuery('?open=other'), null);
  assert.equal(C.parseOpenQuery(''), null);
});

test('draftToForm: 이름·전화(정규화)·채널·요약 → 폼, 노트 초안 한 줄', () => {
  const f = C.draftToForm({ name: ' 김하나 ', phone: '010-1234-5678', channel: '네이버 톡톡', summary: '입술 포다이스 문의', createdAt: new Date(NOW - DAY) }, NOW);
  assert.deepEqual(f, {
    ok: true, name: '김하나', phone: '01012345678', phoneDisplay: '010-1234-5678', channel: '네이버 톡톡',
    summary: '입술 포다이스 문의', noteLine: '[문의 · 네이버 톡톡] 입술 포다이스 문의'
  });
});

test('draftToForm: 없음 · 7일 이상 stale · 이름/전화 둘 다 없으면 empty · createdAt 형태(Timestamp·ISO·seconds)', () => {
  assert.deepEqual(C.draftToForm(null, NOW), { ok: false, reason: 'missing' });
  assert.deepEqual(C.draftToForm({ name: '김', createdAt: new Date(NOW - 7 * DAY) }, NOW), { ok: false, reason: 'stale' });
  assert.equal(C.draftToForm({ name: '김', createdAt: new Date(NOW - 7 * DAY + 1000) }, NOW).ok, true);
  assert.equal(C.draftToForm({ name: '김', createdAt: { toMillis: () => NOW - 8 * DAY } }, NOW).reason, 'stale');
  assert.equal(C.draftToForm({ name: '김', createdAt: { seconds: (NOW - 10 * DAY) / 1000, nanoseconds: 0 } }, NOW).reason, 'stale');
  assert.equal(C.draftToForm({ name: '김', createdAt: new Date(NOW - DAY).toISOString() }, NOW).ok, true);
  assert.equal(C.draftToForm({ name: '김' }, NOW).ok, true);           // createdAt 없음 = 나이 모름 → 통과
  assert.deepEqual(C.draftToForm({ name: '이름없음', phone: '없음' }, NOW), { ok: false, reason: 'empty' });
  const onlyPhone = C.draftToForm({ name: '이름없음', phone: '+82 10 1111 2222' }, NOW);
  assert.equal(onlyPhone.name, '');
  assert.equal(onlyPhone.phone, '01011112222');
  assert.equal(C.draftToForm({ name: '김', phone: '123' }, NOW).phone, '');   // 이상한 번호는 버림
  assert.equal(C.draftToForm({ name: '김' }, NOW).noteLine, '');
  assert.equal(C.draftNoteLine('', '요약만'), '[문의] 요약만');
});

test('staff.html: ?open=consult 처리 · ?open=crm 보존 · 상담 차트 노출 조건 · 캐시 버전', () => {
  const html = readFileSync(new URL('../../staff.html', import.meta.url), 'utf-8');
  const i = html.indexOf('function _openFromQueryOnce(){');
  assert.ok(i > 0);
  const body = html.slice(i, html.indexOf('\n        }\n', i));
  assert.match(body, /v!=='crm' && v!=='consult'/);
  assert.match(body, /showTop\('crm'\)/);
  assert.match(body, /ConsultChartLib\.parseOpenQuery\(location\.search\)/);
  assert.match(body, /history\.replaceState/);
  assert.match(body, /_consultAllowed\(\)/);
  assert.match(body, /ConsultChartTab\.openFromLink\(q\)/);
  // 쿼리를 지우기 전에 파싱한다
  assert.ok(body.indexOf('parseOpenQuery') < body.indexOf('replaceState'));
  assert.match(html, /consult-chart-lib\.js\?v=20261223c/);
  assert.match(html, /consult-chart-tab\.js\?v=20261224w/);
});

test('consult-chart-tab.js: openFromLink 노출 · consultLinkDrafts 읽기만(쓰기·삭제 없음) · 연락처 입력칸', () => {
  const js = readFileSync(new URL('../../consult-chart-tab.js', import.meta.url), 'utf-8');
  assert.match(js, /openFromLink: openFromLink/);
  assert.match(js, /collection\('consultLinkDrafts'\)\.doc\(q\.draft\)\.get\(\)/);
  assert.doesNotMatch(js, /consultLinkDrafts'\)\.doc\([^)]*\)\.(set|update|delete)/);
  assert.match(js, /id="ccNewPhone"/);
  assert.match(js, /id="ccPhoneIn"/);
  assert.match(js, /where\('phone', '==', d\)/);
});

test('firestore.rules: consultLinkDrafts = signedIn()', () => {
  const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf-8');
  assert.match(rules, /match \/consultLinkDrafts\/\{threadId\}\s*\{ allow read, write: if signedIn\(\); \}/);
});
