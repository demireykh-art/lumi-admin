/**
 * 🔔 데스크 현황판 대기 경과 알림 카드 (2026-12-24 · 베가스 UI B 묶음 P1-2)
 *   desk-alerts-lib.js 순수 로직 + consult-board-tab.js #cbAlerts 렌더 하네스. 예시는 전부 가명(홍길동·#12345).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const A = require(path.join(ROOT, 'desk-alerts-lib.js'));

const D = '2099-12-24';
const at = (hhmm) => new Date(A.kstMs(D, hhmm)).toISOString();   // KST 시각 → ISO
const NOW = at('10:30');
const appt = (o) => ({ id: 'a1', date: D, start: '10:10', status: 'confirmed', name: '홍길동', chartNo: '12345', track: 'yoo', treatment: '토닝', ...o });
const visit = (o) => ({ id: 'v1', date: D, patientName: '김가명', chartNo: '23456', deskStatus: 'waiting', arrivedAt: at('10:00'), ...o });

test('late: 예약 시각 20분 경과(미도착) — 분 단위 · 장소 없음 · 기준 10분 미만은 제외', () => {
  const r = A.buildAlerts({ appointments: [appt()], visits: [], date: D, now: NOW });
  assert.equal(r.length, 1);
  const a = r[0];
  assert.equal(a.kind, 'late'); assert.equal(a.minutes, 20); assert.equal(a.level, 'warn'); assert.equal(a.time, '10:10');
  assert.equal(a.parts.map((p) => p.text).join(''), '홍길동님 예약 시각 20분 경과(미도착)');
  assert.deepEqual(a.parts.filter((p) => p.type === 'num').map((p) => p.text), ['20분']);
  assert.equal(a.itemKey, 'a:a1');
  // 9분 경과 → 알림 없음, 30분 → 긴급
  assert.equal(A.buildAlerts({ appointments: [appt({ start: '10:21' })], date: D, now: NOW }).length, 0);
  assert.equal(A.buildAlerts({ appointments: [appt({ start: '10:00' })], date: D, now: NOW })[0].level, 'urgent');
  // 취소·노쇼·내원·다른 날짜는 알림 없음
  for (const st of ['cancelled', 'noshow', 'done']) assert.equal(A.buildAlerts({ appointments: [appt({ status: st })], date: D, now: NOW }).length, 0, st);
  assert.equal(A.buildAlerts({ appointments: [appt({ date: '2099-12-23' })], date: D, now: NOW }).length, 0);
});

test('wait: 접수 후 로비 대기 30분 → 긴급 · 장소 보라(place) · 15분 미만 제외', () => {
  const r = A.buildAlerts({ appointments: [], visits: [visit()], date: D, now: NOW });
  assert.equal(r.length, 1);
  assert.equal(r[0].kind, 'wait'); assert.equal(r[0].minutes, 30); assert.equal(r[0].level, 'urgent'); assert.equal(r[0].time, '10:00');
  assert.equal(r[0].parts.map((p) => p.text).join(''), '김가명님 로비 대기 30분 경과');
  assert.deepEqual(r[0].parts.filter((p) => p.type === 'place').map((p) => p.text), ['로비']);
  assert.equal(A.buildAlerts({ visits: [visit({ arrivedAt: at('10:16') })], date: D, now: NOW }).length, 0);
  // 접수 안 한(데스크 필드 없는) 옛 방문은 보드에 없으므로 알림도 없다
  assert.equal(A.buildAlerts({ visits: [{ id: 'old', date: D, patientName: 'x' }], date: D, now: NOW }).length, 0);
});

test('stay / move: 마취실 45분 경과(주의) · 최근 이동은 정보 "시술실 이동" · 수납 단계는 제외', () => {
  const r = A.buildAlerts({ visits: [
    visit({ id: 'v2', patientName: '이가명', deskStatus: 'anesthesia', deskUpdatedAt: at('09:45') }),
    visit({ id: 'v3', patientName: '박가명', deskStatus: 'procedure', deskUpdatedAt: at('10:27') }),
    visit({ id: 'v4', patientName: '최가명', deskStatus: 'consulting', deskUpdatedAt: at('10:10') }),   // 20분 — 기준 30 미만, 이동 10분 지남 → 없음
    visit({ id: 'v5', patientName: '정가명', deskStatus: 'procedure', deskUpdatedAt: at('09:00'), payment: { status: 'waiting' } })
  ], date: D, now: NOW });
  assert.deepEqual(r.map((a) => a.kind + ':' + a.name), ['stay:이가명', 'move:박가명']);
  assert.equal(r[0].parts.map((p) => p.text).join(''), '이가명님 마취실 45분 경과');
  assert.equal(r[1].parts.map((p) => p.text).join(''), '박가명님 시술실 이동');
  assert.equal(r[1].level, 'info'); assert.equal(r[1].time, '10:27');
});

test('정렬: 긴급 → 주의 → 정보, 같은 등급은 오래 기다린 순 · 트랙 필터', () => {
  const r = A.buildAlerts({
    appointments: [appt({ id: 'a1', start: '10:15', name: '갑' }), appt({ id: 'a2', start: '09:50', name: '을', track: 'kim' })],
    visits: [visit({ id: 'v1', patientName: '병', arrivedAt: at('10:10') }), visit({ id: 'v3', patientName: '정', deskStatus: 'procedure', deskUpdatedAt: at('10:25') })],
    date: D, now: NOW
  });
  assert.deepEqual(r.map((a) => a.name + ':' + a.level + ':' + a.minutes), ['을:urgent:40', '병:warn:20', '갑:warn:15', '정:info:5']);
  const yoo = A.buildAlerts({ appointments: [appt({ id: 'a1' }), appt({ id: 'a2', track: 'kim' })], date: D, now: NOW, track: 'yoo' });
  assert.deepEqual(yoo.map((a) => a.itemKey), ['a:a1']);
});

test('펼침 3행: 환자(차트#│성별│만나이│VIP│국적, 있는 값만) · 시술(담당│시술) · 입실/예약 정보', () => {
  const [w] = A.buildAlerts({ visits: [visit({ gender: 'F', birthDate: '1990-12-25', vip: true, nationality: '일본', doctorName: '김민정', appointmentId: 'a9' })],
    appointments: [appt({ id: 'a9', status: 'arrived', treatment: '보톡스' })], date: D, now: NOW });
  assert.deepEqual(w.detail.map((r) => r.title), ['환자 정보', '시술 정보', '입실 정보']);
  assert.deepEqual(w.detail[0].cells.map((c) => c.value), ['#23456', '여', '만 108세', 'VIP', '일본']);
  assert.deepEqual(w.detail[1].cells.map((c) => c.value), ['김민정', '보톡스']);
  assert.deepEqual(w.detail[2].cells.map((c) => c.label + '=' + c.value), ['자원=로비', '접수=10:00']);
  const [l] = A.buildAlerts({ appointments: [appt({ chartNo: '' })], date: D, now: NOW });
  assert.deepEqual(l.detail[0].cells.map((c) => c.value), ['없음'], '차트번호가 없으면 없음 · 없는 정보는 칸을 만들지 않음');
  assert.deepEqual(l.detail[1].cells.map((c) => c.value), ['유경훈', '토닝']);
  assert.equal(l.detail[2].title, '예약 정보');
  assert.deepEqual(l.detail[2].cells.map((c) => c.value), ['10:10 · 확정']);
});

test('만나이 · 성별 · 표시 상한(기본 5건 + 숨긴 수, 피드 접힘 0건)', () => {
  assert.equal(A.manAge('1990-12-25', '2026-12-24'), 35);
  assert.equal(A.manAge('19901224', '2026-12-24'), 36);
  assert.equal(A.manAge('901224', '2026-12-24'), null);
  assert.equal(A.manAge('', '2026-12-24'), null);
  assert.equal(A.genderLabel('male'), '남'); assert.equal(A.genderLabel('여성'), '여'); assert.equal(A.genderLabel(''), '');
  const list = Array.from({ length: 8 }, (_, i) => ({ id: String(i), level: 'warn' }));
  assert.deepEqual([A.visibleAlerts(list).shown.length, A.visibleAlerts(list).hidden], [5, 3]);
  assert.equal(A.visibleAlerts(list, { showAll: true }).shown.length, 8);
  assert.deepEqual(A.visibleAlerts(list, { collapsed: true }), { shown: [], hidden: 8 });
  assert.deepEqual(A.summaryCounts([{ level: 'urgent' }, { level: 'warn' }, { level: 'warn' }]), { total: 3, urgent: 1, warn: 2, info: 0 });
});

// ── 화면 하네스 ────────────────────────────────────────────
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
function loadTab(appts, visits) {
  const els = {};
  const el = (id) => (els[id] = els[id] || { id, innerHTML: '', textContent: '', offsetParent: {}, addEventListener() {}, contains: () => true });
  const ls = {};
  const ctx = {
    console: { warn() {}, log() {} }, alert() {}, confirm: () => true, setInterval: () => 0, clearInterval() {}, setTimeout,
    localStorage: { getItem: (k) => ls[k] ?? null, setItem: (k, v) => { ls[k] = String(v); } },
    document: { getElementById: el, head: { appendChild() {} }, createElement: () => ({}), addEventListener() {} },
    Date, JSON, Math, Object, Array, String, Number, Promise, Error, isNaN, isFinite, innerWidth: 1200,
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['consult-chart-lib.js', 'consult-board-lib.js', 'desk-alerts-lib.js', 'consult-board-tab.js']) vm.runInContext(read(f), ctx);
  const T = ctx.ConsultBoardTab;
  el('cbCols');   // mount 된 것으로 간주
  T._state.date = D; T._state.appts = appts; T._state.visits = visits;
  return { T, els, ls };
}

test('화면: #cbAlerts 가 보드 위에 있고 한 줄 요약(이름·보라 장소·빨간 분·시각·[차트]) + 펼침 4px 강조선', () => {
  const src = read('consult-board-tab.js');
  assert.ok(src.indexOf("'<div id=\"cbAlerts\"></div>'") < src.indexOf("'<div class=\"cb-counters\" id=\"cbCounters\"></div>'"), '알림은 카운터·3단 보드 위');
  for (const m of ['.cb-altx .pl{color:#7c3aed', '.cb-altx .num{color:#dc2626', 'border-left:4px solid var(--alc', '.cb-alc{', "data-act=\"chart\" data-key=\"' + esc(a.itemKey)", 'lumi_cb_alerts_v1'])
    assert.ok(src.includes(m), '마커 없음: ' + m);
  assert.ok(!/\.phone\b(?!Masked)/.test(src + read('desk-alerts-lib.js')), '원번호(phone) 사용 금지');
  assert.ok(!/\.(set|update|add)\(/.test(read('desk-alerts-lib.js')), '알림 계산은 쓰기 없음');
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'desk-alerts-lib.js')]);
});

test('화면 하네스: 실제 시각 기준 경과 표시 · 펼치기/접기 · 피드 접힘 저장', () => {
  const now = Date.now();
  const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();
  const today = new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
  const { T, els, ls } = loadTab([], [{ id: 'v1', date: today, patientName: '홍길동', chartNo: '12345', deskStatus: 'waiting', arrivedAt: iso(22) }]);
  T._state.date = today;
  T._render();
  let h = els.cbAlerts.innerHTML;
  assert.match(h, /🔔 알림/);
  assert.match(h, /<span class="nm">홍길동님<\/span> <span class="pl">로비<\/span> 대기 <span class="num">2[23]분<\/span> 경과/);
  assert.match(h, /class="cb-alc" data-act="chart" data-key="v:v1">차트</);
  assert.ok(!h.includes('cb-ald'), '기본은 접힘');
  T._state.alertOpen['wait:v:v1'] = true; T._render();
  h = els.cbAlerts.innerHTML;
  assert.match(h, /class="cb-ald"/);
  assert.match(h, /<b>환자 정보<\/b>#12345/);
  assert.match(h, /<b>입실 정보<\/b>로비<span class="sep">│<\/span>/);
  T._state.alertsCollapsed = true; T._render();
  assert.ok(!els.cbAlerts.innerHTML.includes('cb-alr'), '피드 접힘 → 머리줄만');
  assert.deepEqual(Object.keys(ls), []);
});
