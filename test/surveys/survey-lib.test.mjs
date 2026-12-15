/**
 * survey-lib.js 단위 테스트 — 통합앱 📝 만족도 설문 집계·검색
 *
 * 실행:  node --test test/
 *   (Node 18 이상. 외부 패키지 필요 없음 — Firestore 에뮬레이터 없이 순수 로직만 본다.
 *    규칙(권한)은 test/rules/ 의 에뮬레이터 테스트에서 본다.)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../../survey-lib.js');

const NOW = new Date(2026, 11, 15, 18, 0);            // 2026-12-15 18:00 (로컬)
const daysAgo = (n) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

const s = (id, over) => Object.assign({
    id, version: 2, satisfaction: 5, skill: 4, revisit: 'yes', createdAt: daysAgo(1)
}, over);

const SURVEYS = [
    s('a', { createdAt: daysAgo(1) }),                                  // 최근, 매칭됨
    s('b', { satisfaction: 3, skill: 2, revisit: 'no', createdAt: daysAgo(3) }),   // 최근, 미매칭
    s('c', { satisfaction: 4, skill: 5, revisit: 'maybe', createdAt: daysAgo(5) }), // 최근, 매칭됨(차트 12345)
    s('d', { createdAt: daysAgo(40) }),                                 // 30일 밖 → 평균 제외
    s('e', { version: 1, satisfaction: 1, createdAt: daysAgo(2) })      // 이전 문항 → 평균 제외
];
const LINKS = {
    a: { name: '김하나', chartNo: '11111', memo: '' },
    c: { name: '이두리', chartNo: '12345', memo: '압 조절 요청' }
};

test('30일 요약 — 평균은 version 2 응답만, 이전 문항은 개수만 센다', () => {
    const sum = L.summarize(SURVEYS, { days: 30, now: NOW, links: LINKS });
    assert.equal(sum.v2, 3, 'a·b·c');
    assert.equal(sum.v1, 1, 'e — 이전 문항');
    assert.equal(sum.count, 4, '30일 안 전체 응답 수(v2+v1)');
    assert.equal(sum.total, 5, '40일 전 d 포함 전체 보유 건수');
    assert.equal(sum.avgSatisfaction, 4, '(5+3+4)/3 = 4');
    assert.equal(sum.avgSkill, 3.7, '(4+2+5)/3 = 3.67 → 3.7');
    assert.equal(sum.yesCount, 1);
    assert.equal(sum.revisitCount, 3);
    assert.equal(sum.yesRate, 33, '1/3 = 33%');
});

test('30일 요약 — 매칭 안 된 응답 수를 따로 센다', () => {
    const sum = L.summarize(SURVEYS, { days: 30, now: NOW, links: LINKS });
    assert.equal(sum.unmatched, 3, 'b·d·e 는 surveyLinks 없음');
});

test('30일 요약 — 응답이 없으면 평균은 null (0 이 아니다)', () => {
    const sum = L.summarize([], { days: 30, now: NOW, links: {} });
    assert.equal(sum.avgSatisfaction, null);
    assert.equal(sum.avgSkill, null);
    assert.equal(sum.yesRate, null);
    assert.equal(sum.count, 0);
});

test('필터 — 전체 / 미매칭 / 매칭됨', () => {
    const ids = (mode) => L.filterSurveys(SURVEYS, LINKS, { mode }).map(x => x.id);
    assert.deepEqual(ids('all'), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(ids('unmatched'), ['b', 'd', 'e']);
    assert.deepEqual(ids('matched'), ['a', 'c']);
});

test('필터 — 기간(YYYY-MM-DD, 양끝 포함)', () => {
    // a=12-14, e=12-13, b=12-12, c=12-10, d=11-05
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { from: '2026-12-12', to: '2026-12-14' }).map(x => x.id), ['a', 'b', 'e']);
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { from: '2026-12-13' }).map(x => x.id), ['a', 'e']);
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { to: '2026-12-10' }).map(x => x.id), ['c', 'd']);
});

test('필터 — 검색 한 칸은 이름과 차트번호를 같이 찾는다(OR)', () => {
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { search: '이두리' }).map(x => x.id), ['c']);
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { search: '12345' }).map(x => x.id), ['c']);
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { search: '111' }).map(x => x.id), ['a']);
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { search: '없는사람' }).map(x => x.id), []);
    // 매칭 안 된 응답은 이름·차트번호가 없으므로 어떤 검색어에도 걸리지 않는다
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { mode: 'unmatched', search: '김' }).map(x => x.id), []);
});

test('필터 — 검색과 모드는 함께 걸린다', () => {
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { mode: 'unmatched', search: '111' }).map(x => x.id), []);
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { mode: 'matched', search: '111' }).map(x => x.id), ['a']);
});

test('필터 — 차트번호·이름 검색은 매칭 정보에서만 찾는다', () => {
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { chartNo: '12345' }).map(x => x.id), ['c']);
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { chartNo: '111' }).map(x => x.id), ['a']);
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { name: '이두리' }).map(x => x.id), ['c']);
    assert.deepEqual(L.filterSurveys(SURVEYS, LINKS, { name: '없는사람' }).map(x => x.id), []);
});

test('같은 차트번호 모아보기 — 그 차트번호 응답만', () => {
    const more = SURVEYS.concat([s('f', { createdAt: daysAgo(20) })]);
    const links = Object.assign({}, LINKS, { f: { name: '이두리', chartNo: '12345' } });
    const ids = L.byChartNo(more, links, '12345').map(x => x.id).sort();
    assert.deepEqual(ids, ['c', 'f']);
});

test('원본 응답 객체는 건드리지 않는다 (집계·필터는 읽기만)', () => {
    const before = JSON.stringify(SURVEYS);
    L.summarize(SURVEYS, { days: 30, now: NOW, links: LINKS });
    L.filterSurveys(SURVEYS, LINKS, { mode: 'matched', name: '이두리' });
    assert.equal(JSON.stringify(SURVEYS), before);
});

test('최신순 정렬 — Firestore Timestamp·Date·숫자·문자열을 모두 읽는다', () => {
    const list = [
        { id: 'old', createdAt: { seconds: daysAgo(9).getTime() / 1000 } },
        { id: 'new', createdAt: daysAgo(1) },
        { id: 'mid', createdAt: daysAgo(4).toISOString() },
        { id: 'none', createdAt: null }
    ];
    assert.deepEqual(L.sortNewest(list).map(x => x.id), ['new', 'mid', 'old', 'none']);
    assert.ok(L.asDate({ toDate: () => NOW }) instanceof Date);
    assert.equal(L.asDate('이상한 값'), null);
});

test('표시 문자열 — 시각·점수·재방문 문구', () => {
    assert.equal(L.stamp(new Date(2026, 11, 5, 9, 7)), '12.05 09:07');
    assert.equal(L.scoreText(5), '5점');
    assert.equal(L.scoreText('3'), '3점');
    assert.equal(L.scoreText(null), '-');
    assert.equal(L.revisitText('yes'), '꼭 다시 오고 싶어요');
    assert.equal(L.revisitText('???'), '-');
    assert.equal(L.ymd(new Date(2026, 0, 2)), '2026-01-02');
});

test('코멘트 이스케이프 — 화면에 그릴 때 태그가 실행되지 않는다', () => {
    assert.equal(L.esc('<b>굵게</b>'), '&lt;b&gt;굵게&lt;/b&gt;');
    assert.equal(L.esc('a & "b"'), 'a &amp; &quot;b&quot;');
    assert.equal(L.esc(null), '');
});
