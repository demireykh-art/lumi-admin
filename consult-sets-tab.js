/* ===========================================================
   consult-sets-tab.js — 「🩺 상담 차트」 세트 미리보기 패널 (2026-12-22 · Phase 2 2/2)
   -----------------------------------------------------------
   · consult-chart-tab.js 4번째 열 레일(#ccSetsRail) 안 #ccSetsMount 에 그려진다(12/24 4단 레이아웃) — render(el, host).
   · 순수 로직은 consult-sets-lib.js (window.ConsultSetsLib).
   · 데이터: consultSets/{setId} — 로그인 후 1회 읽기(클라이언트 정렬, orderBy 색인 없음).
   · 카테고리 아코디언(시그니처만 펼침) · 검색 · [+ 오더] 원탭 · 단가 미입력 '가격 확인' 배지.
   · 편집(원장·상담 권한, host.canEdit): 이름·코드·단가·VAT·순서·활성·메모·구성(수가표 오더·진단 태그·텍스트) → consultSets 저장(updatedBy/At).
   · 📥 베가스 코드 붙여넣기 모달: ConsultSetsLib.parseFeeCodeTable → 고른 분류·하위 묶음에 **없는 ID 만** 새로 만든다(기존 세트 덮어쓰기 없음).
   ⛔ 환자 정보는 이 패널·컬렉션에 들어가지 않는다.
   =========================================================== */
(function () {
  'use strict';
  if (window.ConsultSetsTab) return;
  var SL = window.ConsultSetsLib;
  var CL = window.ConsultChartLib;

  var S = {
    sets: [], loaded: false, loading: null, err: '',
    q: '', open: { '시그니처': true }, selId: '', edit: null, manage: false,
    el: null, host: null, imp: null
  };

  /* eslint-disable no-undef */
  function dbx() { try { return typeof db !== 'undefined' ? db : null; } catch (_) { return null; } }
  /* eslint-enable no-undef */
  function esc(s) { return CL ? CL.esc(s) : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function won(n) { return CL ? CL.won(n) : String(n); }
  function H() { return S.host || {}; }
  function toast(m) { if (H().toast) H().toast(m); }
  async function ask(m) { return H().ask ? H().ask(m) : window.confirm(m); }
  function byName() { return H().by ? H().by() : 'staff'; }
  function findSet(id) { for (var i = 0; i < S.sets.length; i++) if (S.sets[i].id === id) return S.sets[i]; return null; }
  /** 같은 베가스 코드를 쓰는 다른 세트 (코드 비교는 대소문자 무시) */
  function findByCode(code, exceptId) {
    var c = String(code || '').trim().toLowerCase();
    if (!c) return null;
    for (var i = 0; i < S.sets.length; i++) if (S.sets[i].id !== exceptId && String(S.sets[i].code || '').trim().toLowerCase() === c) return S.sets[i];
    return null;
  }

  function injectStyle() {
    if (document.getElementById('csStyle')) return;
    var st = document.createElement('style');
    st.id = 'csStyle';
    st.textContent = ''
      + '.cs-panel{border:1px solid #e5e7eb;border-radius:10px;padding:8px;margin:0 0 12px;background:#fafafa}'
      + '.cs-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}'
      + '.cs-head b{font-size:.9rem}'
      + '.cs-in{flex:1;min-width:120px;padding:6px 8px;border:1px solid #d1d5db;border-radius:8px;font-size:.85rem;box-sizing:border-box}'
      + '.cs-btn{padding:5px 10px;border:1px solid #d1d5db;border-radius:8px;background:#fff;font-size:.8rem;cursor:pointer}'
      + '.cs-btn.pri{background:#2563eb;border-color:#2563eb;color:#fff}'
      + '.cs-btn.on{background:#eef2ff;border-color:#6366f1}'
      + '.cs-cat,.cs-sub{display:flex;width:100%;justify-content:space-between;align-items:center;border:0;background:none;padding:6px 4px;font-size:.85rem;font-weight:700;cursor:pointer;text-align:left}'
      + '.cs-sub{font-weight:600;padding-left:14px;color:#374151}'
      + '.cs-list{padding-left:6px}'
      + '.cs-row{display:flex;gap:6px;align-items:center;padding:3px 0}'
      + '.cs-name{flex:1;min-width:0;border:0;background:none;text-align:left;padding:4px;font-size:.84rem;cursor:pointer;border-radius:6px}'
      + '.cs-name.sel{background:#eef2ff}'
      + '.cs-code{color:#6b7280;font-size:.75rem;margin-left:4px}'
      + '.cs-pend{display:inline-block;background:#fef3c7;color:#92400e;border-radius:6px;padding:0 6px;font-size:.72rem;margin-left:4px;font-weight:600}'
      + '.cs-off{display:inline-block;background:#e5e7eb;color:#4b5563;border-radius:6px;padding:0 6px;font-size:.72rem;margin-left:4px}'
      + '.cs-empty{color:#9ca3af;font-size:.8rem;padding:4px 18px}'
      + '.cs-box{border:1px solid #e5e7eb;background:#fff;border-radius:8px;padding:8px;margin:6px 0}'
      + '.cs-box .ln{font-size:.82rem;margin:2px 0}'
      + '.cs-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}'
      + '.cs-lbl{display:block;font-size:.72rem;color:#6b7280;margin-bottom:2px}'
      + '.cs-muted{color:#6b7280;font-size:.78rem}'
      + '.cs-modal{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:10050;display:flex;align-items:center;justify-content:center;padding:16px}'
      + '.cs-modal .card{background:#fff;border-radius:12px;max-width:720px;width:100%;max-height:90vh;overflow:auto;padding:16px}'
      + '.cs-modal textarea{width:100%;min-height:140px;box-sizing:border-box;font-family:monospace;font-size:.78rem}'
      + '.cs-modal table{width:100%;border-collapse:collapse;font-size:.78rem}.cs-modal td,.cs-modal th{border-bottom:1px solid #eee;padding:3px 4px;text-align:left}'
      + '@media (max-width:767.98px){'
      +   '.cs-panel{padding:8px}'
      +   '.cs-btn,.cs-cat,.cs-sub,.cs-name,.cs-in{min-height:48px}'
      +   '.cs-row{gap:8px}'
      +   '.cs-grid{grid-template-columns:1fr}'
      +   '.cs-modal{padding:8px}.cs-modal .card{padding:16px;max-height:94vh}'
      + '}';
    document.head.appendChild(st);
  }

  // ── 데이터 ──
  async function load(force) {
    if (S.loaded && !force) return;
    if (S.loading && !force) return S.loading;
    var d = dbx();
    if (!d) { S.err = 'DB 없음'; return; }
    S.loading = (async function () {
      try {
        var snap = await d.collection('consultSets').get();
        S.sets = snap.docs.map(function (x) { return SL.normalizeSet(x.data(), x.id); });
        S.err = '';
        S.loaded = true;
      } catch (e) {
        S.err = (e && e.code === 'permission-denied') ? '세트 규칙 미배포(consultSets) — 잠시 뒤 다시 시도' : ('세트 불러오기 실패: ' + (e && e.message || e));
        console.warn('[consultSets]', e && e.message || e);
      } finally { S.loading = null; }
    })();
    await S.loading;
    draw();
  }

  // ── 그리기 ──
  function badges(s) {
    return (SL.setNeedsPrice(s) ? '<span class="cs-pend">가격 확인</span>' : '<span class="cs-code">' + (s.price != null && !s.items.some(function (i) { return i.kind === 'order'; }) ? won(s.price) + '원' : '') + '</span>')
      + (s.active === false ? '<span class="cs-off">꺼짐</span>' : '');
  }
  function rowHtml(s) {
    var h = H();
    return '<div class="cs-row"><button type="button" class="cs-name' + (S.selId === s.id ? ' sel' : '') + '" data-cs="pick" data-id="' + esc(s.id) + '">'
      + esc(s.name) + (s.code ? '<span class="cs-code">' + esc(s.code) + '</span>' : '') + badges(s) + '</button>'
      + (h.canOrder && s.active !== false ? '<button type="button" class="cs-btn pri" data-cs="add" data-id="' + esc(s.id) + '" title="오더에 추가">＋ 오더</button>' : '')
      + '</div>' + (S.selId === s.id ? detailHtml(s) : '');
  }
  function detailHtml(s) {
    if (S.edit && S.edit.id === s.id) return editHtml();
    var items = s.items || [];
    var h = '<div class="cs-box">';
    h += '<div class="ln"><b>' + esc(s.name) + '</b> ' + (s.code ? '<span class="cs-code">' + esc(s.code) + '</span>' : '') + '</div>';
    h += '<div class="ln">단가: ' + (s.price == null ? '<span class="cs-pend">가격 확인</span>' : won(s.price) + '원') + ' · ' + (s.vatIncluded === false ? '비과세' : (s.vatIncluded === true ? '과세(VAT 포함)' : 'VAT 미정')) + '</div>';
    h += items.length ? items.map(function (it) {
      if (it.kind === 'order') return '<div class="ln">· 오더 ' + esc(it.procName || it.code || '(이름 없음)') + (it.qty > 1 ? ' ×' + it.qty : '') + ' — ' + (it.price == null ? '<span class="cs-pend">가격 확인</span>' : won(it.price) + '원') + '</div>';
      if (it.kind === 'diagnosis') return '<div class="ln">· 진단 #' + esc(it.tag) + '</div>';
      return '<div class="ln">· 노트 ' + esc(it.text.split('\n')[0]) + '</div>';
    }).join('') : '<div class="cs-muted">구성 없음 — 세트 자체가 오더 1건으로 들어갑니다</div>';
    if (s.memo) h += '<div class="ln cs-muted">📝 ' + esc(s.memo) + '</div>';
    if (s.feeScheduleRef) h += '<div class="ln cs-muted">수가표 참고: ' + esc(s.feeScheduleRef) + '</div>';
    h += '<div class="cs-row" style="justify-content:flex-end">'
      + (H().canOrder && s.active !== false ? '<button type="button" class="cs-btn pri" data-cs="add" data-id="' + esc(s.id) + '">＋ 오더 추가</button>' : '')
      + (H().canEdit ? '<button type="button" class="cs-btn" data-cs="edit" data-id="' + esc(s.id) + '">✏️ 편집</button>' : '')
      + '</div></div>';
    return h;
  }
  function opt(v, label, cur) { return '<option value="' + esc(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function editHtml() {
    var e = S.edit;
    var info = SL.catInfo(e.cat);
    var h = '<div class="cs-box" data-cs-edit="1">';
    h += '<div class="cs-grid">'
      + '<div><label class="cs-lbl">세트명</label><input class="cs-in" data-f="name" value="' + esc(e.name) + '"></div>'
      + '<div><label class="cs-lbl">코드(20자)</label><input class="cs-in" data-f="code" maxlength="20" value="' + esc(e.code) + '"' + (e.isNew ? '' : ' readonly title="문서 ID 가 고정이라 코드는 새 세트로 만드세요"') + '></div>'
      + '<div><label class="cs-lbl">분류</label><select class="cs-in" data-f="cat"' + (e.isNew ? '' : ' disabled') + '>' + SL.CATEGORIES.map(function (c) { return opt(c.cat, c.cat, e.cat); }).join('') + '</select></div>'
      + '<div><label class="cs-lbl">하위 묶음</label><select class="cs-in" data-f="sub">' + opt('', '(없음)', e.sub) + (info ? info.subs.map(function (x) { return opt(x, x, e.sub); }).join('') : '') + '</select></div>'
      + '<div><label class="cs-lbl">단가(원, VAT 포함 합계 · 비우면 가격 확인)</label><input class="cs-in" data-f="price" inputmode="numeric" value="' + (e.price == null ? '' : won(e.price)) + '" placeholder="가격 확인"></div>'
      + '<div><label class="cs-lbl">과세</label><select class="cs-in" data-f="vatIncluded">' + opt('', '미정', e.vatIncluded == null ? '' : String(e.vatIncluded)) + opt('true', '과세(VAT 포함)', String(e.vatIncluded)) + opt('false', '비과세', String(e.vatIncluded)) + '</select></div>'
      + '<div><label class="cs-lbl">순서</label><input class="cs-in" data-f="order" inputmode="numeric" value="' + esc(e.order) + '"></div>'
      + '<div><label class="cs-lbl">활성</label><select class="cs-in" data-f="active">' + opt('true', '켜짐', String(e.active)) + opt('false', '꺼짐(목록에서 숨김)', String(e.active)) + '</select></div>'
      + '</div>';
    h += '<div style="margin-top:6px"><label class="cs-lbl">메모</label><input class="cs-in" style="width:100%" data-f="memo" value="' + esc(e.memo) + '"></div>';
    h += '<div style="margin-top:6px"><label class="cs-lbl">구성 (비우면 세트 자체가 오더 1건)</label>';
    h += e.items.length ? e.items.map(function (it, i) {
      var label = it.kind === 'order' ? '오더 ' + (it.procName || it.code) : (it.kind === 'diagnosis' ? '진단 #' + it.tag : '노트 ' + it.text.split('\n')[0]);
      return '<div class="cs-row"><span style="flex:1;font-size:.82rem">' + esc(label) + '</span>'
        + (it.kind === 'order' ? '<input class="cs-in" style="max-width:120px" data-item-price="' + i + '" inputmode="numeric" value="' + (it.price == null ? '' : won(it.price)) + '" placeholder="가격 확인">' : '')
        + '<button type="button" class="cs-btn" data-cs="itemDel" data-id="' + i + '">×</button></div>';
    }).join('') : '<div class="cs-muted">구성 없음</div>';
    h += '<div class="cs-row"><input class="cs-in" id="csItemQ" placeholder="🔍 수가표에서 오더 추가" autocomplete="off"></div><div id="csItemRes"></div>';
    h += '<div class="cs-row"><input class="cs-in" id="csItemText" placeholder="노트 줄 또는 #진단태그" autocomplete="off"><button type="button" class="cs-btn" data-cs="itemText">추가</button></div>';
    h += '</div>';
    h += '<div class="cs-row" style="justify-content:flex-end;margin-top:6px"><button type="button" class="cs-btn" data-cs="editCancel">취소</button><button type="button" class="cs-btn pri" data-cs="editSave">💾 세트 저장</button></div>';
    h += '</div>';
    return h;
  }
  function groupHtml(g) {
    var open = !!S.open[g.cat];
    var h = '<button type="button" class="cs-cat" data-cs="toggle" data-id="' + esc(g.cat) + '"><span>' + esc(g.cat) + ' <span class="cs-code">' + g.count + '</span></span><span>' + (open ? '▾' : '▸') + '</span></button>';
    if (!open) return h;
    h += '<div class="cs-list">';
    h += g.direct.map(rowHtml).join('');
    g.subs.forEach(function (sg) {
      var key = g.cat + '|' + sg.sub, so = !!S.open[key];
      h += '<button type="button" class="cs-sub" data-cs="toggle" data-id="' + esc(key) + '"><span>' + esc(sg.sub) + ' <span class="cs-code">' + sg.sets.length + '</span></span><span>' + (so ? '▾' : '▸') + '</span></button>';
      if (!so) return;
      h += sg.sets.length ? sg.sets.map(rowHtml).join('') : '<div class="cs-empty">비어 있음' + (H().canEdit ? ' — 원장·실장이 채워 주세요' : '') + '</div>';
      if (S.manage && H().canEdit) h += '<div class="cs-row" style="padding-left:18px"><button type="button" class="cs-btn" data-cs="new" data-cat="' + esc(g.cat) + '" data-sub="' + esc(sg.sub) + '">＋ 세트 추가</button></div>';
    });
    if (!g.direct.length && !g.subs.length) h += '<div class="cs-empty">비어 있음</div>';
    if (S.manage && H().canEdit && g.cat !== '기타') h += '<div class="cs-row"><button type="button" class="cs-btn" data-cs="new" data-cat="' + esc(g.cat) + '" data-sub="">＋ ' + esc(g.cat) + ' 세트 추가</button></div>';
    h += '</div>';
    return h;
  }
  function bodyHtml() {
    if (S.err) return '<div class="cs-muted" style="color:#b45309">⚠ ' + esc(S.err) + '</div>';
    if (!S.loaded) return '<div class="cs-muted">세트 불러오는 중…</div>';
    var list = S.sets.slice();
    if (S.edit && S.edit.isNew && !findSet(S.edit.id)) list.push(SL.normalizeSet(S.edit, S.edit.id));
    if (S.q.trim()) {
      var res = SL.searchSets(list, S.q, 30);
      return res.length ? res.map(function (s) { return '<div class="cs-muted" style="margin-top:4px">' + esc(s.cat) + (s.sub ? ' › ' + esc(s.sub) : '') + '</div>' + rowHtml(s); }).join('') : '<div class="cs-muted">검색 결과 없음</div>';
    }
    var empty = !list.length ? '<div class="cs-muted" id="csEmpty" style="margin:4px 0 8px">세트가 아직 등록되지 않았습니다.' + (H().canEdit ? ' ⚙ 관리에서 추가하거나 베가스 코드를 붙여넣어 주세요.' : '') + '</div>' : '';
    return empty + SL.buildAccordion(list, { includeInactive: S.manage }).map(groupHtml).join('');
  }
  function draw() {
    var el = S.el;
    if (!el || !el.isConnected) return;
    var body = el.querySelector('#csBody');
    if (body) body.innerHTML = bodyHtml();
  }
  function shell() {
    var h = H();
    return '<div class="cs-panel">'
      + '<div class="cs-head"><b>📦 세트</b><input type="search" class="cs-in" id="csQ" placeholder="세트명·코드·분류 검색" autocomplete="off" value="' + esc(S.q) + '">'
      + (h.canEdit ? '<button type="button" class="cs-btn' + (S.manage ? ' on' : '') + '" data-cs="manage">⚙ 관리</button>' : '')
      + (h.canEdit && S.manage ? '<button type="button" class="cs-btn" data-cs="import">📥 베가스 코드 붙여넣기</button>' : '')
      + '<button type="button" class="cs-btn" data-cs="reload" title="세트 다시 불러오기">↻</button></div>'
      + '<div id="csBody"></div></div>';
  }

  // ── 편집 ──
  function startEdit(s, isNew) {
    S.edit = JSON.parse(JSON.stringify(s));
    S.edit.isNew = !!isNew;
    S.selId = s.id;
  }
  function absorbEdit() {
    var e = S.edit, box = S.el && S.el.querySelector('[data-cs-edit]');
    if (!e || !box) return;
    var f = function (k) { var x = box.querySelector('[data-f="' + k + '"]'); return x ? x.value : undefined; };
    if (f('name') !== undefined) e.name = f('name').trim();
    if (e.isNew && f('code') !== undefined) e.code = f('code').trim();
    if (e.isNew && f('cat') !== undefined) e.cat = f('cat');
    if (f('sub') !== undefined) e.sub = f('sub');
    var p = f('price');
    if (p !== undefined) { var n = SL.parseMoney(p); e.price = n == null || isNaN(n) ? null : n; }
    var v = f('vatIncluded'); e.vatIncluded = v === 'true' ? true : (v === 'false' ? false : null);
    if (f('order') !== undefined) e.order = Number(String(f('order')).replace(/[^\d.\-]/g, '')) || 0;
    e.active = f('active') !== 'false';
    if (f('memo') !== undefined) e.memo = f('memo');
    var ips = box.querySelectorAll('[data-item-price]');
    for (var i = 0; i < ips.length; i++) {
      var idx = Number(ips[i].getAttribute('data-item-price')), m = SL.parseMoney(ips[i].value);
      if (e.items[idx]) e.items[idx].price = m == null || isNaN(m) ? null : m;
    }
  }
  async function saveEdit() {
    absorbEdit();
    var e = S.edit; if (!e) return;
    var d = dbx(); if (!d) return;
    var s = SL.normalizeSet(e, e.isNew ? SL.setIdFor(e.cat, e.code, e.name, e.sub) : e.id);
    var errs = SL.validateSet(s);
    if (errs.length) { alert('세트를 저장할 수 없어요: ' + errs.join(', ')); return; }
    if (e.isNew && findSet(s.id)) { alert('같은 ID 의 세트가 이미 있어요(' + s.id + '). 코드를 바꾸거나 기존 세트를 편집하세요.'); return; }
    var dup = e.isNew ? findByCode(s.code, s.id) : null;
    if (dup) { alert('코드 ' + s.code + ' 는 이미 「' + dup.cat + ' › ' + dup.name + '」 세트가 쓰고 있어요.'); return; }
    var docData = { cat: s.cat, sub: s.sub, name: s.name, code: s.code, order: s.order, active: s.active, price: s.price, vatIncluded: s.vatIncluded,
      feeScheduleRef: s.feeScheduleRef, items: s.items, memo: s.memo, updatedAt: new Date().toISOString(), updatedBy: byName() };
    try {
      await d.collection('consultSets').doc(s.id).set(docData, { merge: true });
      var cur = findSet(s.id);
      var saved = SL.normalizeSet(docData, s.id);
      if (cur) S.sets[S.sets.indexOf(cur)] = saved; else S.sets.push(saved);
      S.edit = null; S.selId = s.id;
      toast('📦 세트 저장됨');
      draw();
    } catch (err) { alert('세트 저장 실패: ' + (err && err.message || err)); }
  }
  function renderItemResults() {
    var res = S.el && S.el.querySelector('#csItemRes'), inp = S.el && S.el.querySelector('#csItemQ');
    if (!res || !inp) return;
    var q = inp.value.trim();
    var procs = (H().procs && H().procs()) || [];
    if (!q) { res.innerHTML = ''; return; }
    var list = CL ? CL.searchProcs(procs, q, H().displayName, 8) : [];
    res.innerHTML = list.length ? list.map(function (p) {
      return '<button type="button" class="cs-btn" style="display:block;width:100%;text-align:left;margin:2px 0" data-cs="itemProc" data-id="' + esc(p.procId) + '">' + esc(H().displayName ? H().displayName(p) : p.name) + ' · ' + won(p.price) + '원</button>';
    }).join('') : '<div class="cs-muted">수가표 결과 없음</div>';
  }

  // ── 베가스 코드 붙여넣기 ──
  function openImport() {
    closeImport();
    S.imp = { result: null, cat: '운영', sub: '' };
    var m = document.createElement('div');
    m.className = 'cs-modal'; m.id = 'csImportModal';
    m.innerHTML = '<div class="card" role="dialog" aria-label="베가스 코드 붙여넣기">'
      + '<b>📥 베가스 기타비급여코드 붙여넣기</b>'
      + '<div class="cs-muted" style="margin:6px 0">베가스 설정 › 기타비급여코드 목록을 엑셀로 내려받아 표를 복사해 붙여넣거나 CSV 를 붙여넣으세요. 헤더(코드·명칭·단가·VAT·과세 …)가 있어야 합니다. '
      + '단가 = 공급가, VAT = 부가세액 → 세트 단가 = 합계. 이미 있는 세트(같은 ID)는 건드리지 않습니다. 환자 정보는 붙여넣지 마세요.</div>'
      + '<textarea id="csImpText" placeholder="코드\t명칭\t단가\tVAT\t과세"></textarea>'
      + '<div class="cs-grid" style="margin-top:6px"><div><label class="cs-lbl">분류</label><select class="cs-in" id="csImpCat">' + SL.CATEGORIES.map(function (c) { return opt(c.cat, c.cat, '운영'); }).join('') + '</select></div>'
      + '<div><label class="cs-lbl">하위 묶음</label><select class="cs-in" id="csImpSub"></select></div></div>'
      + '<div id="csImpPrev" style="margin-top:8px"></div>'
      + '<div class="cs-row" style="justify-content:flex-end;margin-top:8px"><button type="button" class="cs-btn" data-csi="close">닫기</button><button type="button" class="cs-btn" data-csi="parse">미리보기</button><button type="button" class="cs-btn pri" data-csi="apply">새 세트로 가져오기</button></div>'
      + '</div>';
    document.body.appendChild(m);
    fillImpSub();
    m.addEventListener('click', onImportClick);
    m.querySelector('#csImpCat').addEventListener('change', function () { fillImpSub(); previewImport(); });
    m.querySelector('#csImpSub').addEventListener('change', previewImport);
  }
  function closeImport() { var m = document.getElementById('csImportModal'); if (m) m.remove(); S.imp = null; }
  function fillImpSub() {
    var cat = document.getElementById('csImpCat').value, info = SL.catInfo(cat);
    document.getElementById('csImpSub').innerHTML = opt('', '(없음)', '') + (info ? info.subs.map(function (x) { return opt(x, x, ''); }).join('') : '');
  }
  function importPlan() {
    var text = document.getElementById('csImpText').value;
    var cat = document.getElementById('csImpCat').value, sub = document.getElementById('csImpSub').value;
    var r = SL.parseFeeCodeTable(text);
    var base = 0;
    S.sets.forEach(function (s) { if (s.cat === cat && s.sub === sub && s.order > base) base = s.order; });
    var rows = r.items.map(function (it, i) {
      var s = SL.feeItemToSet(it, cat, sub, base + (i + 1) * 10);
      return { item: it, set: s, exists: !!(findSet(s.id) || findByCode(s.code)) };
    });
    return { r: r, rows: rows, cat: cat, sub: sub };
  }
  function previewImport() {
    var p = importPlan(), el = document.getElementById('csImpPrev');
    if (!el) return p;
    var fresh = p.rows.filter(function (x) { return !x.exists; });
    var h = '<div class="cs-muted">읽은 행 ' + p.r.items.length + ' · 새 세트 ' + fresh.length + ' · 이미 있음(건너뜀) ' + (p.rows.length - fresh.length) + ' · 오류 ' + p.r.errors.length + ' · 단가 미입력 ' + fresh.filter(function (x) { return x.set.price == null; }).length + '</div>';
    if (p.rows.length) h += '<table><tr><th>코드</th><th>명칭</th><th>공급가</th><th>VAT</th><th>합계</th><th></th></tr>' + p.rows.slice(0, 200).map(function (x) {
      var it = x.item;
      return '<tr><td>' + esc(it.code) + '</td><td>' + esc(it.name) + '</td><td>' + (it.supplyPrice == null ? '' : won(it.supplyPrice)) + '</td><td>' + (it.vatAmount == null ? '' : won(it.vatAmount)) + (it.vatComputed ? '*' : '') + '</td><td>' + (it.price == null ? '<span class="cs-pend">가격 확인</span>' : won(it.price)) + '</td><td>' + (x.exists ? '건너뜀' : (it.taxable === false ? '비과세' : '')) + '</td></tr>';
    }).join('') + '</table>';
    if (p.r.errors.length) h += '<div style="color:#b91c1c;font-size:.78rem;margin-top:6px">' + p.r.errors.slice(0, 50).map(function (e) { return (e.row ? e.row + '행 ' : '') + esc(e.message); }).join('<br>') + '</div>';
    el.innerHTML = h;
    return p;
  }
  async function applyImport() {
    var p = previewImport();
    var fresh = p.rows.filter(function (x) { return !x.exists; });
    if (!fresh.length) { alert('새로 만들 세트가 없어요.'); return; }
    if (!(await ask('「' + p.cat + (p.sub ? ' › ' + p.sub : '') + '」에 새 세트 ' + fresh.length + '건을 만들까요? (기존 세트는 그대로)'))) return;
    var d = dbx(); if (!d) return;
    var now = new Date().toISOString(), by = byName();
    try {
      for (var i = 0; i < fresh.length; i += 400) {
        var batch = d.batch();
        fresh.slice(i, i + 400).forEach(function (x) {
          var s = x.set;
          batch.set(d.collection('consultSets').doc(s.id), { cat: s.cat, sub: s.sub, name: s.name, code: s.code, order: s.order, active: true,
            price: s.price, vatIncluded: s.vatIncluded, feeScheduleRef: '', items: [], memo: '', updatedAt: now, updatedBy: by }, { merge: true });
        });
        await batch.commit();
      }
      toast('📥 세트 ' + fresh.length + '건 가져옴');
      closeImport();
      S.open[p.cat] = true; if (p.sub) S.open[p.cat + '|' + p.sub] = true;
      await load(true);
    } catch (e) { alert('가져오기 실패: ' + (e && e.message || e)); }
  }
  function onImportClick(ev) {
    var t = ev.target.closest('[data-csi]');
    if (ev.target.id === 'csImportModal') { closeImport(); return; }
    if (!t) return;
    var a = t.getAttribute('data-csi');
    if (a === 'close') closeImport();
    else if (a === 'parse') previewImport();
    else if (a === 'apply') applyImport();
  }

  // ── 이벤트 ──
  async function onClick(ev) {
    var t = ev.target.closest('[data-cs]');
    if (!t) return;
    ev.stopPropagation();
    var a = t.getAttribute('data-cs'), id = t.getAttribute('data-id');
    switch (a) {
      case 'toggle': S.open[id] = !S.open[id]; draw(); break;
      case 'pick':
        if (S.edit && S.edit.id !== id && !(await ask('편집 중인 세트를 저장하지 않고 닫을까요?'))) break;
        if (S.edit) S.edit = null;
        S.selId = S.selId === id ? '' : id; draw(); break;
      case 'add': { var s = findSet(id); if (s && H().applySet) H().applySet(s); break; }
      case 'edit': { var se = findSet(id); if (se) { startEdit(se, false); draw(); } break; }
      case 'editCancel': S.edit = null; draw(); break;
      case 'editSave': await saveEdit(); break;
      case 'new': {
        var cat = t.getAttribute('data-cat'), sub = t.getAttribute('data-sub') || '';
        var base = 0; S.sets.forEach(function (x) { if (x.cat === cat && x.sub === sub && x.order > base) base = x.order; });
        var ns = SL.normalizeSet({ cat: cat, sub: sub, name: '', code: '', order: base + 10 }, 'new_' + Date.now().toString(36));
        startEdit(ns, true); S.q = ''; var qi = S.el.querySelector('#csQ'); if (qi) qi.value = '';
        S.open[cat] = true; if (sub) S.open[cat + '|' + sub] = true;
        draw(); break;
      }
      case 'itemDel': absorbEdit(); S.edit.items.splice(Number(id), 1); draw(); break;
      case 'itemText': {
        absorbEdit();
        var ti = S.el.querySelector('#csItemText'), v = ti ? ti.value.trim() : '';
        if (!v) break;
        if (/^#\S/.test(v) && v.indexOf('\n') < 0 && v.length <= 61) S.edit.items.push({ kind: 'diagnosis', tag: v.slice(1).trim(), kcd: '' });
        else S.edit.items.push({ kind: 'text', text: v });
        draw(); break;
      }
      case 'itemProc': {
        absorbEdit();
        var procs = (H().procs && H().procs()) || [], p = null;
        for (var i = 0; i < procs.length; i++) if (procs[i].procId === id) p = procs[i];
        if (p) S.edit.items.push({ kind: 'order', procId: p.procId, procName: H().displayName ? H().displayName(p) : (p.name || ''), code: p.code || '', qty: 1,
          price: p.price != null && isFinite(Number(p.price)) ? Math.round(Number(p.price)) : null, vatIncluded: p.vatIncluded !== false });
        draw(); break;
      }
      case 'manage': S.manage = !S.manage; S.el.innerHTML = shell(); draw(); break;
      case 'import': openImport(); break;
      case 'reload': await load(true); break;
    }
  }
  function onInput(ev) {
    ev.stopPropagation();                              // 상담 차트 draft 를 '미저장' 으로 만들지 않게
    if (ev.target.id === 'csQ') { S.q = ev.target.value; draw(); }
    else if (ev.target.id === 'csItemQ') renderItemResults();
  }
  function stop(ev) { ev.stopPropagation(); }
  function onKey(ev) {
    ev.stopPropagation();
    if (ev.key !== 'Enter' || ev.isComposing) return;
    if (ev.target.id === 'csItemText') { ev.preventDefault(); var b = S.el.querySelector('[data-cs=itemText]'); if (b) b.click(); }
  }

  /**
   * host: { canOrder, canEdit, applySet(set), procs(), displayName(p), by(), toast(m), ask(m) }
   */
  function render(el, host) {
    if (!el || !SL) return;
    injectStyle();
    S.el = el; S.host = host || {};
    el.innerHTML = shell();
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', stop);
    el.addEventListener('keydown', onKey);
    draw();
    if (!S.loaded) load(false);
  }

  window.ConsultSetsTab = { render: render, reload: function () { return load(true); }, _state: S };
})();
