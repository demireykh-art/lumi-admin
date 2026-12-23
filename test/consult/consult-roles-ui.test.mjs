/**
 * 🩺 상담 차트 원장·실장·스텝 창 + 담당의 기본값 (원장님 12/23 #26825 · IMG_6019)
 *   실행: node --test test/consult
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../../consult-chart-lib.js');
const LIB = readFileSync(new URL('../../consult-chart-lib.js', import.meta.url), 'utf-8');
const TAB = readFileSync(new URL('../../consult-chart-tab.js', import.meta.url), 'utf-8');
const HTML = readFileSync(new URL('../../staff.html', import.meta.url), 'utf-8');

function el(id) {
  return { id, value: '', innerHTML: '', textContent: '', style: {}, addEventListener() {}, focus() {}, getAttribute() { return null; }, setAttribute() {}, closest() { return null; }, querySelectorAll() { return []; }, classList: { add() {}, remove() {}, toggle() {} } };
}
function makeEnv(store, user, extra) {
  const raw = {};
  const els = new Proxy(raw, { get: (o, k) => (typeof k === 'string' ? (o[k] || (o[k] = el(k))) : o[k]) });
  const NONE = new Set(['ccSetsMount']);   // 세트 패널은 이 하네스에서 안 그린다
  const document = {
    getElementById(id) { return NONE.has(id) ? null : els[id]; },
    createElement() { return el('style'); }, head: { appendChild() {} }, querySelector() { return null; }, querySelectorAll() { return []; }
  };
  const writes = [];
  function docRef(col, id) {
    return {
      _k: col + '/' + id,
      async get() { const d = (store[col] || {})[id]; return { exists: !!d, id, data: () => d }; },
      collection(sub) { return { orderBy() { return this; }, limit() { return this; }, async get() { return { docs: [] }; } }; }
    };
  }
  function col(name) {
    const q = { _f: null,
      doc: (id) => docRef(name, id),
      where(f, op, v) { q._f = [f, v]; return q; }, orderBy() { return q; }, limit() { return q; },
      async get() {
        const all = Object.entries(store[name] || {}).map(([id, d]) => ({ id, data: () => d }));
        return { docs: q._f ? all.filter(x => x.data()[q._f[0]] === q._f[1]) : all };
      } };
    return q;
  }
  const db = {
    collection: col,
    async runTransaction(fn) {
      return fn({
        async get(ref) { const [c, i] = ref._k.split('/'); const d = (store[c] || {})[i]; return { exists: !!d, data: () => d }; },
        set(ref, data) { const [c, i] = ref._k.split('/'); writes.push({ path: ref._k, data }); store[c] = store[c] || {}; store[c][i] = Object.assign({}, store[c][i] || {}, data); }
      });
    }
  };
  const ctx = { document, console, alert: (m) => { throw new Error('alert: ' + m); }, navigator: {}, setTimeout, Promise, JSON, Date, Math };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.db = db; ctx.currentUser = user || { name: '유경훈' };
  ctx._chartToast = () => {};
  Object.assign(ctx, extra || {});
  vm.createContext(ctx);
  vm.runInContext(LIB, ctx);
  vm.runInContext(TAB, ctx);
  return { ctx, els, writes, T: ctx.ConsultChartTab };
}


const store = () => ({ consultClients: { '12345': { chartNo: '12345', name: '김하나', cautions: [], memos: [] } } });

test('defaultDoctorName: 공용계정은 빈값, 개인계정은 본인 이름', () => {
  assert.equal(L.defaultDoctorName({ role: 'shared', name: '공용계정' }), '');
  assert.equal(L.defaultDoctorName({ role: 'shared', name: '데스크' }), '');
  assert.equal(L.defaultDoctorName({ name: '공용계정' }), '');
  assert.equal(L.defaultDoctorName({ role: 'staff', name: '유경훈' }), '유경훈');
  assert.equal(L.defaultDoctorName(null), '');
});

test('doctorOptions: 원장 목록 + 목록에 없는 기존 값은 보존', () => {
  assert.deepEqual(L.doctorOptions(''), ['유경훈', '김민정']);
  assert.deepEqual(L.doctorOptions('김민정'), ['유경훈', '김민정']);
  assert.deepEqual(L.doctorOptions('공용계정'), ['유경훈', '김민정', '공용계정']);
});

test('prepSummary: 상태별 건수 (모르는 상태는 대기)', () => {
  assert.deepEqual(L.prepSummary([{ status: 'prepared' }, { status: 'x' }, {}, { status: 'done' }, null]),
    { total: 4, waiting: 2, preparing: 0, prepared: 1, done: 1 });
});

test('오늘 입력: 원장·실장·스텝 3개 창과 바로가기가 그려진다', async () => {
  const env = makeEnv(store());
  await env.T.openPatient('12345', '김하나');
  const h = env.els.ccInput.innerHTML;
  for (const id of ['ccRoleNav', 'ccRoleDoctor', 'ccRoleConsult', 'ccRoleStaff', 'ccDoc', 'ccTags', 'ccDocMemo', 'ccCons', 'ccNote', 'ccOrders', 'ccSub', 'ccPrep', 'ccStaffMemo']) assert.ok(h.includes('id="' + id + '"'), id);
  for (const r of ['doctor', 'consult', 'staff']) assert.ok(h.includes('data-act="roleJump" data-id="' + r + '"'), r);
  // 순서: 원장 → 실장(오더·금액 포함) → 스텝
  assert.ok(h.indexOf('ccRoleDoctor') < h.indexOf('ccRoleConsult') && h.indexOf('ccRoleConsult') < h.indexOf('ccOrders') && h.indexOf('ccSub') < h.indexOf('ccRoleStaff'));
  assert.match(env.els.ccPrep.innerHTML, /먼저 💾 저장/);
});

test('담당의: 공용계정(desk@)으로 새 방문을 열면 빈값 + 원장 선택지', async () => {
  const env = makeEnv(store(), { role: 'shared', name: '공용계정', id: 'desk', email: 'desk@lumiclinic.co.kr' });
  await env.T.openPatient('12345', '김하나');
  assert.equal(env.T._state.draft.doctorName, '');
  const h = env.els.ccInput.innerHTML;
  assert.match(h, /<select id="ccDoc"[^>]*><option value="" selected>선택<\/option><option value="유경훈">유경훈<\/option><option value="김민정">김민정<\/option><\/select>/);
  assert.ok(!/value="공용계정"/.test(h));
});

test('담당의: 개인계정은 예전처럼 본인 이름이 기본값', async () => {
  const env = makeEnv(store(), { role: 'staff', name: '유경훈', id: 'yoo' });
  await env.T.openPatient('12345', '김하나');
  assert.equal(env.T._state.draft.doctorName, '유경훈');
  assert.match(env.els.ccInput.innerHTML, /<option value="유경훈" selected>/);
});

test('스텝 창: 저장된 방문은 기존 준비 카드 화면(스텝 탭)을 상담 차트로 돌아오게 연다', async () => {
  const calls = [];
  const s = store(); s.visits = { v1: { chartNo: '12345', patientName: '김하나', date: '2026-12-23', staffSection: { prepCards: [{ cardId: 'c1', procName: '토닝', status: 'prepared' }] } } };
  const env = makeEnv(s, null, {
    chartingOpenEdit: async (id, p, o) => calls.push(['open', id, o && o.backTo]),
    chartingSetTab: (t) => calls.push(['tab', t])
  });
  await env.T.openPatient('12345', '김하나');
  env.T._state.currentId = 'v1';
  env.T._state.draft.staffSection.prepCards = [{ cardId: 'c1', procName: '토닝', status: 'prepared' }];
  env.T._state.dirty = false;
  await env.T._openPrep();
  assert.deepEqual(calls, [['open', 'v1', 'consultChart'], ['tab', 'staff']]);
});

test('통합앱 홈: 옛 📋 상담 차팅 행은 숨기고 코드·진입은 보존', () => {
  assert.ok(HTML.includes(`if(chartBtn) chartBtn.style.display='none';`));
  assert.ok(HTML.includes('id="topHomeChartingBtn"'), '행 마크업은 남긴다(복구용)');
  assert.ok(HTML.includes('id="tab-charting"'));
  assert.ok(HTML.includes("}else if(view==='charting'){"));
  assert.ok(HTML.includes('function chartingEditBack(){'));
  assert.ok(HTML.includes('onclick="chartingEditBack()"'));
  assert.ok(HTML.includes("const consultChartBtn=document.getElementById('topHomeConsultChartBtn');"));
});
