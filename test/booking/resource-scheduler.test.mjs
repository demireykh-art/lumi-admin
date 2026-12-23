/**
 * 자원 기반 동적 예약판 섀도우 수용력 계산기 (2026-12-24)
 *   실행: node --test test/booking   (이름·ID 는 가짜, 원장 이름만 트랙 매칭용 실제값)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const RS = require('../../resource-scheduler-lib.js');
const RR = require('../../resource-recipes.js');

const TUE = '2026-12-29';
const EMP = [
  { id: 'd1', name: '유경훈', role: 'doctor' }, { id: 'd2', name: '김민정', role: 'doctor' },
  { id: 's1', name: '피부A', role: 'esthetician' }, { id: 's2', name: '피부B', role: 'esthetician' }, { id: 's3', name: '피부C', role: 'esthetician' },
  { id: 'n1', name: '간호A', role: 'nurse' }, { id: 'n2', name: '간호B', role: 'nurse' }
];
const lv = (employeeId, type, status = 'approved') => ({ employeeId, type, status, dates: [TUE] });
const appt = (id, track, start, treatment, status = 'confirmed') => ({ id, track, start, treatment, status, date: TUE });
const ev = (o) => RS.evaluate({ date: TUE, staff: { employees: EMP, leaveRequests: o.leaves || [] }, appointments: o.appts || [], ...o });

test('레시피 실점유 = 시트 값 · 총 소요 = 구간 합 (1~26 + 포다이스반 + 공통 보조)', () => {
  const nos = new Set(RR.RECIPES.map(r => r.no).filter(Boolean));
  for (let i = 1; i <= 26; i++) assert.ok(nos.has(i), i + '번 레시피 없음');
  assert.equal(RS.recipeById(27).id, 'cb24');
  for (const r of RR.RECIPES) {
    assert.deepEqual(RS.occupancyOf(r), r.occ, r.name + ' 실점유');
    assert.equal(RS.segmentsOf(r).total, r.total, r.name + ' 총');
  }
  assert.equal(RR.ROOMS.find(r => r.id === 'skinroom').count, 4);
  assert.equal(RR.ROOMS.filter(r => r.id.startsWith('clinic_')).length, 2);
  for (const id of ['inject', 'erbium', 'laser', 'repot']) assert.equal(RR.ROOMS.find(r => r.id === id).count, 1);
});

test('시술명 매칭 — 회차·긴 별칭 우선', () => {
  assert.equal(RS.matchRecipe('클리어밸런스 2회차').id, 'cb24');
  assert.equal(RS.matchRecipe('클리어밸런스 4회').id, 'cb24');
  assert.equal(RS.matchRecipe('클리어밸런스 3회차').id, 'cb3');
  assert.equal(RS.matchRecipe('클리어밸런스').id, 'cb1');
  assert.equal(RS.matchRecipe('BBL 리팟').id, 'repot');
  assert.equal(RS.matchRecipe('카본모공토닝').id, 'spots');
  assert.equal(RS.matchRecipe('편평사마귀').id, 'flatwart');
  assert.equal(RS.matchRecipe('입술포다이스반').id, 'fordyce');
  assert.equal(RS.matchRecipe('뭔지모름'), null);
});

test('필수1 포다이스반 마취 대기 20분 동안 원장·간호가 다른 시술 가능', () => {
  const appts = [appt('a1', 'yoo', '10:00', '포다이스반')];   // 상담 10:05~10:20 · 마취 10:20~10:40 · 시술 10:40~11:05
  const ok = ev({ appts, recipeId: 'botox', start: '10:20', doctor: '유경훈' });   // 보톡스 원장 10:25~10:35 → 마취 구간 안
  assert.notEqual(ok.status, '마감', ok.reason);
  assert.equal(ok.doctor, '유경훈');
  const blocked = ev({ appts, recipeId: 'botox', start: '10:40', doctor: '유경훈' });
  assert.equal(blocked.status, '마감');
  assert.equal(blocked.blockedBy, 'doctor');
  assert.match(blocked.reason, /원장: 유경훈 다른 시술 중/);
});

test('필수2 보톡스 단독은 모든 공간 허용 — 공간이 다 차도 원장·간호만 계산', () => {
  // 회복 7건(리팟실·피부관리실 4·VIP·수액실 전부) + 김민정 필러(시술실) → 그 공간들이 다 찬 상태
  const appts = Array.from({ length: 7 }, (_, i) => appt('r' + i, 'skin', '09:00', '회복 및 후관리')).concat([appt('p', 'kim', '09:00', '필러')]);
  const r = ev({ appts, recipeId: 'botox', start: '09:30', doctor: '유경훈' });
  assert.ok(r.anyRoom);
  assert.equal(r.availableRooms.length, RR.ROOMS.length);
  assert.equal(r.status, '가능', r.reason);
  const f = ev({ appts, recipeId: 'filler', start: '09:30', doctor: '유경훈' });
  assert.equal(f.status, '마감'); assert.equal(f.blockedBy, 'room'); assert.match(f.reason, /공간: 시술실/);
  const b = ev({ appts, recipeId: 'bbl', start: '09:30', doctor: '유경훈' });   // 레이저실은 비어 있음
  assert.equal(b.room, '레이저실');
});

test('필수3 클리어밸런스 2·4회차 — 원장 0명 근무일에도 피부팀 근무면 가능', () => {
  const leaves = [lv('d1', '연차'), lv('d2', '연차')];
  const cb = ev({ leaves, treatment: '클리어밸런스 2회차', start: '11:00' });
  assert.equal(cb.recipe.id, 'cb24');
  assert.equal(cb.status, '가능', cb.reason);
  assert.equal(cb.staffLoad.skin.cap, 3);
  assert.equal(cb.staffLoad.doctor, undefined);
  const c1 = ev({ leaves, treatment: '클리어밸런스 1회차', start: '11:00' });
  assert.equal(c1.status, '마감'); assert.equal(c1.blockedBy, 'doctor'); assert.match(c1.reason, /휴무/);
  // 피부팀 전원 휴무면 2·4회차도 마감
  const noSkin = ev({ leaves: [lv('s1', '연차'), lv('s2', '연차'), lv('s3', '연차')], recipeId: 'cb24', start: '11:00' });
  assert.equal(noSkin.status, '마감'); assert.match(noSkin.reason, /피부: 근무 없음/);
});

test('필수4 수술실 1개 — 미세절개술 겹치면 공간 마감, 끝나면 가능', () => {
  const appts = [appt('s', 'yoo', '10:00', '미세절개술')];   // 10:00~10:35 수술실
  const r = ev({ appts, recipeId: 'microincision', start: '10:15', doctor: '김민정' });
  assert.equal(r.status, '마감'); assert.equal(r.blockedBy, 'room'); assert.match(r.reason, /수술실 사용 중/);
  const w = ev({ appts, treatment: '위너확장구멍', start: '10:30', doctor: '김민정' });
  assert.equal(w.status, '마감');
  const ok = ev({ appts, recipeId: 'microincision', start: '10:35', doctor: '김민정' });
  assert.notEqual(ok.status, '마감', ok.reason);
  assert.equal(ok.room, '수술실');
});

test('필수5 연차·반차 연동 — 승인된 오전 반차만 오전 마감, pending 은 무시', () => {
  const am = ev({ leaves: [lv('d1', '반차(오전)')], recipeId: 'sebaceous', start: '10:00' });   // 유경훈 전담
  assert.equal(am.status, '마감'); assert.match(am.reason, /유경훈 휴무\(오전 반차\)/);
  const pm = ev({ leaves: [lv('d1', '반차(오전)')], recipeId: 'sebaceous', start: '14:00' });
  assert.notEqual(pm.status, '마감', pm.reason);
  const pend = ev({ leaves: [lv('d1', '연차', 'pending')], recipeId: 'sebaceous', start: '10:00' });
  assert.notEqual(pend.status, '마감', pend.reason);
  // 유경훈 오전 반차여도 김민정이 하는 필러는 가능(원장 자동 배정)
  const f = ev({ leaves: [lv('d1', '반차(오전)')], recipeId: 'filler', start: '10:00' });
  assert.equal(f.doctor, '김민정');
  // 간호 1명 오후 반차 → 오후 간호 1명 → 빠듯
  const iv = ev({ leaves: [lv('n1', '반차(오후)')], recipeId: 'iv', start: '14:00' });
  assert.equal(iv.status, '빠듯'); assert.match(iv.reason, /간호 여유 0/);
});

test('공간 수 — 회복 및 후관리(리팟·피부관리실 4·VIP·수액 = 7자리): 6건 빠듯 · 7건 마감 · 초안 표기', () => {
  const appts = Array.from({ length: 6 }, (_, i) => appt('r' + i, 'skin', '10:00', '회복 및 후관리'));
  const r6 = ev({ appts, recipeId: 'recovery', start: '10:00' });
  assert.equal(r6.status, '빠듯'); assert.match(r6.reason, /공간 마지막 1자리/); assert.match(r6.reason, /초안/);
  assert.equal(r6.draft, true);
  const r7 = ev({ appts: appts.concat([appt('r6', 'skin', '10:00', '회복 및 후관리')]), recipeId: 'recovery', start: '10:00' });
  assert.equal(r7.status, '마감'); assert.equal(r7.blockedBy, 'room');
  // 인원 2명 요청: 5건 있으면 6번째 OK, 7번째 마감
  const five = appts.slice(0, 5);
  const two = ev({ appts: five, recipeId: 'recovery', start: '10:00', count: 2 });
  assert.equal(two.status, '빠듯');
  const three = ev({ appts: five, recipeId: 'recovery', start: '10:00', count: 3 });
  assert.equal(three.status, '마감'); assert.match(three.reason, /^3번째/);
});

test('회차별 — 1회차 원장 20 · 3회차 원장 15, 돌출 질환 draft', () => {
  assert.equal(RS.occupancyOf(RS.recipeById('cb1')).doctor, 20);
  assert.equal(RS.occupancyOf(RS.recipeById('cb3')).doctor, 15);
  assert.equal(RS.segmentsOf(RS.recipeById('cb1')).total, 50);
  assert.equal(RS.segmentsOf(RS.recipeById('cb3')).total, 25);
  const p = ev({ treatment: '비립종', start: '10:00' });
  assert.equal(p.recipe.id, 'protrusion'); assert.equal(p.draft, true); assert.match(p.reason, /초안/);
});

test('daySlots · 진료 종료 넘김 · 직원 목록 없음 · 입력 불변', () => {
  const appts = [appt('a', 'yoo', '10:00', '필러')];
  const snap = JSON.stringify(appts);
  const rows = RS.daySlots({ date: TUE, staff: { employees: EMP, leaveRequests: [] }, appointments: appts, recipeId: 'filler', times: ['10:00', '11:30', '18:30'], closeAt: '19:00' });
  assert.deepEqual(rows.map(r => r.time), ['10:00', '11:30', '18:30']);
  assert.equal(rows[0].status, '마감');           // 시술실 사용 중
  assert.notEqual(rows[1].status, '마감');
  assert.equal(rows[2].status, '마감'); assert.equal(rows[2].blockedBy, 'time');
  assert.match(rows[2].reason, /진료시간/);
  assert.equal(JSON.stringify(appts), snap);
  const unk = RS.evaluate({ date: TUE, recipeId: 'botox', start: '10:00' });
  assert.match(unk.reason, /근무 미확인/);
  // cancelled 예약은 점유 안 함
  const c = ev({ appts: [appt('x', 'yoo', '10:00', '미세절개술', 'cancelled')], recipeId: 'microincision', start: '10:00' });
  assert.notEqual(c.status, '마감');
});

test('섀도우 패널 — 읽기 전용(쓰기·큐 없음) · 렌더 스모크 · 스크립트 순서', async () => {
  const fs = await import('node:fs'); const vm = await import('node:vm'); const path = await import('node:path');
  const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
  const src = fs.readFileSync(path.join(ROOT, 'resource-shadow-tab.js'), 'utf8');
  const lib = fs.readFileSync(path.join(ROOT, 'resource-scheduler-lib.js'), 'utf8');
  for (const s of [src, lib]) assert.doesNotMatch(s, /\.(set|update|add|delete)\(|runTransaction|bookingSyncQueue|collection\(/);
  const html = fs.readFileSync(path.join(ROOT, 'staff.html'), 'utf8');
  const idx = ['booking-lib.js', 'resource-recipes.js', 'resource-scheduler-lib.js', 'resource-shadow-tab.js', 'booking-board-tab.js'].map(f => html.indexOf('<script src="' + f));
  assert.ok(idx.every((v, i) => v > 0 && (i === 0 || v > idx[i - 1])), idx.join(','));
  const ctx = { console, localStorage: { getItem: () => JSON.stringify({ open: true, recipeId: 'microincision' }), setItem() {} },
    document: { getElementById: () => null, createElement: () => ({}), head: { appendChild() {} } } };
  ctx.window = ctx; vm.createContext(ctx);
  for (const f of ['booking-lib.js', 'resource-recipes.js', 'resource-scheduler-lib.js', 'resource-shadow-tab.js'])
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/typeof module === 'object' && module\.exports/g, 'false'), ctx);
  const el = { innerHTML: '' };
  ctx.ResourceShadowPanel.render(el, { date: TUE, appointments: [appt('s', 'yoo', '10:00', '미세절개술')], staff: { employees: EMP, leaveRequests: [] }, times: ['10:00', '11:00'], closeAt: '19:00' });
  assert.match(el.innerHTML, /수용력 섀도우/);
  assert.match(el.innerHTML, /rs-full">마감/);
  assert.match(el.innerHTML, /공간: 수술실 사용 중/);
  assert.match(el.innerHTML, /rs-ok">가능|rs-tight">빠듯/);
});
