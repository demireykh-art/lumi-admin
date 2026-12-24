// 📢 공지 목록 접이식 아코디언 (2026-12-24 · 베가스 UI B 묶음 P1-3) — notice-accordion-lib.js 순수 로직 + staff.html 렌더 하네스
//   예시는 전부 가명(김직원·홍길동).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const L = require(join(ROOT, 'notice-accordion-lib.js'));
const NL = require(join(ROOT, 'notice-mention-lib.js'));
const html = readFileSync(join(ROOT, 'staff.html'), 'utf8');

const DIR = [{ name: '김직원', role: 'manager' }, { name: '박가명', role: '간호사' }];

test('메타: 공지 날짜(요일) + 작성 시각(KST) · 직책+이름 · 작성일이 다르면 "작성 MM.DD HH:MM"', () => {
  assert.equal(L.fmtYmdDow('2026-09-08'), '2026.09.08(화)');
  assert.equal(L.fmtYmdDow('bad'), 'bad');
  assert.equal(L.metaLine({ date: '2026-09-08', createdAt: '2026-09-08T00:30:00.000Z', createdBy: '김직원' }, DIR), '2026.09.08(화) 09:30 · 실장 김직원');
  assert.equal(L.metaLine({ date: '2026-09-10', createdAt: '2026-09-08T05:10:00.000Z', createdBy: '박가명' }, DIR), '2026.09.10(목) · 작성 09.08 14:10 · 간호사 박가명');
  assert.equal(L.metaLine({ date: '2026-09-08', createdBy: '대표원장' }, DIR), '2026.09.08(화) · 대표원장', '목록에 없는 작성자 = 이름만');
  assert.equal(L.authorLabel('실장 김직원', [{ name: '실장 김직원', role: '실장' }]), '실장 김직원', '이름에 직책이 이미 있으면 중복하지 않음');
  assert.equal(L.metaLine({ date: '2026-09-08' }, []), '2026.09.08(화)');
});

test('본문 나누기: 제목 = 첫 줄 · 일시/장소/대상 라벨 줄 추출(일정·위치 동의어) · 나머지 본문', () => {
  const s = L.splitNotice('\n  연말 회식 안내 @김직원\n일시: 12/30(화) 19:00\n- 위치：강남 OO식당\n대상: 전 직원\n\n늦지 마세요\n');
  assert.equal(s.title, '연말 회식 안내 @김직원');
  assert.deepEqual(s.info, { 일시: '12/30(화) 19:00', 장소: '강남 OO식당', 대상: '전 직원' });
  assert.equal(s.rest, '늦지 마세요');
  assert.deepEqual(L.splitNotice('한 줄 공지'), { title: '한 줄 공지', info: {}, rest: '' });
  assert.equal(L.splitNotice('일시: 내일').title, '일시: 내일', '라벨 줄만 있으면 원문을 제목으로');
  assert.equal(L.splitNotice(null).title, '');
});

test('라벨-값 행: 값이 있는 것만 · 일시 없으면 공지 날짜 · 대상 없으면 @멘션 이름', () => {
  assert.deepEqual(L.infoRows({ date: '2026-09-08', text: '소독 점검\n장소: 시술실1' }, ['박가명', '김직원']),
    [{ label: '일시', value: '2026.09.08(화)' }, { label: '장소', value: '시술실1' }, { label: '대상', value: '@박가명, @김직원' }]);
  assert.deepEqual(L.infoRows({ date: '2026-09-08', text: '그냥 공지' }, []), [{ label: '일시', value: '2026.09.08(화)' }]);
  assert.deepEqual(L.infoRows({ date: '2026-09-08', text: 'x\n대상: 데스크' }, ['김직원']).map((r) => r.value), ['2026.09.08(화)', '데스크']);
});

test('펼침 상태: 누른 적 없으면 첫 항목만 펼침 · 토글은 입력 불변', () => {
  assert.equal(L.isOpen('a', 0, {}), true);
  assert.equal(L.isOpen('b', 1, {}), false);
  const s1 = L.toggle({}, 'a', 0);
  assert.deepEqual(s1, { a: false });
  const s2 = L.toggle(s1, 'b', 1);
  assert.deepEqual(s2, { a: false, b: true });
  assert.deepEqual(s1, { a: false }, '입력 불변');
  assert.equal(L.isOpen('a', 0, s2), false);
});

// ── staff.html 실제 함수를 잘라 실행하는 하네스 ──────────────
function sliceFn(name) {
  const start = html.indexOf('        function ' + name + '(');
  assert.ok(start > 0, '함수 없음: ' + name);
  const next = html.indexOf('\n        function ', start + 10);
  return html.slice(start, next);
}
function harness(notices) {
  const els = { noticeList: { innerHTML: '' }, noticeSearch: { value: '' }, noticeFilter: { value: 'all' } };
  const ctx = {
    window: {}, document: { getElementById: (id) => els[id] || null }, console,
  };
  ctx.window.NoticeAccLib = L; ctx.window.NoticeLib = NL;
  ctx.NoticeAccLib = L; ctx.NoticeLib = NL;
  ctx.window.NoticeImages = { gridHtml: (id, imgs) => `<div class="nimg-grid" data-n="${imgs.length}"></div>` };
  ctx.NoticeImages = ctx.window.NoticeImages;
  vm.createContext(ctx);
  const src = [
    'let _noticeMentionFilter="all"; let _noticeDir=' + JSON.stringify(DIR) + ';',
    'const _esc=s=>String(s==null?"":s).replace(/[&<>"\']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","\'":"&#39;"}[c]));',
    'function _todayYmd(){ return "2026-09-08"; } function _weekStartYmd(){return "2026-09-07";} function _weekEndYmd(){return "2026-09-13";}',
    'function isSharedAccount(){ return false; } function _renderNoticeMentionFilter(){} function _noticeMentionsMe(){ return false; }',
    'let __N=' + JSON.stringify(notices) + '; function _loadNotices(){ return __N; }',
    'function _noticeRowHtml(){ return "<OLD>"; }',
    sliceFn('_noticeNames'), sliceFn('_noticeBodyHtml'), sliceFn('_noticeImgsHtml'),
    sliceFn('renderNoticeList'),
  ].join('\n');
  const accStart = html.indexOf('        let _noticeAccState={};');
  const accEnd = html.indexOf('        function _noticeRowHtml(n, home){');
  vm.runInContext(src + '\n' + html.slice(accStart, accEnd), ctx);
  return { ctx, els };
}

const N = (i, o) => ({ id: 'n' + i, date: '2026-09-0' + (9 - i), text: '공지 제목 ' + i + '\n본문 ' + i, createdAt: '2026-09-01T00:00:00.000Z', createdBy: '김직원', done: false, ...o });

test('목록 렌더: 첫 항목만 펼침(이미지·라벨 행·수정/삭제) · 나머지는 메타+제목만 · 날짜 머리줄 없음', () => {
  const list = [N(1, { images: [{ url: 'u', path: 'notices/n1/a.jpg' }, { url: 'u2', path: 'notices/n1/b.jpg' }], text: '회의 @박가명\n장소: 상담실\n자세한 내용' }), N(2), N(3, { images: [{ url: 'u', path: 'p' }] })];
  const { ctx, els } = harness(list);
  ctx.renderNoticeList();
  const h = els.noticeList.innerHTML;
  assert.ok(!h.includes('<OLD>'), '예전 카드 렌더러를 쓰지 않음');
  assert.equal((h.match(/class="na-item/g) || []).length, 3);
  assert.equal((h.match(/class="na-item open/g) || []).length, 1, '첫 항목만 펼침');
  assert.equal((h.match(/class="nimg-grid"/g) || []).length, 1, '접힌 항목의 이미지는 펼쳤을 때만');
  assert.match(h, /data-n="2"/);
  assert.match(h, /<dt>장소<\/dt><dd>상담실<\/dd>/);
  assert.match(h, /<dt>대상<\/dt><dd><span class="notice-mention">@박가명<\/span><\/dd>/);
  assert.match(h, /<div class="na-title">회의 <span class="notice-mention">@박가명<\/span><\/div>/, '제목에도 @멘션 하이라이트');
  assert.match(h, /<div class="na-text">자세한 내용<\/div>/);
  assert.match(h, /editNotice\('n1'\)/); assert.match(h, /deleteNotice\('n1'\)/);
  assert.ok(!/editNotice\('n2'\)/.test(h), '접힌 항목은 수정 버튼도 접힘');
  assert.match(h, /2026\.09\.08\(화\) · 작성 09\.01 09:00 · 실장 김직원/);
  assert.match(h, /aria-expanded="true"[^>]*>▲/); assert.match(h, /aria-expanded="false"[^>]*>▼/);
  assert.match(h, /toggleNoticeDone\('n2'\)/, '접힌 항목도 완료 체크는 바로');
  assert.ok(!h.includes('border-bottom:1px solid #e5e7eb;margin-bottom:.3rem">'), '날짜 머리줄 없음');
  // 토글: 첫 항목 접고 두 번째 펼침
  ctx.toggleNoticeAcc('n1', 0); ctx.toggleNoticeAcc('n2', 1);
  const h2 = els.noticeList.innerHTML;
  assert.ok(!/editNotice\('n1'\)/.test(h2)); assert.match(h2, /editNotice\('n2'\)/);
  assert.match(h2, /<div class="na-text">본문 2<\/div>/);
});

test('staff.html 연결: 스크립트 태그(캐시 버전) · 아코디언 스타일 · 수정요청 ▼/▲ · 홈/날짜 패널은 예전 렌더러 유지', () => {
  assert.ok(html.includes('<script src="notice-accordion-lib.js?v=20261224a"></script>'));
  assert.ok(html.indexOf('<script src="notice-accordion-lib.js') > html.indexOf('<script src="notice-images.js?'), '이미지 모듈 뒤');
  assert.ok(html.includes('<script src="desk-alerts-lib.js?v=20261224a"></script>'));
  assert.ok(html.includes('<script src="consult-board-tab.js?v=20261224a"></script>'));
  for (const m of ['.na-title{', '-webkit-line-clamp:2', '.na-info{', '.na-chev{']) assert.ok(html.includes(m), m);
  assert.ok(html.includes("box.innerHTML=today.map(n=>_noticeRowHtml(n,true)).join('');"), '홈 오늘 공지는 그대로');
  assert.ok(html.includes("items.map(n=>_noticeRowHtml(n,false)).join('')"), '날짜 패널은 그대로');
  assert.match(html, /toggleRequestExpand\('\$\{id\}'\)">\$\{expanded\?'▲':'▼'\}<\/button>/);
});
