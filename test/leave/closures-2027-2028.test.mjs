/**
 * 2027~2028 확정 병원 자체휴무 3일 — 시드 스크립트 + 직원별 입사일 주기 차감 검증
 *
 * 실행:  node --test test/leave
 *   시드 스크립트(scripts/seed-clinic-schedule-2027-2028.mjs)는 import 만 한다 — main() 은 돌지 않고
 *   firebase-admin 도 불러오지 않는다(동적 import). Firestore 접속 없음.
 *
 *   2027-05-04 (화) 어린이날 샌드위치 · 2027-09-13 (월) 추석 전날 · 2028-01-29 (토) 설 다음날
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { CLOSURES_2027_2028, validateClosures, planSeed, SEED_BY } from '../../scripts/seed-clinic-schedule-2027-2028.mjs';

const require = createRequire(import.meta.url);
const C = require('../../annual-leave-core.js');

// 시드가 쓸 문서 그대로 → clinicSchedule 맵 → 코어가 읽는 자체휴무 날짜
const seededDocs = Object.fromEntries(planSeed({}).map(p => [p.date, p.write]));
const CLOSED = C.closedDatesFrom(seededDocs);
const req = (id, employeeId, dates, over = {}) => Object.assign({ id, employeeId, type: '연차', status: 'approved', dates }, over);
// 해당 직원의 k번째 주기에 들어간 자체휴무 일수 (주기 시작일을 '오늘'로 = 주기가 갱신된 날)
const closureIn = (emp, k, reqs = []) => C.status(emp, reqs, CLOSED, { today: C.anchorYmd(emp.joinDate, k) });

// ─────────────────────────────────────────────
// 1) 시드 스크립트
// ─────────────────────────────────────────────
test('시드: 원장님 확정 3일 · 요일 일치 · 일요일 아님 · 모두 type closed / 문서ID = YYYY-MM-DD', () => {
    assert.deepEqual(CLOSURES_2027_2028.map(c => c.date), ['2027-05-04', '2027-09-13', '2028-01-29']);
    assert.deepEqual(validateClosures(), []);
    for (const [id, doc] of Object.entries(seededDocs)) {
        assert.equal(doc.date, id);
        assert.equal(doc.type, 'closed');
        assert.equal(doc.updatedBy, SEED_BY);
        assert.equal(typeof doc.updatedAt, 'string');
    }
    assert.deepEqual(CLOSED, ['2027-05-04', '2027-09-13', '2028-01-29']);
    // 요일을 틀리게 적으면 잡힌다
    assert.equal(validateClosures([{ date: '2027-05-04', dow: 3 }]).length, 1);
    assert.equal(validateClosures([{ date: '2027-05-09', dow: 0 }]).length, 1); // 일요일
});

test('시드 계획: 다른 type 이 지정된 날은 건너뛰고 보고 · 이미 자체휴무는 그대로 · type 없는 문서는 merge', () => {
    const plan = planSeed({
        '2027-05-04': { date: '2027-05-04', type: 'open', label: '대체진료' },
        '2027-09-13': { date: '2027-09-13', type: 'closed', label: '추석 전날 휴진' },
        '2028-01-29': { note: '설 다음날 메모' },
    });
    const by = Object.fromEntries(plan.map(p => [p.date, p]));
    assert.equal(by['2027-05-04'].action, 'skip-conflict');
    assert.equal(by['2027-05-04'].write, undefined, '충돌 날짜는 쓰지 않는다');
    assert.equal(by['2027-09-13'].action, 'skip-same');
    assert.equal(by['2027-09-13'].write, undefined, '기존 자체휴무 라벨을 덮어쓰지 않는다');
    assert.equal(by['2028-01-29'].action, 'merge');
    assert.equal(by['2028-01-29'].write.type, 'closed');
    assert.equal('note' in by['2028-01-29'].write, false, '기존 note 는 보존(merge 에서 빼고 씀)');
    // 공휴일(holiday)로 지정된 날도 충돌
    assert.equal(planSeed({ '2027-09-13': { type: 'holiday' } })[1].action, 'skip-conflict');
});

// ─────────────────────────────────────────────
// 2) 입사일 주기 갱신 시 자동 합산
// ─────────────────────────────────────────────
test('달력 연도 주기(1/1 입사): 2027 주기 2일 · 2028 주기 1일', () => {
    const e = { id: 'a', joinDate: '2018-01-01' };
    const y27 = closureIn(e, 9);
    assert.equal(y27.cycleStart, '2027-01-01');
    assert.equal(y27.closureUsed, 2);  // 05-04, 09-13
    assert.equal(y27.used, 2);
    const y28 = closureIn(e, 10);
    assert.equal(y28.cycleStart, '2028-01-01');
    assert.equal(y28.closureUsed, 1);  // 01-29
    assert.equal(y28.remain, y28.total - 1);
});

test('6/1 입사: [2026-06-01, 2027-06-01) 에 05-04 · [2027-06-01, 2028-06-01) 에 09-13 + 01-29', () => {
    const e = { id: 'b', joinDate: '2020-06-01' };
    assert.equal(closureIn(e, 6).closureUsed, 1);
    assert.equal(closureIn(e, 7).closureUsed, 2);
    assert.equal(closureIn(e, 7).cycleStart, '2027-06-01');
});

test('주기 경계: 입사기념일 당일은 새 주기에 들어간다 (9/13 · 1/29 입사)', () => {
    const e = { id: 'c', joinDate: '2019-09-13' };
    const prev = closureIn(e, 7);   // [2026-09-13, 2027-09-13)
    assert.equal(prev.cycleEnd, '2027-09-13');
    assert.equal(prev.closureUsed, 1, '05-04 만 — 09-13 은 다음 주기');
    const next = closureIn(e, 8);   // [2027-09-13, 2028-09-13)
    assert.equal(next.closureUsed, 2, '09-13(기념일 당일) + 01-29');

    const f = { id: 'f', joinDate: '2025-01-29' };
    assert.equal(closureIn(f, 2).closureUsed, 2, '[2027-01-29, 2028-01-29): 05-04, 09-13');
    assert.equal(closureIn(f, 3).closureUsed, 1, '[2028-01-29, …): 01-29 당일');
});

test('입사 전 날짜는 빠진다: 5/4 당일 입사는 포함, 5/5 입사는 제외 (1년 미만 주기)', () => {
    const d0 = { id: 'd0', joinDate: '2027-05-04' };
    const s0 = closureIn(d0, 0);
    assert.equal(s0.total, 11);
    assert.equal(s0.closureUsed, 3);
    const d1 = { id: 'd1', joinDate: '2027-05-05' };
    assert.deepEqual(C.closureDaysFor(d1, CLOSED, []), ['2027-09-13', '2028-01-29']);
    assert.equal(closureIn(d1, 0).closureUsed, 2);
    const late = { id: 'd2', joinDate: '2028-02-01' };
    assert.equal(closureIn(late, 0).closureUsed, 0, '3일 모두 입사 전');
});

test('퇴사 후 날짜는 빠진다: 퇴사일 당일은 재직 중', () => {
    const base = { joinDate: '2018-01-01', status: 'inactive' };
    assert.deepEqual(C.closureDaysFor({ ...base, id: 'r1', resignDate: '2027-09-13' }, CLOSED, []), ['2027-05-04', '2027-09-13']);
    assert.deepEqual(C.closureDaysFor({ ...base, id: 'r2', resignDate: '2027-09-12' }, CLOSED, []), ['2027-05-04']);
    assert.deepEqual(C.closureDaysFor({ ...base, id: 'r3', resignDate: '2027-05-03' }, CLOSED, []), []);
    const s = C.status({ ...base, id: 'r2', resignDate: '2027-09-12' }, [], CLOSED, { today: '2027-09-12' });
    assert.equal(s.closureUsed, 1);
});

test('개인 연차와 겹친 날은 1일만 · 반차와 겹친 날은 0.5 · 오프는 자체휴무 그대로', () => {
    const e = { id: 'p', joinDate: '2018-01-01' };
    const reqs = [
        req('a', 'p', ['2027-05-04']),                        // 자체휴무 날 본인 연차
        req('b', 'p', ['2027-09-13'], { type: '오후반차' }),   // 자체휴무 날 반차
        req('c', 'p', ['2027-05-04'], { status: 'pending' }),  // 같은 날 중복 대기
    ];
    const s = closureIn(e, 9);
    assert.equal(s.used, 2);
    const s2 = C.status(e, reqs, CLOSED, { today: '2027-01-01' });
    assert.equal(s2.used, 1.5, '05-04 1일(중복 없이) + 09-13 반차 0.5');
    assert.equal(s2.closureUsed, 0, '두 날 모두 개인 신청이 우선');
    const s3 = C.status(e, [req('o', 'p', ['2027-05-04'], { type: '오프' })], CLOSED, { today: '2027-01-01' });
    assert.equal(s3.used, 2);
    assert.equal(s3.closureUsed, 2);
});

test('전 직원 일괄: 재직자는 각자 주기대로, 테스트 계정은 0', () => {
    const staff = [
        { id: 'jan', joinDate: '2018-01-01' },
        { id: 'jun', joinDate: '2020-06-01' },
        { id: 'sep', joinDate: '2019-09-13' },
        { id: 'new', joinDate: '2027-05-05' },
        { id: 'qa', joinDate: '2018-01-01', isTestAccount: true },
    ];
    // 3일 각각이 어느 주기에 몇 명에게 들어가는지 — 날짜별로 그 날이 속한 주기에서 1일씩
    const total = Object.fromEntries(staff.map(e => [e.id, C.closureDaysFor(e, CLOSED, []).length]));
    assert.deepEqual(total, { jan: 3, jun: 3, sep: 3, new: 2, qa: 0 });
    for (const e of staff.filter(x => !x.isTestAccount)) {
        // 날짜마다 그 날이 속한 주기의 현황에 정확히 반영되는지
        for (const d of C.closureDaysFor(e, CLOSED, [])) {
            const k = C.cycleIndexOf(e.joinDate, d);
            const s = closureIn(e, k);
            assert.ok(d >= s.cycleStart && d < s.cycleEnd, `${e.id} ${d} 주기 범위`);
            assert.ok(s.closureUsed >= 1, `${e.id} ${d} 차감`);
        }
        const sum = [...new Set(C.closureDaysFor(e, CLOSED, []).map(d => C.cycleIndexOf(e.joinDate, d)))]
            .reduce((t, k) => t + closureIn(e, k).closureUsed, 0);
        assert.equal(sum, total[e.id], `${e.id} 주기 합 = 3일 중 재직일`);
    }
    assert.equal(closureIn(staff[4], 9).used, 0);
});
