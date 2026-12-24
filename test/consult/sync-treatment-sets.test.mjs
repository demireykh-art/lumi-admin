// 📦 scripts/sync-treatment-sets.mjs — 가짜 db 로 reconcile·VIP/HOT 제외·멱등·dry-run 확인 (네트워크 없음 · 가짜 데이터)
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSync, planTreatmentSets, validateInternal, inSetTree, guardPlan, COLLECTION, SYNC_BY } from '../../scripts/sync-treatment-sets.mjs';

function ord(i, cat, name, range, price, extra = {}) {
  const id = 'ts_' + String(i).padStart(10, '0').replace(/\d/g, d => 'abcdef0123'[d]);
  return { id, row: i + 1, order: i, cat, catOrder: 0, catGrp: 'MAIN', catVisibility: '둘다', name, range, desc: '', label: `${name} ${range}`.trim(),
    leaf: range || '(기본)', price, vatIncluded: true, visibility: '둘다', showInSetTree: true, doctor: '', deposit: false, stayMin: null,
    procMinA: null, procMinB: null, hash: 'h' + i + ':' + price, ...extra };
}
function internal(version = 'v1', mutate) {
  const orders = [
    ord(1, '가짜 분류A', '가짜 시술 1', '1회', 100000),
    ord(2, '가짜 분류A', '가짜 시술 1', '3회', 270000),
    ord(3, '가짜 분류B', '가짜 시술 2', '', 50000),
    ord(4, '가짜 분류B', '가짜 시술 3', '1cc', null),
    ord(5, '가짜 분류B', '가짜 시술 4', '1회', 80000, { visibility: '숨김', priceDisplay: '80,000원~' }),
    ord(6, 'VIP PROGRAM', '가짜 VIP', '전체', 1000000, { showInSetTree: false, visibility: '숨김' }),
    ord(7, 'VIP PROGRAM', '가짜 VIP', '일부', 500000, { showInSetTree: false, visibility: '숨김' }),
    ord(8, 'HOT PROGRAM', '가짜 HOT', '1회', 10000, { showInSetTree: false, visibility: '숨김' }),
    ord(9, 'HOT PROGRAM', '가짜 HOT 플래그없음', '1회', 10000, { visibility: '숨김' }),   // 플래그가 빠져도 카테고리로 제외
  ];
  const x = { schema: 1, version, counts: { total: orders.length }, orders };
  if (mutate) mutate(x);
  return x;
}

function fakeDb(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]));
  const stats = { reads: 0, writes: 0, commits: 0 };
  const ref = (col, id) => ({
    path: `${col}/${id}`, id,
    async get() { stats.reads++; const v = store.get(`${col}/${id}`); return { exists: !!v, id, data: () => structuredClone(v) }; },
    async set(d) { stats.writes++; store.set(`${col}/${id}`, structuredClone(d)); },
  });
  return {
    store, stats,
    collection(col) {
      return {
        doc: id => ref(col, id),
        async get() {
          const docs = [...store.entries()].filter(([k]) => k.startsWith(col + '/') && k.split('/').length === 2)
            .map(([k, v]) => ({ id: k.split('/')[1], data: () => structuredClone(v) }));
          stats.reads += docs.length || 1;
          return { docs, size: docs.length };
        },
      };
    },
    batch() {
      const ops = [];
      return {
        set(r, d) { ops.push(() => store.set(r.path, structuredClone(d))); },
        update(r, d) { ops.push(() => { if (!store.has(r.path)) throw new Error('NOT_FOUND ' + r.path); store.set(r.path, { ...store.get(r.path), ...structuredClone(d) }); }); },
        async commit() { stats.commits++; ops.forEach(f => { f(); stats.writes++; }); },
      };
    },
  };
}
const docsOf = db => [...db.store.entries()].filter(([k]) => k.startsWith(COLLECTION + '/')).map(([k, v]) => ({ id: k.split('/')[1], ...v }));
const NOW = '2026-12-24T12:00:00.000Z';

test('입력 검증 · 세트 트리 판정', () => {
  assert.deepEqual(validateInternal(internal()), []);
  assert.ok(validateInternal({ schema: 2, orders: [] }).length);
  assert.ok(validateInternal(internal('v', x => { x.orders[1].id = x.orders[0].id; })).some(e => /중복/.test(e)));
  assert.equal(inSetTree({ cat: 'VIP PROGRAM' }), false);
  assert.equal(inSetTree({ cat: ' HOT PROGRAM ', showInSetTree: true }), false);
  assert.equal(inSetTree({ cat: '색소', showInSetTree: false }), false);
  assert.equal(inSetTree({ cat: '색소' }), true);
});

test('create — 빈 DB → 대상 5건만 생성, VIP·HOT 4건은 만들지 않음', async () => {
  const db = fakeDb();
  const r = await runSync(db, internal(), { apply: true, now: NOW });
  assert.equal(r.status, 'APPLIED');
  assert.equal(r.summary.create, 5);
  assert.equal(r.summary.excludedVip, 2);
  assert.equal(r.summary.excludedHot, 2);
  const docs = docsOf(db);
  assert.equal(docs.length, 5);
  assert.ok(docs.every(d => d.active === true && d.updatedBy === SYNC_BY && d.updatedAt === NOW && d.sheetVersion === 'v1'));
  assert.ok(!docs.some(d => /VIP|HOT/.test(d.cat)));
  const pend = docs.find(d => d.name === '가짜 시술 3');
  assert.equal(pend.price, null);                         // 가격 빈칸 = null (0원 아님)
  assert.equal(docs.find(d => d.name === '가짜 시술 4').priceDisplay, '80,000원~');
  assert.equal(db.store.get('treatmentSetsSync/state').count, 5);
});

test('2회 멱등 — 같은 version 이면 쓰기 0 (NOCHANGE), --full 대조여도 쓰기 0', async () => {
  const db = fakeDb();
  await runSync(db, internal(), { apply: true, now: NOW });
  const w0 = db.stats.writes;
  const r2 = await runSync(db, internal(), { apply: true, now: '2026-12-24T12:30:00.000Z' });
  assert.equal(r2.status, 'NOCHANGE');
  assert.equal(db.stats.writes, w0);
  const r3 = await runSync(db, internal(), { apply: true, full: true, now: '2026-12-24T13:00:00.000Z' });
  assert.equal(r3.status, 'NOCHANGE');
  assert.equal(r3.summary.skip, 5);
  assert.equal(db.stats.writes, w0);
});

test('update · skip — 가격 1건 변경(hash 변경)만 갱신', async () => {
  const db = fakeDb();
  await runSync(db, internal(), { apply: true, now: NOW });
  const next = internal('v2', x => { x.orders[0].price = 110000; x.orders[0].hash = 'h1:110000'; });
  const r = await runSync(db, next, { apply: true, now: '2026-12-24T12:30:00.000Z' });
  assert.equal(r.summary.update, 1);
  assert.equal(r.summary.skip, 4);
  assert.equal(r.written, 1);
  const d = docsOf(db).find(x => x.name === '가짜 시술 1' && x.range === '1회');
  assert.equal(d.price, 110000);
  assert.equal(d.sheetVersion, 'v2');
});

test('soft-retire — 스냅샷에서 빠진 문서·예전 VIP 문서는 active:false (삭제 없음), 다시 나타나면 되살림', async () => {
  const oldVip = internal().orders[5];
  const db = fakeDb({ [`${COLLECTION}/${oldVip.id}`]: { ...oldVip, active: true } });
  await runSync(db, internal(), { apply: true, now: NOW });
  assert.equal(db.store.get(`${COLLECTION}/${oldVip.id}`).active, false);
  const gone = internal('v2', x => { x.orders.splice(2, 1); });
  const r = await runSync(db, gone, { apply: true, now: '2026-12-24T12:30:00.000Z' });
  assert.equal(r.summary.retire, 1);
  const docs = docsOf(db);
  assert.equal(docs.length, 6);                            // 지우지 않는다 (5 + 예전 VIP 1)
  assert.equal(docs.filter(d => d.active === true).length, 4);
  const back = await runSync(db, internal('v3'), { apply: true, now: '2026-12-24T13:00:00.000Z' });
  assert.equal(back.summary.update, 1);
  assert.equal(docsOf(db).filter(d => d.active === true).length, 5);
  assert.equal(db.store.get(`${COLLECTION}/${oldVip.id}`).active, false);
});

test('--apply 없으면 쓰기 0 (DRYRUN)', async () => {
  const db = fakeDb();
  const r = await runSync(db, internal(), { apply: false, now: NOW });
  assert.equal(r.status, 'DRYRUN');
  assert.equal(r.summary.writes, 5);
  assert.equal(db.stats.writes, 0);
  assert.equal(db.store.size, 0);
});

test('가드 — 대상 0건 · 대량 숨김이면 중단', async () => {
  assert.match(guardPlan({ targets: 0, retire: 0, activeBefore: 0 }), /0건/);
  assert.match(guardPlan({ targets: 10, retire: 100, activeBefore: 145 }), /숨기게/);
  assert.equal(guardPlan({ targets: 10, retire: 100, activeBefore: 145 }, { force: true }), '');
  const existing = {};
  for (let i = 0; i < 40; i++) existing['ts_' + String(i).padStart(10, 'f')] = { active: true, hash: 'x' };
  const db = fakeDb(Object.fromEntries(Object.entries(existing).map(([k, v]) => [`${COLLECTION}/${k}`, v])));
  const r = await runSync(db, internal(), { apply: true, now: NOW });
  assert.equal(r.status, 'GUARD');
  assert.equal(db.stats.writes, 0);
});

test('planTreatmentSets 는 순수 — 입력 불변', () => {
  const x = internal(); const before = JSON.stringify(x);
  planTreatmentSets(x, {}, { now: NOW });
  assert.equal(JSON.stringify(x), before);
});
