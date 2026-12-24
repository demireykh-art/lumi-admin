// 🎨 상담 차트 3층 하이라키 (2026-12-24 원장님 20:58) — 마커 + 세트 트리 footer·배지 (가짜 데이터)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const tab = fs.readFileSync(new URL('../../consult-chart-tab.js', import.meta.url), 'utf8');
const sets = fs.readFileSync(new URL('../../consult-sets-tab.js', import.meta.url), 'utf8');
const SRC = ['consult-chart-lib.js', 'consult-sets-lib.js', 'consult-sets-tab.js'].map(f => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8'));
const slice = (src, a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));

test('① 주의: 빨간 2px 박스 없음 · 비면 회색 pill · 입력칸은 + 추가(cautionOpen) 때만 · 핸들러 유지', () => {
  assert.ok(!tab.includes('.cc-caution{border:2px'), '예전 빨간 박스 제거');
  const ctx = slice(tab, 'function renderContext()', 'function roleLabel');
  assert.ok(ctx.includes('＋ 주의 추가') && ctx.includes('data-act="cautionOpen"'));
  assert.ok(/canC && S\.cautionOpen\) h \+= '<div class="cc-cin"><input id="ccCautionIn"/.test(ctx), '입력칸은 펼칠 때만');
  for (const k of ['data-act="cautionOff"', 'data-act="cautionAdd"', 'data-act="memoAdd"', 'data-act="memoPin"', 'data-act="memoDel"', 'data-act="phoneSave"']) assert.ok(tab.includes(k), k);
  assert.ok(tab.includes("eid === 'ccCautionIn') { S.cautionOpen = false; renderContext(); }"), 'Esc 닫기');
});

test('① 빈 상태: ＋ 주의 추가 는 테두리·배경 없는 회색 24px pill · 빨간 pill 은 등록된 주의에만 (B-1/2)', () => {
  assert.ok(/\.cc-cadd\{height:24px;[^}]*border:0;background:transparent;color:var\(--cc-mute\);font-size:11px/.test(tab), '빈 pill: 배경·테두리 없음');
  assert.ok(/\.cc-cpill\{[^}]*height:26px;[^}]*border-radius:999px;[^}]*color:var\(--cc-danger\);background:var\(--cc-danger-bg\);border:1px solid var\(--cc-danger-line\)/.test(tab), '등록 pill');
  const ctx = slice(tab, 'function renderContext()', 'function roleLabel');
  assert.ok(/h \+= cautions\.map\(function \(c\) \{\s*return '<span class="cc-cpill"/.test(ctx), 'cc-cpill 은 cautions 배열에서만 생성');
  assert.ok(!/cc-danger/.test(slice(tab, "'.cc-cadd{", "'.cc-cin{")), '빈 상태 규칙에 빨강 없음');
});

test('② 좌측 카드 1장 · compact 행(라벨 62px · aria-expanded) · 상시 textarea 없음', () => {
  assert.ok(tab.includes(".cc-crow-h .lb{flex:0 0 62px") && tab.includes('min-height:32px'));
  const ctx = slice(tab, 'function renderContext()', 'function roleLabel');
  assert.equal((ctx.match(/class="cc-ctx-card"/g) || []).length, 1);
  assert.ok(ctx.includes('aria-expanded'));
  // 공유 메모 textarea 는 행 본문(펼침) 안에서만 만든다
  assert.ok(/var memoBody = [\s\S]*id="ccMemoIn"/.test(ctx) && !/h \+= '[^']*id="ccMemoIn"/.test(ctx));
  assert.ok(tab.includes('data-act="phoneEdit"'), '정체성 줄 [수정]');
});

test('③ 편집창: 슬림 바 2줄 · 스크롤 본문 · 원장 메모 86px · 중립 카드 · 스텝 기본 접힘', () => {
  for (const k of ['cc-slim1', 'cc-slim2', 'id="ccEditBody"', '#ccDocMemo{min-height:86px}', '#ccNote{min-height:66px}', 'data-act="staffToggle"', 'id="ccStaffBody"'])
    assert.ok(tab.includes(k), k);
  assert.ok(tab.includes(".cc-edit-body{flex:1 1 auto;min-height:0;overflow-y:auto"));
  assert.ok(!/\.cc-role\.(doctor|consult|staff)\{border-left-color/.test(tab), '역할 창 색 바 제거');
  assert.ok(!/#eef2ff|#4338ca|#0369a1|#f0fdf4/.test(tab), '예전 파랑·보라·초록 하드코딩 없음');
});

test('④ 하단 바: Primary 는 저장 하나 · Outline/Ghost/토글 · 할인·예약금 ▾ 안에 #ccDisc·#ccDep · 가격 확인 줄', () => {
  const bar = slice(tab, '<div class="cc-stickybar" id="ccStickyBar">', "'<div class=\"cc-hint\">");
  assert.equal((bar.match(/cc-btn pri/g) || []).length, 1);
  assert.ok(bar.includes('cc-btn pri" data-act="save"') && bar.includes('cc-btn ol" data-act="copyDraft"') && bar.includes('cc-btn gh" data-act="payWaiting"'));
  assert.ok(/cc-btn tg' \+ \(paid \? ' on' : ''\) \+ '" data-act="payPaid"/.test(bar));
  assert.ok(bar.indexOf('id="ccPayAdj"') < bar.indexOf('id="ccDisc"') && bar.indexOf('id="ccDep"') < bar.indexOf('id="ccPendLine"'));
  assert.ok(!tab.includes("'.cc-btn.warn{") && !tab.includes("'.cc-btn.ok{"), '4색 경쟁 제거');
});

test('⑤ 세트 트리: ⚙ 관리·📥 는 기본 헤더에 없음 · ⭐ 최근 · 20px ＋ · 원내/숨김 배지 · manage() 로 보존', () => {
  const sh = slice(sets, 'function shell()', '// ── 편집 ──');
  assert.ok(!/h\.canEdit \? '<button[^']*data-cs="manage">⚙ 관리<\/button>' : ''/.test(sh));
  assert.ok(sh.includes('h.canEdit && S.manage ?'), '관리 버튼은 manage 모드일 때만');
  assert.ok(sets.includes('⭐ 최근 사용') && sets.includes('.cs-plus{flex:0 0 auto;width:20px;height:20px'));
  assert.ok(sets.includes("window.ConsultSetsTab = { render: render, manage: manage"));
});

test('⑤ 세트 트리 하네스: footer 노출·내부 개수 · 원내/숨김 배지 · VIP/HOT 없음 · 헤더 개수', async () => {
  const handlers = {};
  const body = { innerHTML: '' }, cnt = { textContent: '' };
  const mount = { isConnected: true, innerHTML: '', addEventListener(t, fn) { handlers[t] = fn; }, querySelector: s => (s === '#csBody' ? body : (s === '#csCount' ? cnt : null)) };
  const docs = [
    { id: 'ts_0000000001', cat: '가짜A', catOrder: 0, order: 1, name: '가짜1', range: '1회', price: 1000, visibility: '둘다', active: true },
    { id: 'ts_0000000002', cat: '가짜A', catOrder: 0, order: 2, name: '가짜2', range: '', price: null, visibility: '원내만', active: true },
    { id: 'ts_0000000003', cat: '가짜B', catOrder: 1, order: 3, name: '가짜3', range: '', price: 2000, visibility: '숨김', active: true },
    { id: 'ts_0000000004', cat: 'VIP PROGRAM', catOrder: 2, order: 4, name: '가짜VIP', price: 1, visibility: '둘다', active: true },
  ];
  const db = { collection: () => { const q = { where: () => q, async get() { return { docs: docs.map(d => ({ id: d.id, data: () => ({ ...d }) })) }; } }; return q; } };
  const ctx = { console, Promise, JSON, Date, Math, setTimeout, document: { getElementById: () => null, createElement: () => ({}), head: { appendChild() {} } }, localStorage: { getItem: () => null, setItem() {} } };
  ctx.window = ctx; ctx.db = db; vm.createContext(ctx); SRC.forEach(s => vm.runInContext(s, ctx));
  ctx.ConsultSetsTab.render(mount, { canOrder: true, canEdit: true, applyOrder() {} });
  await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0));
  assert.equal(cnt.textContent, '수가표 3개 오더');
  assert.match(body.innerHTML, /수가표 자동 연동 · 노출 1 \+ 내부 2 · 30분 내 반영/);
  assert.doesNotMatch(body.innerHTML, /VIP/);
  const click = async id => handlers.click({ target: { closest: () => ({ getAttribute: k => (k === 'data-cs' ? 'tsToggle' : id) }) }, stopPropagation() {} });
  await click('가짜A'); await click('가짜B');
  assert.match(body.innerHTML, /cs-int[^>]*>원내</);
  assert.match(body.innerHTML, /cs-int[^>]*>숨김</);
  assert.match(body.innerHTML, /class="cs-plus" data-cs="tsAdd"/);
  assert.doesNotMatch(body.innerHTML, /data-cs="manage"|data-cs="import"/);
});

test('⑥ 트리 3단 마커 (B-2/2): ▾/▸ 앞 · 카테고리 배지 11.5px 800 21px · 시술명 수 11px 700 20px · leaf 11px · ＋ aria-label="추가" · 토스트 · 추가', () => {
  const tree = slice(sets, 'function tsTreeHtml()', 'function tsBodyHtml()');
  assert.ok(/class="cs-cat"[^\n]*<span class="cs-car"[^\n]*<span class="cs-lb">' \+ esc\(c\.cat\)[^\n]*<span class="cs-cn">' \+ c\.count/.test(tree), '카테고리: 화살표 → 이름 → 배지');
  assert.ok(/class="cs-sub"[^\n]*<span class="cs-car"[^\n]*<span class="cs-lb">' \+ esc\(n\.name\)[^\n]*<span class="cs-pn">' \+ n\.count/.test(tree), '시술명: 화살표 → 이름 → 수');
  assert.ok(/\.cs-cn\{[^}]*height:21px;[^}]*font-size:11\.5px;font-weight:800/.test(sets));
  assert.ok(/\.cs-pn\{[^}]*height:20px;[^}]*font-size:11px;font-weight:700/.test(sets));
  assert.ok(sets.includes('.cs-ts.leaf .nm{font-size:11px}') && /\.cs-price\{[^}]*font-size:11px/.test(sets));
  assert.ok(sets.includes('aria-label="추가">＋</button>'));
  assert.ok(tab.includes("toast('📦 ' + o.procName + ' · 추가'"));
});
