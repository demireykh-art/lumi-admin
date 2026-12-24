/**
 * 🩺 Phase 3 (2/3) 화면 하네스 — openFromLink(patient/draft) · 연락처 자동 저장 · 노트 초안 (가짜 DOM·가짜 Firestore)
 *   실행: node --test test/consult
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const LIB = readFileSync(new URL('../../consult-chart-lib.js', import.meta.url), 'utf-8');
const TAB = readFileSync(new URL('../../consult-chart-tab.js', import.meta.url), 'utf-8');

function el(id) {
  return { id, value: '', innerHTML: '', textContent: '', style: {}, addEventListener() {}, focus() {}, getAttribute() { return null; }, setAttribute() {}, closest() { return null; }, querySelectorAll() { return []; }, classList: { add() {}, remove() {}, toggle() {} } };
}
function makeEnv(store) {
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
  ctx.window = ctx; ctx.globalThis = ctx; ctx.db = db; ctx.currentUser = { name: '유경훈' };
  ctx._chartToast = () => {};
  vm.createContext(ctx);
  vm.runInContext(LIB, ctx);
  vm.runInContext(TAB, ctx);
  return { ctx, els, writes, T: ctx.ConsultChartTab };
}

test('openFromLink(patient): consultClients 문서의 chartNo·name 으로 환자를 연다', async () => {
  const env = makeEnv({ consultClients: { '12345': { chartNo: '12345', name: '김하나', phone: '01012345678', cautions: [], memos: [] } } });
  const r = await env.T.openFromLink({ open: 'consult', patient: '12345', draft: '' });
  assert.equal(r.ok, true); assert.equal(r.kind, 'patient');
  assert.equal(env.T._state.view, 'chart');
  assert.equal(env.T._state.patient.chartNo, '12345');
  assert.equal(env.T._state.patient.patientName, '김하나');
  assert.match(env.els.ccPtTitle.innerHTML, /010-1234-5678/);   // 3층 하이라키: 연락처는 정체성 줄(수정 = 좌측 카드 연락처 행 펼침)
});

test('openFromLink(patient): 문서가 없으면 안내 + 검색 화면', async () => {
  const env = makeEnv({});
  const r = await env.T.openFromLink({ open: 'consult', patient: 'name:없는사람', draft: '' });
  assert.equal(r.reason, 'missing');
  assert.equal(env.T._state.view, 'search');
  assert.match(env.els.ccNotice.innerHTML, /찾지 못했어요/);
});

test('openFromLink(draft): 신규 환자 폼 prefill → 새 방문 작성 때 연락처 저장 · 노트 초안(미저장)', async () => {
  const store = { consultLinkDrafts: { th1: { name: '박셋', phone: '010-2222-3333', channel: '네이버 톡톡', summary: '토닝 문의', createdAt: new Date() } } };
  const env = makeEnv(store);
  const r = await env.T.openFromLink({ open: 'consult', patient: '', draft: 'th1' });
  assert.equal(r.ok, true); assert.equal(r.kind, 'draft');
  assert.equal(env.els.ccNewName.value, '박셋');
  assert.equal(env.els.ccNewPhone.value, '010-2222-3333');
  assert.equal(env.els.ccNewChannel.value, '네이버 톡톡');
  assert.equal(env.els.ccNewNote.value, '토닝 문의');
  assert.equal(env.writes.length, 0, '폼 채우기만으로는 아무것도 쓰지 않는다');
  env.els.ccNewChart.value = '777';
  await env.T._newPatientFromForm();
  assert.equal(store.consultClients['777'].phone, '01022223333');
  assert.equal(env.T._state.draft.consultSection.consultNote, '[문의 · 네이버 톡톡] 토닝 문의');
  assert.equal(env.T._state.dirty, true);
  assert.ok(!('consultLinkDrafts/th1' in Object.fromEntries(env.writes.map(w => [w.path, 1]))), '초안 문서는 건드리지 않는다');
});

test('openFromLink(draft): 7일 이상이면 자동 입력 없이 안내 · 문서는 지우지 않음', async () => {
  const old = { name: '오래', phone: '01000000000', createdAt: new Date(Date.now() - 8 * 86400000) };
  const store = { consultLinkDrafts: { th2: old } };
  const env = makeEnv(store);
  const r = await env.T.openFromLink({ open: 'consult', patient: '', draft: 'th2' });
  assert.equal(r.reason, 'stale');
  assert.equal(env.els.ccNewName.value, '');
  assert.match(env.els.ccNotice.innerHTML, /7일/);
  assert.equal(store.consultLinkDrafts.th2, old);
});

test('신규 환자: 이미 다른 번호가 있는 환자는 자동으로 덮지 않는다', async () => {
  const store = { consultClients: { '9': { chartNo: '9', name: '최', phone: '01055556666', cautions: [], memos: [] } } };
  const env = makeEnv(store);
  await env.T.openFromLink({ open: 'consult', patient: '', draft: '' });
  env.els.ccNewChart.value = '9'; env.els.ccNewName.value = '최'; env.els.ccNewPhone.value = '010-1111-2222';
  await env.T._newPatientFromForm();
  assert.equal(store.consultClients['9'].phone, '01055556666');
});
