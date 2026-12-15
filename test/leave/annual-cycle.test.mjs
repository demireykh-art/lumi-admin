/**
 * annual-leave-core.js 단위 테스트 — 입사일 주기 연차 + 병원 자체휴무 자동 차감
 *
 * 실행:  node --test test/leave
 *   (Node 20 이상. 외부 패키지·Firestore 없이 순수 계산만 본다.)
 *
 * 마지막 묶음은 통합앱(staff.html 인라인)·관리자앱(hr-attendance.js)의 실제 래퍼 함수 소스를
 * 그대로 잘라 와 같은 데이터로 돌리고, 두 앱이 같은 숫자를 내는지 확인한다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const C = require('../../annual-leave-core.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// 지정 대상 예시 날짜 (모두 월~토)
const CLOSED = ['2027-05-04', '2027-05-06', '2027-09-13', '2028-01-29'];

const req = (id, employeeId, dates, over = {}) => Object.assign({ id, employeeId, type: '연차', status: 'approved', dates }, over);

// ─────────────────────────────────────────────
// 1) 1년차 수동 8일 → 2년차 법정 15일 전환 (예전 단일 annualLeave 호환)
// ─────────────────────────────────────────────
test('1년차 수동 8일(예전 annualLeave) 직원: 1년차는 8, 2년차(2027-02-02~)는 법정 15', () => {
    const kim = { id: 'kim', joinDate: '2026-02-02', annualLeave: 8, usedLeave: 0 };
    const y1 = C.status(kim, [], [], { today: '2026-12-15' });
    assert.equal(y1.cycleIndex, 0);
    assert.equal(y1.total, 8);
    assert.equal(y1.grantSource, 'legacy');
    const y2 = C.status(kim, [], [], { today: '2027-02-02' });
    assert.equal(y2.cycleIndex, 1);
    assert.equal(y2.total, 15, '1년차 수동값이 2년차로 새면 안 된다');
    assert.equal(y2.grantSource, 'legal');
    // 2년차 위에 자체휴무만 자동 차감 (2027-02-02~2028-02-02 안에 4일 모두)
    const y2c = C.status(kim, [], CLOSED, { today: '2027-03-01' });
    assert.equal(y2c.total, 15);
    assert.equal(y2c.used, 4);
    assert.equal(y2c.closureUsed, 4);
    assert.equal(y2c.remain, 11);
});

test('annualLeaveByCycle 는 그 주기만 덮어쓴다 — 없는 주기는 법정', () => {
    const e = { id: 'e', joinDate: '2026-02-02', annualLeaveByCycle: { 0: 8 } };
    assert.equal(C.grantOf(e, 0).T, 8);
    assert.equal(C.grantOf(e, 1).T, 15);
    assert.equal(C.grantOf(e, 3).T, 16);
    // 키가 있고 값이 비면 '이 주기는 법정' — 예전 단일 값도 무시
    const e2 = { id: 'e2', joinDate: '2026-02-02', annualLeave: 8, annualLeaveByCycle: { 0: null } };
    assert.equal(C.grantOf(e2, 0).T, 11);
});

test('1년차 수동 부여(8)로 넘친 사용분만 2년차로 이월된다', () => {
    const kim = { id: 'kim', joinDate: '2026-02-02', annualLeave: 8 };
    // 1년차에 10일 사용 → 8 초과 2일이 2년차로 이월
    const dates = ['2026-03-03', '2026-04-07', '2026-05-12', '2026-06-09', '2026-07-14',
                   '2026-08-11', '2026-09-08', '2026-10-13', '2026-11-10', '2026-12-08'];
    const s = C.status(kim, [req('r1', 'kim', dates)], [], { today: '2027-03-01' });
    assert.equal(s.carryIn, 2);
    assert.equal(s.used, 2);
    assert.equal(s.total, 15);
});

// ─────────────────────────────────────────────
// 2) 자체휴무 차감 · 중복 방지 · 예외
// ─────────────────────────────────────────────
test('자체휴무 3일이 사용일수에 더해진다 (주기 [2027-01-01, 2028-01-01))', () => {
    const e = { id: 'p', joinDate: '2018-01-01' };
    const s = C.status(e, [], CLOSED, { today: '2027-03-01' });
    assert.equal(s.cycleIndex, 9);
    assert.equal(s.total, 19);                // 15 + floor(8/2)
    assert.equal(s.used, 3);                  // 05-04, 05-06, 09-13 (2028-01-29 는 다음 주기)
    assert.equal(s.closureUsed, 3);
    // 개인 연차 2일과 합산
    const s2 = C.status(e, [req('a', 'p', ['2027-03-10', '2027-03-11'])], CLOSED, { today: '2027-03-01' });
    assert.equal(s2.used, 5);
});

test('개인 연차와 겹친 날은 하루 1일만 (연차) · 반차와 겹친 날은 0.5', () => {
    const e = { id: 'p', joinDate: '2018-01-01' };
    const reqs = [
        req('a', 'p', ['2027-05-04']),                         // 자체휴무 날 개인 연차
        req('b', 'p', ['2027-05-06'], { type: '오전반차' }),     // 자체휴무 날 반차
        req('c', 'p', ['2027-05-04'], { status: 'pending' })    // 같은 날 중복 신청(대기)
    ];
    const days = C.effectiveDays(e, reqs, CLOSED);
    const byDt = Object.fromEntries(days.map(x => [x.dt, x.w]));
    assert.equal(byDt['2027-05-04'], 1, '개인 연차 + 자체휴무 + 중복 신청이어도 하루 상한 1');
    assert.equal(byDt['2027-05-06'], 0.5, '반차를 낸 날은 자체휴무를 더하지 않는다');
    assert.equal(byDt['2027-09-13'], 1);
    const s = C.status(e, reqs, CLOSED, { today: '2027-03-01' });
    assert.equal(s.used, 2.5);
    assert.equal(s.closureUsed, 1);
});

test('오프 신청은 차감 제외, 날짜별 상태(dateStatuses)가 우선', () => {
    const e = { id: 'p', joinDate: '2018-01-01' };
    const reqs = [
        req('off', 'p', ['2027-05-04'], { type: '오프' }),       // 오프 → 개인 차감 아님 → 자체휴무 1일 그대로
        req('x', 'p', ['2027-05-06', '2027-05-07'], {
            status: 'approved',
            dateStatuses: { '2027-05-06': { status: 'cancelled' } }  // 05-06 개인 연차는 취소 → 자체휴무 1일
        }),
        req('y', 'p', ['2027-06-01'], { status: 'partial', dateStatuses: { '2027-06-01': { status: 'approved' } } }),
        req('z', 'p', ['2027-06-02'], { status: 'rejected' })
    ];
    const days = C.effectiveDays(e, reqs, CLOSED);
    const byDt = Object.fromEntries(days.map(x => [x.dt, x]));
    assert.equal(byDt['2027-05-04'].closure, true);
    assert.equal(byDt['2027-05-06'].closure, true);
    assert.equal(byDt['2027-05-07'].w, 1);
    assert.equal(byDt['2027-06-01'].w, 1);
    assert.equal(byDt['2027-06-02'], undefined);
    const s = C.status(e, reqs, CLOSED, { today: '2027-03-01' });
    assert.equal(s.used, 5); // 자체휴무 3 + 05-07 + 06-01
});

test('입사 전 · 퇴사 후 날짜 제외 (퇴사 직원은 재직 기간 안만)', () => {
    const newbie = { id: 'n', joinDate: '2027-05-05' };
    assert.deepEqual(C.closureDaysFor(newbie, CLOSED, []), ['2027-05-06', '2027-09-13', '2028-01-29']);
    const left = { id: 'l', joinDate: '2027-05-05', status: 'inactive', resignDate: '2027-09-12' };
    assert.deepEqual(C.closureDaysFor(left, CLOSED, []), ['2027-05-06']);
    // 퇴사일 당일은 재직 중
    const left2 = { id: 'l2', joinDate: '2020-01-01', status: 'inactive', resignDate: '2027-05-04' };
    assert.deepEqual(C.closureDaysFor(left2, CLOSED, []), ['2027-05-04']);
    const s = C.status(left, [], CLOSED, { today: '2027-10-01' });
    assert.equal(s.used, 1);
});

test('테스트 계정(isTestAccount)은 자체휴무 차감 없음', () => {
    const t = { id: 't', joinDate: '2018-01-01', isTestAccount: true };
    assert.deepEqual(C.closureDaysFor(t, CLOSED, []), []);
    assert.equal(C.status(t, [], CLOSED, { today: '2027-03-01' }).used, 0);
    // isTest 같은 다른 필드명은 테스트 계정으로 보지 않는다
    const u = { id: 'u', joinDate: '2018-01-01', isTest: true };
    assert.equal(C.status(u, [], CLOSED, { today: '2027-03-01' }).used, 3);
});

test('일요일에 잘못 지정된 자체휴무는 정기휴무라 차감하지 않는다', () => {
    const e = { id: 'p', joinDate: '2018-01-01' };
    assert.deepEqual(C.closureDaysFor(e, ['2027-05-09'], []), []); // 2027-05-09 = 일요일
});

test('clinicSchedule 문서 → 자체휴무 날짜 (type closed 만)', () => {
    const docs = {
        '2027-05-04': { date: '2027-05-04', type: 'closed', label: '자체휴무' },
        '2027-05-05': { date: '2027-05-05', type: 'holiday', label: '어린이날' },
        '2027-05-06': { type: 'closed' },
        '2027-05-08': { date: '2027-05-08', type: 'open' }
    };
    assert.deepEqual(C.closedDatesFrom(docs), ['2027-05-04', '2027-05-06']);
    assert.deepEqual(C.closedDatesFrom([{ id: '2027-09-13', type: 'closed' }, { id: '2027-09-13', type: 'closed' }]), ['2027-09-13']);
});

test('수동 사용일수(usedLeave)는 오늘 주기의 이월 기준점으로만 — 자체휴무가 덮어쓰지 않는다', () => {
    const e = { id: 'p', joinDate: '2018-01-01', usedLeave: 4 };
    const s = C.status(e, [], CLOSED, { today: '2027-03-01' });
    assert.equal(s.carryIn, 4);
    assert.equal(s.used, 7);
});

test('오늘 주기 현황에는 다음 주기 날짜를 넣지 않는다', () => {
    const kim = { id: 'kim', joinDate: '2026-02-02', annualLeave: 8 };
    const s = C.status(kim, [req('f', 'kim', ['2027-05-10'])], CLOSED, { today: '2026-12-15' });
    assert.equal(s.cycleIndex, 0);
    assert.equal(s.used, 0);
    assert.equal(s.total, 8);
});

// ─────────────────────────────────────────────
// 3) 미래(다음 주기) 신청 배지
// ─────────────────────────────────────────────
test('cycleIndexOf — 날짜가 속한 입사 주기', () => {
    assert.equal(C.cycleIndexOf('2026-02-02', '2026-02-01'), -1);
    assert.equal(C.cycleIndexOf('2026-02-02', '2026-02-02'), 0);
    assert.equal(C.cycleIndexOf('2026-02-02', '2027-02-01'), 0);
    assert.equal(C.cycleIndexOf('2026-02-02', '2027-02-02'), 1);
    assert.equal(C.cycleIndexOf('2026-02-02', '2027-05-04'), 1);
});

test('다음 주기 신청 배지: 그 주기의 시작·부여(15)·이월 기준으로 잔여/초과', () => {
    const kim = { id: 'kim', joinDate: '2026-02-02', annualLeave: 8 };
    const y1 = ['2026-03-03', '2026-04-07', '2026-05-12', '2026-06-09', '2026-07-14',
                '2026-08-11', '2026-09-08', '2026-10-13', '2026-11-10', '2026-12-08']; // 10일 → 8 초과 2
    const future = req('f', 'kim', ['2027-05-10']);
    const reqs = [req('y1', 'kim', y1), future];
    const opts = { today: '2026-12-15' };
    const b = C.seqBadgeInfo(kim, reqs, CLOSED, future, null, opts);
    assert.equal(b.cycleIndex, 1);
    assert.equal(b.cycleStart, '2027-02-02');
    assert.equal(b.total, 15);
    assert.equal(b.through, 5);  // 이월 2 + 자체휴무(05-04, 05-06) 2 + 본인 1
    assert.equal(b.kind, 'ok');
    assert.equal(b.remain, 10);
    // 같은 날짜의 1년차 배지는 초과로 남는다
    const last = C.seqBadgeInfo(kim, reqs, CLOSED, req('y1', 'kim', y1), '2026-12-08', opts);
    assert.equal(last.cycleIndex, 0);
    assert.equal(last.kind, 'over');
    assert.equal(last.over, 2);
});

test('다음 주기 신청이 그 주기 부여일수를 넘으면 초과 배지', () => {
    const e = { id: 'e', joinDate: '2026-02-02' };    // 2년차 15
    const many = [];
    for (let d = 1; d <= 20; d++) many.push(`2027-03-${String(d).padStart(2, '0')}`);
    const r = req('m', 'e', many);
    const b = C.seqBadgeInfo(e, [r], CLOSED, r, null, { today: '2026-12-15' });
    assert.equal(b.cycleIndex, 1);
    assert.equal(b.kind, 'over');
    assert.equal(b.over, 5);
});

// ─────────────────────────────────────────────
// 4) 직원 수정 화면 저장값
// ─────────────────────────────────────────────
test('grantPatch: 예전 단일 값은 원래 주기로 옮기고 이번 주기만 바꾼다', () => {
    const kim = { id: 'kim', joinDate: '2026-02-02', annualLeave: 8 };
    // 2년차에 입력칸을 비우고 저장 → 1년차 8은 보존, 2년차는 법정
    const p = C.grantPatch(kim, '2026-02-02', '', { today: '2027-03-01' });
    assert.deepEqual(p, { annualLeave: null, annualLeaveByCycle: { 0: 8, 1: null } });
    const after = Object.assign({}, kim, p);
    assert.equal(C.grantOf(after, 0).T, 8);
    assert.equal(C.grantOf(after, 1).T, 15);
    // 1년차에 그대로 저장해도 값 유지
    const p2 = C.grantPatch(kim, '2026-02-02', '8', { today: '2026-12-15' });
    assert.deepEqual(p2.annualLeaveByCycle, { 0: 8 });
    assert.equal(C.grantInputValue(kim, { today: '2026-12-15' }), 8);
    assert.equal(C.grantInputValue(kim, { today: '2027-03-01' }), '');
});

// ─────────────────────────────────────────────
// 5) 통합앱 · 관리자앱 래퍼가 같은 값을 내는지 (실제 소스를 잘라 와 실행)
// ─────────────────────────────────────────────
function extractFunctions(src, names) {
    return names.map(name => {
        const m = new RegExp('(?:^|\\n)\\s*(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(src);
        if (!m) throw new Error('함수를 찾지 못함: ' + name);
        const start = src.indexOf('function', m.index);
        let i = src.indexOf('{', start), depth = 0;
        for (; i < src.length; i++) {
            const ch = src[i];
            if (ch === '{') depth++;
            else if (ch === '}') { depth--; if (depth === 0) break; }
        }
        return src.slice(start, i + 1);
    }).join('\n');
}

function makeApps(employees, leaves, closed) {
    const hrSrc = readFileSync(path.join(ROOT, 'hr-attendance.js'), 'utf8');
    const staffSrc = readFileSync(path.join(ROOT, 'staff.html'), 'utf8');
    const sched = {};
    closed.forEach(d => { sched[d] = { id: d, date: d, type: 'closed', label: '자체휴무' }; });
    sched['2027-05-05'] = { id: '2027-05-05', date: '2027-05-05', type: 'holiday', label: '어린이날' };

    const admin = vm.createContext({ AnnualLeaveCore: C, employees, leaveRequests: leaves,
        clinicClosedDays: C.closedDatesFrom(sched) });
    vm.runInContext(extractFunctions(hrSrc, ['_hrEmp', '_hrEmpLeaves', '_hrLeaveDays', 'getUsedLeave',
        'annualLeaveStatus', 'annualLeaveSeqThrough', 'annualLeaveSeqBadge']), admin);

    const testIds = new Set(employees.filter(e => e.isTestAccount).map(e => e.id));
    const staff = vm.createContext({ AnnualLeaveCore: C, _staffAdminEmployees: employees, _staffAdminLeaves: leaves,
        _clinicSched: sched, isTestAccount: (id) => testIds.has(String(id || '')) });
    vm.runInContext(extractFunctions(staffSrc, ['_clinicClosedDates', '_leaveEmp', '_annualStatusFor',
        '_annualStatusOf', '_annualSeqThrough', '_annualSeqBadge']), staff);
    return { admin, staff };
}

const badgeText = (html) => (/(연차 초과 -[\d.]+|연차 [\d.]+-[\d.]+ · 잔여 [\d.]+|오프[^<]*미차감)/.exec(html) || [''])[0].replace(/\s/g, '');

test('통합앱·관리자앱 계산 결과 일치 (현황 · 누적 · 배지)', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15, 12, 0) }); // 2026-12-15 (오늘 고정)
    const employees = [
        { id: 'kim', name: '김민정', joinDate: '2026-02-02', annualLeave: 8, usedLeave: 0, status: 'active' },
        { id: 'lee', name: '이', joinDate: '2018-01-01', usedLeave: 2, status: 'active' },
        { id: 'park', name: '박', joinDate: '2025-07-20', annualLeaveByCycle: { 1: 17 }, status: 'active' },
        { id: 'gone', name: '퇴사', joinDate: '2024-03-01', status: 'inactive', resignDate: '2027-05-05' },
        { id: 'test', name: '테스트', joinDate: '2020-01-01', isTestAccount: true, status: 'active' },
        { id: 'nojoin', name: '입사일없음', status: 'active' }
    ];
    const leaves = [
        req('k1', 'kim', ['2026-03-03', '2026-04-07', '2026-05-12', '2026-06-09', '2026-07-14']),
        req('k2', 'kim', ['2026-08-11', '2026-09-08', '2026-10-13', '2026-11-10', '2026-12-08'], { status: 'pending' }),
        req('k3', 'kim', ['2027-05-04', '2027-05-10']),
        req('k4', 'kim', ['2027-05-06'], { type: '오후반차' }),
        req('k5', 'kim', ['2027-02-15'], { type: '오프' }),
        req('l1', 'lee', ['2026-12-20', '2026-12-21', '2026-12-22'], { dateStatuses: { '2026-12-21': { status: 'cancelled' } } }),
        req('l2', 'lee', ['2027-05-04'], { type: '오전반차', status: 'pending' }),
        req('l3', 'lee', ['2027-09-13']),
        req('p1', 'park', ['2026-08-01', '2026-08-02', '2026-08-03', '2026-08-04', '2026-08-05', '2026-08-06',
                           '2026-08-07', '2026-08-08', '2026-08-09', '2026-08-10', '2026-08-11', '2026-08-12']),
        req('p2', 'park', ['2027-01-10']),
        req('g1', 'gone', ['2027-04-01'], { status: 'partial', dateStatuses: { '2027-04-01': { status: 'approved' } } }),
        req('t1', 'test', ['2027-03-03']),
        req('n1', 'nojoin', ['2026-11-11']),
        req('rj', 'kim', ['2027-03-03'], { status: 'rejected' })
    ];
    const { admin, staff } = makeApps(employees, leaves, CLOSED);

    for (const e of employees) {
        const a = admin.annualLeaveStatus(e.id), s = staff._annualStatusOf(e.id);
        assert.equal(a.total, s.total, `${e.id} 총`);
        assert.equal(a.used, s.used, `${e.id} 사용`);
        assert.equal(admin.getUsedLeave(e.id), s.used, `${e.id} getUsedLeave`);
    }
    assert.equal(admin.annualLeaveStatus('kim').total, 8);

    for (const r of leaves) {
        const counted = C.countedDatesOf(r);
        const sBadge = badgeText(staff._annualSeqBadge(r));
        if (r.type === '오프') {
            assert.match(sBadge, /미차감/);
            assert.match(badgeText(admin.annualLeaveSeqBadge(r, r.dates[0])), /미차감/);
            continue;
        }
        if (!counted.length) { assert.equal(sBadge, '', `${r.id} 반려는 배지 없음`); continue; }
        const last = counted[counted.length - 1];
        assert.equal(staff._annualSeqThrough(r.employeeId, r.id), admin.annualLeaveSeqThrough(r.employeeId, last), `${r.id} 누적`);
        assert.equal(sBadge, badgeText(admin.annualLeaveSeqBadge(r, last)), `${r.id} 배지`);
    }

    // 다음 주기 신청(2027-05-10)은 2년차 15 기준 — 두 앱 모두
    //   2년차 시작 2027-02-02: 이월 2(1년차 10일 − 수동 8) + 05-04 본인 연차 1(자체휴무와 겹쳐 1일만)
    //   + 05-06 반차 0.5(자체휴무 안 더함) + 05-10 연차 1 = 4.5 → 잔여 10.5
    assert.equal(badgeText(admin.annualLeaveSeqBadge(leaves[2], '2027-05-10')), '연차15-4.5·잔여10.5');
    assert.equal(badgeText(staff._annualSeqBadge(leaves[2])), '연차15-4.5·잔여10.5');
});

test('통합앱 isTestAccount(empId) 헬퍼로만 표시된 테스트 계정도 제외', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 2, 1, 12, 0) });
    const employees = [{ id: 'qa', name: 'QA', joinDate: '2018-01-01', status: 'active' }];
    const { staff } = makeApps(employees, [], CLOSED);
    staff.isTestAccount = (id) => id === 'qa';
    assert.equal(staff._annualStatusOf('qa').used, 0);
    // 시계 고정이 실제로 먹는지: 2027-03-01 이면 김민정(2026-02-02 입사)은 2년차 15
    assert.equal(C.status({ id: 'kim', joinDate: '2026-02-02', annualLeave: 8 }, [], []).total, 15);
    assert.equal(staff._annualStatusOf('qa').cycleIndex, 9);
});
