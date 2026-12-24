#!/usr/bin/env node
/**
 * 📦 수가표 내부 오더 → Firestore treatmentSets 동기화 (2026-12-24 · 원장님 20:58 / 21:21)
 *
 * 원천: 수가표 시트 → 홈페이지 저장소 sync-price(scripts/build-internal-orders.py) 가 만든
 *       ~/.lumi-sync-price/internal-orders.json (저장소 밖 · chmod 600 · 환자 정보 없음 · 내부 메모 없음)
 * 문서: treatmentSets/{ts_xxxxxxxxxx}  — id = 'ts_' + sha1(카테고리|시술명|범위|설명)[:10] (행 번호와 무관)
 *   { id, row, order, cat, catOrder, catGrp, catVisibility, name, range, desc, label, leaf, price(null=가격 확인),
 *     priceDisplay?, vatIncluded, visibility, showInSetTree, doctor, deposit, stayMin, procMinA, procMinB, hash,
 *     active, sheetVersion, updatedAt, updatedBy:'sync:treatmentSets' (+ 숨긴 문서 retiredAt) }
 * 상태: treatmentSetsSync/state = { version, count, counts, updatedAt } — 바뀐 게 있을 때만 쓴다.
 *
 * 규칙
 *   · 세트 트리 제외(VIP PROGRAM · HOT PROGRAM, showInSetTree:false)는 만들지 않는다. 예전에 같은 id 문서가 있으면 active:false 로만 숨긴다.
 *   · reconcile: 없으면 create / hash 가 다르거나 active 가 아니면 update / 같으면 skip / 스냅샷에서 빠진 문서는 active:false(삭제 금지).
 *   · 기본 dry-run. 쓰기는 --apply 필수. 서비스 계정 project_id 가 lumiclinic-c1a95 가 아니면 중단.
 *   · 상태 문서 version 이 같으면 문서를 읽지 않고 NOCHANGE (--full 이면 전부 대조).
 *   · 대상이 0건이거나 활성 문서의 절반 넘게(>20건) 숨기게 되면 중단(시트 읽기 사고 방어, --force 로만 진행).
 *   · 시트 원문은 읽지도 쓰지도 않는다. Firestore 클라이언트 쓰기는 규칙이 막는다(allow write: if false).
 *
 * 사용 (저장소 루트 node_modules 의 firebase-admin):
 *   node scripts/sync-treatment-sets.mjs                                        # dry-run, DB 접속 없이 계획만
 *   node scripts/sync-treatment-sets.mjs --sa=~/lumi-svc.json                   # dry-run + 운영 문서 읽어 비교
 *   node scripts/sync-treatment-sets.mjs --sa=~/lumi-svc.json --apply           # 실제 쓰기
 *   옵션: --input=<internal-orders.json> --full --force
 *   에뮬레이터: FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node scripts/sync-treatment-sets.mjs --project=lumiclinic-c1a95-test --apply
 * 종료코드: 0 정상(NOCHANGE 포함) · 1 입력·가드 오류 · 2 쓰기 실패
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import os from 'node:os';

export const EXPECTED_PROJECT = 'lumiclinic-c1a95';
export const COLLECTION = 'treatmentSets';
export const STATE_PATH = ['treatmentSetsSync', 'state'];
export const SYNC_BY = 'sync:treatmentSets';
export const EXCLUDED_CATS = ['VIP PROGRAM', 'HOT PROGRAM'];
export const BATCH_MAX = 400;
export const DEFAULT_INPUT = '~/.lumi-sync-price/internal-orders.json';
const ORDER_FIELDS = ['id', 'row', 'order', 'cat', 'catOrder', 'catGrp', 'catVisibility', 'name', 'range', 'desc', 'label', 'leaf',
  'price', 'priceDisplay', 'vatIncluded', 'visibility', 'showInSetTree', 'doctor', 'deposit', 'stayMin', 'procMinA', 'procMinB', 'hash'];

const expand = p => String(p).replace(/^~(?=\/|$)/, os.homedir());

/** 세트 트리에 넣을 오더인가 (VIP·HOT 제외 — 플래그 + 카테고리 이름 둘 다 확인) */
export function inSetTree(o) {
  return !!o && o.showInSetTree !== false && !EXCLUDED_CATS.includes(String(o.cat || '').trim());
}

export function validateInternal(internal) {
  const errs = [];
  if (!internal || typeof internal !== 'object') return ['입력이 객체가 아님'];
  if (internal.schema !== 1) errs.push(`schema ${internal.schema} (1 이어야 함)`);
  if (!Array.isArray(internal.orders)) errs.push('orders 배열 없음');
  else {
    const seen = new Set();
    internal.orders.forEach((o, i) => {
      if (!o || !/^ts_[0-9a-f]{10}$/.test(String(o.id || ''))) errs.push(`orders[${i}] id 형식 오류`);
      else if (seen.has(o.id)) errs.push(`orders[${i}] id 중복 ${o.id}`);
      else seen.add(o.id);
      if (o && !o.hash) errs.push(`orders[${i}] hash 없음`);
      if (o && o.price != null && !Number.isInteger(o.price)) errs.push(`orders[${i}] price 정수 아님`);
    });
  }
  return errs;
}

/** 오더 → 문서 (화이트리스트 필드만. undefined 는 넣지 않는다) */
export function orderToDoc(o, { now, version }) {
  const d = {};
  for (const k of ORDER_FIELDS) if (o[k] !== undefined) d[k] = o[k];
  if (d.price === undefined) d.price = null;
  d.active = true;
  d.sheetVersion = version || '';
  d.updatedAt = now;
  d.updatedBy = SYNC_BY;
  return d;
}

/**
 * internal + existing{id: data} → { plan[{id, action, write?}], summary }
 *   action: create | update | skip | retire | keep_retired
 */
export function planTreatmentSets(internal, existing, { now = new Date().toISOString() } = {}) {
  existing = existing || {};
  const targets = internal.orders.filter(inSetTree);
  const excluded = internal.orders.filter(o => !inSetTree(o));
  const tid = new Set(targets.map(o => o.id));
  const plan = [];
  for (const o of targets) {
    const cur = existing[o.id];
    if (!cur) plan.push({ id: o.id, action: 'create', label: `${o.cat} › ${o.label}`, write: orderToDoc(o, { now, version: internal.version }) });
    else if (cur.hash !== o.hash || cur.active !== true) plan.push({ id: o.id, action: 'update', label: `${o.cat} › ${o.label}`, write: orderToDoc(o, { now, version: internal.version }) });
    else plan.push({ id: o.id, action: 'skip' });
  }
  for (const [id, cur] of Object.entries(existing)) {
    if (tid.has(id)) continue;
    if (cur && cur.active !== false) plan.push({ id, action: 'retire', label: `${cur.cat || ''} › ${cur.label || cur.name || ''}`, write: { active: false, retiredAt: now, updatedAt: now, updatedBy: SYNC_BY } });
    else plan.push({ id, action: 'keep_retired' });
  }
  const n = a => plan.filter(p => p.action === a).length;
  const activeBefore = Object.values(existing).filter(d => d && d.active !== false).length;
  const summary = {
    targets: targets.length, excluded: excluded.length,
    excludedVip: excluded.filter(o => o.cat === 'VIP PROGRAM').length, excludedHot: excluded.filter(o => o.cat === 'HOT PROGRAM').length,
    create: n('create'), update: n('update'), skip: n('skip'), retire: n('retire'), keepRetired: n('keep_retired'),
    activeBefore, activeAfter: targets.length,
  };
  summary.writes = summary.create + summary.update + summary.retire;
  return { plan, summary };
}

/** 대량 숨김·빈 입력 방어 */
export function guardPlan(summary, { force = false } = {}) {
  if (summary.targets === 0) return '대상 0건 — 시트 읽기 실패로 보고 중단';
  if (!force && summary.retire > 20 && summary.retire > summary.activeBefore / 2) return `활성 ${summary.activeBefore}건 중 ${summary.retire}건을 숨기게 됨 — 중단(--force 로만 진행)`;
  return '';
}

/**
 * db: firebase-admin Firestore(또는 같은 모양의 가짜). apply=false 면 읽기만.
 * 반환 { status: 'NOCHANGE'|'DRYRUN'|'APPLIED'|'GUARD', summary, plan, written }
 */
export async function runSync(db, internal, { apply = false, full = false, force = false, now = new Date().toISOString(), log = () => {} } = {}) {
  const errs = validateInternal(internal);
  if (errs.length) throw new Error('입력 오류: ' + errs.slice(0, 5).join(' · '));
  const stateRef = db.collection(STATE_PATH[0]).doc(STATE_PATH[1]);
  const targetCount = internal.orders.filter(inSetTree).length;
  if (!full) {
    const st = await stateRef.get();
    const s = st.exists ? st.data() : null;
    if (s && s.version === internal.version && s.count === targetCount) {
      return { status: 'NOCHANGE', summary: { targets: targetCount, writes: 0, version: internal.version }, plan: [], written: 0 };
    }
  }
  const snap = await db.collection(COLLECTION).get();
  const existing = {};
  snap.docs.forEach(d => { existing[d.id] = d.data(); });
  const { plan, summary } = planTreatmentSets(internal, existing, { now });
  const guard = guardPlan(summary, { force });
  if (guard) return { status: 'GUARD', guard, summary, plan, written: 0 };
  const writes = plan.filter(p => p.write);
  if (!apply) return { status: writes.length ? 'DRYRUN' : 'NOCHANGE', summary, plan, written: 0 };
  let written = 0;
  for (let i = 0; i < writes.length; i += BATCH_MAX) {
    const batch = db.batch();
    for (const p of writes.slice(i, i + BATCH_MAX)) {
      const ref = db.collection(COLLECTION).doc(p.id);
      if (p.action === 'retire') batch.update(ref, p.write);
      else batch.set(ref, p.write);
    }
    await batch.commit();
    written += Math.min(BATCH_MAX, writes.length - i);
    log(`  batch ${Math.floor(i / BATCH_MAX) + 1}: ${Math.min(BATCH_MAX, writes.length - i)}건`);
  }
  // 상태 문서: 바뀐 게 있었거나 상태가 어긋났을 때만 (변경 0 + 같은 version 이면 위에서 이미 NOCHANGE)
  const st = await stateRef.get();
  const s = st.exists ? st.data() : null;
  if (written || !s || s.version !== internal.version || s.count !== targetCount) {
    await stateRef.set({ version: internal.version, count: targetCount, counts: internal.counts || {}, updatedAt: now, updatedBy: SYNC_BY });
  }
  return { status: written ? 'APPLIED' : 'NOCHANGE', summary, plan, written };
}

export function describe(res) {
  const s = res.summary || {};
  const lines = [];
  for (const p of res.plan || []) {
    if (p.action === 'create' || p.action === 'update' || p.action === 'retire') {
      const tag = { create: '＋ 새로', update: '~ 갱신', retire: '- 숨김' }[p.action];
      const w = p.write || {};
      const price = p.action === 'retire' ? '' : (w.price == null ? ' · 가격 확인' : ` · ${Number(w.price).toLocaleString('en-US')}원`);
      lines.push(`  ${tag} ${p.id} ${p.label || ''}${price}`);
    }
  }
  if (lines.length > 40) lines.splice(30, lines.length - 35, `  … (${lines.length - 35}줄 생략)`);
  if (s.create !== undefined) {
    lines.push(`  대상 ${s.targets} (VIP ${s.excludedVip} · HOT ${s.excludedHot} 제외) · 새로 ${s.create} · 갱신 ${s.update} · 그대로 ${s.skip} · 숨김 ${s.retire} · 이미 숨김 ${s.keepRetired}`);
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  return Object.fromEntries(argv.map(a => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=') || true]; }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const APPLY = !!args.apply && !args['dry-run'];
  const EMU = process.env.FIRESTORE_EMULATOR_HOST || '';
  const SA_RAW = args.sa || args['service-account'] || process.env.GOOGLE_APPLICATION_CREDENTIALS || null;
  const SA = typeof SA_RAW === 'string' ? expand(SA_RAW) : null;
  const ALLOWED = typeof args.project === 'string' ? args.project : EXPECTED_PROJECT;
  const input = expand(typeof args.input === 'string' ? args.input : DEFAULT_INPUT);
  const now = new Date().toISOString();

  let internal;
  try { internal = JSON.parse(await readFile(input, 'utf-8')); } catch (e) { console.error(`❌ 입력 읽기 실패 ${input}: ${e.message}`); process.exit(1); }
  const errs = validateInternal(internal);
  if (errs.length) { console.error('❌ 입력 오류: ' + errs.slice(0, 5).join(' · ')); process.exit(1); }
  const tcount = internal.orders.filter(inSetTree).length;
  console.log(`📦 treatmentSets 동기화 — 내부 오더 ${internal.orders.length} · 세트 트리 ${tcount} · version ${internal.version}  [${APPLY ? 'APPLY' : 'DRY-RUN'}]${EMU ? ' (에뮬레이터 ' + EMU + ')' : ''}`);

  if (!SA && !EMU) {
    if (APPLY) { console.error('❌ --apply 에는 --sa=<서비스 계정 키>(또는 GOOGLE_APPLICATION_CREDENTIALS) 나 FIRESTORE_EMULATOR_HOST 가 필요합니다.'); process.exit(1); }
    const r = planTreatmentSets(internal, {}, { now });
    console.log(describe({ ...r, plan: r.plan.slice(0, 10) }));
    console.log('✅ dry-run(DB 접속 없음, 빈 DB 기준): 쓰기 0건');
    return;
  }
  const { default: admin } = await import('firebase-admin');
  if (EMU) {
    if (ALLOWED === EXPECTED_PROJECT) { console.error('❌ 에뮬레이터는 --project=lumiclinic-c1a95-test 처럼 운영과 다른 프로젝트 ID 로'); process.exit(1); }
    admin.initializeApp({ projectId: ALLOWED });
  } else {
    let svc;
    try { svc = JSON.parse(await readFile(SA, 'utf-8')); } catch (e) { console.error(`❌ 서비스 계정 키 읽기 실패 ${SA}: ${e.message}`); process.exit(1); }
    if (svc.project_id !== ALLOWED) { console.error(`❌ 서비스 계정 프로젝트(${svc.project_id}) ≠ 대상(${ALLOWED})`); process.exit(1); }
    admin.initializeApp({ credential: admin.credential.cert(svc), projectId: svc.project_id });
  }
  const db = admin.firestore();
  let res;
  try {
    res = await runSync(db, internal, { apply: APPLY, full: !!args.full, force: !!args.force, now, log: m => console.log(m) });
  } catch (e) { console.error('❌ 동기화 실패: ' + (e && e.message || e)); process.exit(2); }
  if (res.status === 'GUARD') { console.log(describe(res)); console.error('❌ ' + res.guard); process.exit(1); }
  if (res.status === 'NOCHANGE') { console.log(`NOCHANGE treatmentSets ${res.summary.targets}건 · version ${internal.version}`); return; }
  console.log(describe(res));
  console.log(res.status === 'APPLIED' ? `✅ 반영 ${res.written}건` : `✅ dry-run: 쓸 문서 ${res.summary.writes}건 — 쓰기 0건 (반영은 --apply)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error('❌', e?.message || e); process.exit(2); });
}
