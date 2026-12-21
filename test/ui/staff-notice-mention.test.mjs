// 📢 공지 직원 @멘션 (2026-12-22) — notice-mention-lib.js 순수 로직 + staff.html 마커
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const L = require(join(ROOT, 'notice-mention-lib.js'));
const html = readFileSync(join(ROOT, 'staff.html'), 'utf8');
const rules = readFileSync(join(ROOT, 'firestore.rules'), 'utf8');

const EMPS = [
  { id: 'e1', name: '김리윤', role: '실장', email: 'Riyun@Lumi.kr' },
  { id: 'e2', name: '김민정', role: '원장', email: 'minjeong@lumi.kr' },
  { id: 'e3', name: '박간호', role: '간호사' },                         // 이메일 없음 → id
  { id: 'e4', name: '퇴사자', status: 'inactive', email: 'out@lumi.kr' },
  { id: 'e5', name: '테스트', isTestAccount: true, email: 't@lumi.kr' },
  { id: 'e6', name: '유경훈', role: '대표원장', status: 'inactive', email: 'yoo@lumi.kr' },
];
const DIR = L.buildDirectory(EMPS, ['YOO@lumi.kr', 'nobody@lumi.kr']);
const NAMES = L.namesOf(DIR);

test('디렉터리: 재직자 + 관리자 이메일(employees 에서 이름 보완), 퇴사·테스트 제외, key=소문자 이메일|id', () => {
  const keys = Object.fromEntries(DIR.map((d) => [d.name, d.key]));
  assert.equal(keys['김리윤'], 'riyun@lumi.kr');
  assert.equal(keys['박간호'], 'e3');
  assert.equal(keys['유경훈'], 'yoo@lumi.kr');
  assert.ok(!('퇴사자' in keys) && !('테스트' in keys));
  assert.equal(DIR.length, 4);
  assert.deepEqual(L.buildDirectory(null, null), []);
});

test('하이라이트: 아는 이름만 배지, @아야노·이메일·x@y 는 일반 텍스트', () => {
  const h = L.bodyHtml('확인 @김리윤 님, @아야노 a@b.com x@김민정', NAMES);
  assert.ok(h.includes('<span class="notice-mention">@김리윤</span>'));
  assert.ok(h.includes('@아야노'));
  assert.ok(!h.includes('notice-mention">@아야노'));
  assert.ok(h.includes('a@b.com'));
  assert.ok(!h.includes('notice-mention">@김민정'));   // x@김민정 — 앞 글자에 붙음
  assert.equal(L.bodyHtml('(@김민정)', NAMES), '(<span class="notice-mention">@김민정</span>)');
  assert.ok(L.bodyHtml('@김리윤님 확인', NAMES).startsWith('<span class="notice-mention">@김리윤</span>님'));
  assert.ok(L.bodyHtml('x', NAMES, null, { done: true }) === 'x');
  assert.ok(L.bodyHtml('@김리윤', NAMES, null, { done: true }).includes('notice-mention is-done'));
});

test('미리보기에서 잘린 @김리… 는 배지가 아니다', () => {
  assert.ok(!L.bodyHtml('공지 @김리…', NAMES).includes('notice-mention'));
});

test('XSS: HTML 은 이스케이프되어 태그로 들어가지 않는다', () => {
  const h = L.bodyHtml('<img src=x onerror=alert(1)> @김리윤 "q"', NAMES);
  assert.ok(!h.includes('<img'));
  assert.ok(h.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(h.includes('&quot;q&quot;'));
  assert.ok(h.includes('<span class="notice-mention">@김리윤</span>'));
});

test('하위 호환: mentions 없는 문서 → 판정 false, 오류 없음', () => {
  const old = { date: '2026-12-22', text: '김민정 원장님 · 김리윤 실장님 확인 부탁드립니다.', done: false, createdAt: 'x', createdBy: 'y' };
  const me = { email: 'riyun@lumi.kr', id: 'e1', name: '김리윤' };
  assert.equal(L.isMentionedTo(old, me), false);
  assert.deepEqual(L.mentionsOf(old), []);
  assert.deepEqual(L.mentionsOf({ mentions: 'oops' }), []);
  assert.equal(L.countMyOpenMentions([old, null, {}], me), 0);
});

test('판정: 이메일(대소문자 무시)·id·본문 @내이름, done·공용계정 제외', () => {
  const me = { email: 'Riyun@lumi.kr', id: 'e1', name: '김리윤' };
  const a = { text: '확인', mentions: ['riyun@lumi.kr'], done: false };
  assert.equal(L.countMyOpenMentions([a], me), 1);
  assert.equal(L.countMyOpenMentions([{ ...a, done: true }], me), 0);
  assert.equal(L.isMentionedTo({ ...a, done: true }, me), true);   // 필터(완료 포함)용
  assert.equal(L.isMentionedTo(a, { ...me, shared: true }), false);
  assert.equal(L.isMentionedTo({ text: '확인', mentions: ['e3'] }, { id: 'e3', name: '박간호' }), true);
  assert.equal(L.isMentionedTo({ text: '@김리윤 확인' }, me), true);
  assert.equal(L.isMentionedTo({ text: 'mail@김리윤' }, me), false);
});

test('저장 재계산: 본문 기준, 지우면 빠지고 중복은 1개', () => {
  assert.deepEqual(L.computeMentions('@김리윤 @김리윤 @박간호 @아야노', DIR), ['riyun@lumi.kr', 'e3']);
  const t = L.removeMention('@김리윤 @박간호 확인', '김리윤', NAMES);
  assert.equal(t, '@박간호 확인');
  assert.deepEqual(L.computeMentions(t, DIR), ['e3']);
  assert.deepEqual(L.computeMentions('', []), []);
});

test('칩 삽입·자동완성', () => {
  assert.deepEqual(L.insertMention('확인', 2, '김리윤'), { text: '확인 @김리윤 ', cursor: 8 });
  assert.deepEqual(L.insertMention('', 0, '김리윤'), { text: '@김리윤 ', cursor: 5 });
  assert.deepEqual(L.autocompleteQuery('확인 @김', 5), { start: 3, query: '김' });
  assert.equal(L.autocompleteQuery('a@b', 3), null);
  assert.equal(L.autocompleteQuery('@김 리', 4), null);
  const c = L.filterCandidates(DIR, '민', 8);
  assert.deepEqual(c.map((d) => d.name), ['김민정']);
  assert.equal(L.filterCandidates(DIR, '', 2).length, 2);
  assert.deepEqual(L.applyCandidate('확인 @김 끝', 3, 5, '김민정'), { text: '확인 @김민정 끝', cursor: 8 });
});

test('staff.html 마커: 배지 2곳·필터 칩·mentions 저장·칩·자동완성·수정 모달·스크립트 태그', () => {
  for (const m of [
    'id="topHomeNoticeMentionBadge"', 'id="attHomeNoticeMentionBadge"',
    'id="noticeMentionFilter"', "setNoticeMentionFilter('mine')", 'id="noticeMentionChips"', 'id="noticeMentionAc"',
    "_nmOnInput('add')", "_nmAcKey(event,'add')", 'function _nmToggleChip(', 'function _renderHomeNoticeMentionBadges(',
    'mentions:_noticeMentionsFor(text)', 'mentions:_noticeMentionsFor(t)', 'function saveNoticeEdit(',
    'id="noticeEditChips"', '<script src="notice-mention-lib.js?v=',
    '${_noticeBodyHtml(bodyText, done)}',
  ]) assert.ok(html.includes(m), m);
  assert.ok(!html.includes('${_esc(bodyText)}'));
  assert.ok(!/async function editNotice[\s\S]{0,200}prompt\(/.test(html));
  assert.match(rules, /match \/notices\/\{id\}\s+\{ allow read, write: if signedIn\(\); \}/);
});
