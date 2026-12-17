/* ===========================================================
   treat-prep-tab.js — 재고 「🧪 시술준비」 화면 (#invPrepView)
   -----------------------------------------------------------
   · 예전 재고 홈의 '주사제 믹스' 카드를 이 화면으로 바꿨다.
     믹스(제품 선택·원가)는 상단 버튼으로 기존 openMixManager() 를 그대로 연다.
   · 홈페이지 가격안내(price.json)를 홈페이지와 같은 모습(분류 → 시술 / 범위 / 가격 표)으로 보여 주고,
     시술을 누르면 그 아래에 펼쳐진다.
   · 화면 뼈대(검색창 포함)는 한 번만 만들고 목록만 다시 그린다 — 타이핑 중 포커스가 날아가지 않게.
   · staff.html 의 전역(db, currentUser, openMixManager, showInvHome)을 그대로 쓴다.
   =========================================================== */
(function () {
  'use strict';
  if (window.__lumiTreatPrepTab) return;
  window.__lumiTreatPrepTab = true;

  var TP = window.TreatPrep;

  var S = {
    mounted: false,
    model: null,
    source: '',
    savedAt: '',
    loadError: '',
    loading: false,
    q: '',
    open: {},           // 펼친 시술 key → true
    protos: {},         // treatmentProtocols: key → {cat,name,protocol,note,updatedAt,updatedBy}
    protosLoaded: false,
    drafts: {},         // 저장 전 입력값: key → {protocol, note} (목록을 다시 그려도 입력이 남게)
    saving: {},         // key → true
    status: {},         // key → '저장 중…' | '저장됨' | ''
    sub: {},            // 펼친 시술의 하위 탭: key → 'prep' | 'cost'
    cost: {},           // 원가 편집 중 행: key → [{itemId,name,unit,qty,unitPrice}] (저장 전까지)
    costStatus: {},     // key → 원가 저장 상태 문구
    costs: {},          // treatmentCosts (관리자만): key → {costItems, costTotal, costUpdatedAt, costUpdatedBy}
    costsLoaded: false
  };

  // 💰 원가는 관리자 계정만 (TreatPrep.COST_ADMIN_EMAILS · 규칙 isCostAdmin). 다른 계정은 원가 탭 자체가 안 보인다.
  function authEmail() {
    try { return (window.firebase && firebase.auth && firebase.auth().currentUser && firebase.auth().currentUser.email) || ''; } catch (e) { return ''; }
  }
  function canCost() { return TP.isCostAdmin(authEmail()); }

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function injectStyle() {
    if ($('tpStyle')) return;
    var css = ''
      + '#invPrepView .tp-head{display:flex;align-items:center;gap:.4rem;margin-bottom:.6rem}'
      + '#invPrepView .tp-back{flex:0 0 auto;font-size:1rem;line-height:1;padding:.35rem .5rem;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--bg);cursor:pointer}'
      + '#invPrepView .tp-title{flex:1 1 auto;font-weight:800;font-size:1rem}'
      + '#invPrepView .tp-mix{flex:0 0 auto;padding:.42rem .6rem;border:1px solid #ddd6fe;background:#f5f3ff;color:#5b21b6;font-weight:700;font-size:.76rem;border-radius:var(--r-sm);cursor:pointer;font-family:inherit}'
      + '#invPrepView .tp-search{display:block;width:100%;box-sizing:border-box;padding:.5rem .6rem;font-size:.82rem;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm);background:#fff;color:var(--text);margin-bottom:.7rem}'
      + '#invPrepView .tp-cat{margin-bottom:1.1rem}'
      + '#invPrepView .tp-cat h3{font-size:1rem;font-weight:800;margin:0 0 .2rem;letter-spacing:-.3px}'
      + '#invPrepView .tp-cat-desc{font-size:.74rem;color:var(--text-secondary);margin:0 0 .45rem;line-height:1.45}'
      + '#invPrepView table.tp-tbl{width:100%;border-collapse:collapse;font-size:.8rem;table-layout:fixed}'
      + '#invPrepView .tp-tbl th{font-size:.68rem;font-weight:700;color:var(--text-secondary);text-align:left;padding:.35rem .4rem;border-top:2px solid var(--text);border-bottom:1px solid var(--border)}'
      + '#invPrepView .tp-tbl th.tp-c-range{width:22%}#invPrepView .tp-tbl th.tp-c-price{width:30%;text-align:right}'
      + '#invPrepView .tp-tbl td{padding:.45rem .4rem;border-bottom:1px solid var(--border);vertical-align:top}'
      + '#invPrepView .tp-tbl td.tp-price{text-align:right;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap}'
      + '#invPrepView .tp-tbl td.tp-range{color:var(--text-secondary)}'
      + '#invPrepView .tp-tbl tr.tp-row{cursor:pointer}'
      + '#invPrepView .tp-tbl tr.tp-row:hover td{background:#faf5ff}'
      + '#invPrepView .tp-tbl tr.tp-row.tp-open td{background:#f5f3ff}'
      + '#invPrepView .tp-name{font-weight:700;color:var(--text)}'
      + '#invPrepView .tp-name .tp-caret{display:inline-block;width:1em;color:#7c3aed;font-size:.7rem}'
      + '#invPrepView .tp-desc{display:block;font-size:.68rem;color:var(--text-secondary);font-weight:400;margin-top:.15rem;line-height:1.35}'
      + '#invPrepView .tp-mark{font-size:.72rem;margin-left:.2rem}'
      + '#invPrepView td.tp-detail{background:#faf5ff;padding:.6rem .6rem .7rem;border-bottom:2px solid #ddd6fe}'
      + '#invPrepView .tp-foot{font-size:.66rem;color:var(--text-secondary);line-height:1.55;margin-top:.4rem;border-top:1px solid var(--border);padding-top:.5rem}'
      + '#invPrepView .tp-src{font-size:.66rem;color:#6b7280;margin-top:.35rem}'
      + '#invPrepView .tp-empty{color:#9ca3af;font-size:.85rem;padding:1rem;text-align:center}'
      + '#invPrepView .tp-subtabs{display:flex;gap:.3rem;margin-bottom:.55rem}'
      + '#invPrepView .tp-subtab{flex:1;padding:.45rem .5rem;border:1px solid #ddd6fe;background:#fff;color:#5b21b6;font-weight:700;font-size:.8rem;border-radius:var(--r-sm);cursor:pointer;font-family:inherit}'
      + '#invPrepView .tp-subtab.on{background:#7c3aed;color:#fff;border-color:#7c3aed}'
      + '#invPrepView .tp-cost-row{display:flex;align-items:center;gap:.35rem;padding:.35rem 0;border-bottom:1px dashed #ddd6fe}'
      + '#invPrepView .tp-cost-name{flex:1 1 auto;min-width:0;text-align:left;padding:.4rem .45rem;border:1px solid #ddd6fe;background:#fff;border-radius:var(--r-sm);font-size:.78rem;font-family:inherit;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
      + '#invPrepView .tp-cost-qty{flex:0 0 4.2rem;width:4.2rem;padding:.4rem .35rem;border:1px solid #ddd6fe;border-radius:var(--r-sm);font-size:.85rem;text-align:right;font-family:inherit;box-sizing:border-box}'
      + '#invPrepView .tp-cost-unit{flex:0 0 auto;font-size:.7rem;color:#6b7280;min-width:1.5rem}'
      + '#invPrepView .tp-cost-amt{flex:0 0 5.2rem;text-align:right;font-weight:700;font-size:.8rem;font-variant-numeric:tabular-nums}'
      + '#invPrepView .tp-cost-del{flex:0 0 auto;width:1.9rem;height:1.9rem;border:1px solid #fecaca;background:#fff;color:#dc2626;border-radius:var(--r-sm);cursor:pointer}'
      + '#invPrepView .tp-cost-sub{font-size:.66rem;color:#9ca3af;margin:.1rem 0 0 .1rem}';
    var st = document.createElement('style');
    st.id = 'tpStyle';
    st.textContent = css;
    document.head.appendChild(st);
  }

  function mountShell() {
    var root = $('invPrepView');
    if (!root || S.mounted) return !!root;
    injectStyle();
    root.innerHTML = ''
      + '<div class="tp-head">'
      + '  <button type="button" class="tp-back" title="재고 홈으로" aria-label="뒤로가기" id="tpBackBtn">←</button>'
      + '  <span class="tp-title">🧪 시술준비</span>'
      + '  <button type="button" class="tp-mix" id="tpMixBtn" title="주사제 믹스 — 제품 선택·원가">🧪 주사제 믹스(제품·원가)</button>'
      + '</div>'
      + '<input type="search" class="tp-search" id="tpSearch" placeholder="🔎 시술명·분류 검색 (예: 리프팅, 기미)" autocomplete="off">'
      + '<div id="tpBody"><div class="tp-empty">불러오는 중…</div></div>'
      + '<div id="tpFoot"></div>';
    $('tpBackBtn').onclick = function () { if (typeof window.showInvHome === 'function') window.showInvHome(); };
    $('tpMixBtn').onclick = function () { if (typeof window.openMixManager === 'function') window.openMixManager(); };
    $('tpMixBtn').style.display = canCost() ? '' : 'none';   // 🔒 주사제 믹스(원가)도 관리자 계정만
    $('tpSearch').addEventListener('input', function () { S.q = this.value; renderList(); });
    $('tpBody').addEventListener('click', onBodyClick);
    // 입력은 drafts 에 담고, 칸을 벗어나면(blur → change) 자동 저장
    $('tpBody').addEventListener('input', function (e) {
      var qi = e.target.getAttribute && e.target.getAttribute('data-tp-qty');
      if (qi != null) { onQtyInput(e.target.getAttribute('data-key'), Number(qi), e.target.value); return; }
      var f = e.target.getAttribute && e.target.getAttribute('data-tp-field');
      if (!f) return;
      var key = e.target.getAttribute('data-key');
      var d = S.drafts[key] || (S.drafts[key] = currentValues(key));
      d[f] = e.target.value;
      setStatus(key, isDirty(key) ? '수정 중 — 칸을 벗어나면 저장됩니다' : '');
    });
    $('tpBody').addEventListener('change', function (e) {
      var f = e.target.getAttribute && e.target.getAttribute('data-tp-field');
      if (f) saveProto(e.target.getAttribute('data-key'));
    });
    S.mounted = true;
    return true;
  }

  function onBodyClick(e) {
    var btn = e.target.closest('[data-tp-save]');
    if (btn) { saveProto(btn.getAttribute('data-tp-save')); return; }
    var sb = e.target.closest('[data-tp-sub]');
    if (sb) { setSub(sb.getAttribute('data-key'), sb.getAttribute('data-tp-sub')); return; }
    var ca = e.target.closest('[data-tp-cost-add]');
    if (ca) { pickCostItem(ca.getAttribute('data-tp-cost-add'), -1); return; }
    var cp = e.target.closest('[data-tp-cost-pick]');
    if (cp) { pickCostItem(cp.getAttribute('data-key'), Number(cp.getAttribute('data-tp-cost-pick'))); return; }
    var cd = e.target.closest('[data-tp-cost-del]');
    if (cd) { delCostRow(cd.getAttribute('data-key'), Number(cd.getAttribute('data-tp-cost-del'))); return; }
    var cs = e.target.closest('[data-tp-cost-save]');
    if (cs) { saveCost(cs.getAttribute('data-tp-cost-save')); return; }
    if (e.target.closest('td.tp-detail')) return;   // 펼친 칸 안 클릭은 접지 않음
    var row = e.target.closest('tr.tp-row');
    if (!row) return;
    var key = row.getAttribute('data-key');
    if (!key) return;
    if (S.open[key]) delete S.open[key]; else S.open[key] = true;
    renderList();
  }

  // ── 준비방법 (treatmentProtocols) ────────────────────────────────
  function findTreatment(key) {
    if (!S.model) return null;
    for (var i = 0; i < S.model.cats.length; i++) {
      var ts = S.model.cats[i].treatments;
      for (var j = 0; j < ts.length; j++) if (ts[j].key === key) return ts[j];
    }
    return null;
  }
  function savedValues(key) {
    var p = S.protos[key] || {};
    return { protocol: String(p.protocol || ''), note: String(p.note || '') };
  }
  function currentValues(key) {
    var d = S.drafts[key];
    return d ? { protocol: d.protocol, note: d.note } : savedValues(key);
  }
  function isDirty(key) {
    var d = S.drafts[key];
    if (!d) return false;
    var v = savedValues(key);
    return d.protocol !== v.protocol || d.note !== v.note;
  }
  function metaHtml(key) {
    var p = S.protos[key];
    if (!p || !p.updatedAt) return '아직 기록이 없습니다.';
    return '마지막 수정: ' + esc(p.updatedBy || '?') + ' · ' + esc(TP.fmtTime(p.updatedAt));
  }
  function setStatus(key, txt) {
    S.status[key] = txt || '';
    var el = document.querySelector('#invPrepView [data-tp-status="' + key + '"]');
    if (el) el.textContent = S.status[key];
  }
  function refreshMeta(key) {
    var el = document.querySelector('#invPrepView [data-tp-meta="' + key + '"]');
    if (el) el.innerHTML = metaHtml(key);
    var mk = document.querySelector('#invPrepView [data-tp-mark="' + key + '"]');
    if (mk) mk.textContent = (TP.hasRecord(S.protos[key]) ? '📝' : '') + costMark(key);
  }

  function renderDetail(t) {
    if (!canCost()) return renderPrep(t);   // 원가 탭은 관리자만
    var sub = S.sub[t.key] || 'prep';
    var tabs = '<div class="tp-subtabs">'
      + '<button type="button" class="tp-subtab' + (sub === 'prep' ? ' on' : '') + '" data-tp-sub="prep" data-key="' + esc(t.key) + '">🧰 준비</button>'
      + '<button type="button" class="tp-subtab' + (sub === 'cost' ? ' on' : '') + '" data-tp-sub="cost" data-key="' + esc(t.key) + '">💰 원가'
      + (TP.hasCost(S.costs[t.key]) ? ' · ₩' + TP.costTotal(costRows(t.key)).toLocaleString('ko-KR') : '') + '</button>'
      + '</div>';
    return tabs + (sub === 'cost' ? renderCost(t) : renderPrep(t));
  }

  // ── 💰 원가: 재고 품목 × 수량 (treatmentProtocols 같은 문서의 costItems·costTotal) ──
  function invList() { try { return (typeof invItems !== 'undefined' && Array.isArray(invItems)) ? invItems : []; } catch (e) { return []; } }
  function invById(id) { var L = invList(); for (var i = 0; i < L.length; i++) if (L[i].id === id) return L[i]; return null; }
  function invByName(n) { var L = invList(); for (var i = 0; i < L.length; i++) if (L[i].name === n) return L[i]; return null; }
  function unitPriceOfInv(it) {
    if (!it) return 0;
    try { if (typeof window._invUnitPrice === 'function') return Number(window._invUnitPrice(it)) || 0; } catch (e) { /* noop */ }
    if (Number(it.unitPrice) > 0) return Number(it.unitPrice);
    var pq = Number(it.purchaseQty) || 0, pp = Number(it.purchasePrice) || 0;
    return pq > 0 ? pp / pq : 0;
  }
  // 편집 중이면 편집본, 아니면 저장본. 재고에 품목이 있으면 단가는 지금 재고 단가로 다시 맞춘다.
  function costRows(key) {
    if (S.cost[key]) return S.cost[key];
    var saved = (S.costs[key] && Array.isArray(S.costs[key].costItems)) ? S.costs[key].costItems : [];
    return saved.map(function (r) {
      var it = (r.itemId && invById(r.itemId)) || invByName(r.name);
      return { itemId: r.itemId || (it && it.id) || '', name: r.name, unit: (it && it.unit) || r.unit || '개',
        qty: r.qty, unitPrice: it ? unitPriceOfInv(it) : (Number(r.unitPrice) || 0) };
    });
  }
  function editRows(key) { if (!S.cost[key]) S.cost[key] = costRows(key).map(function (r) { return Object.assign({}, r); }); return S.cost[key]; }
  function won(n) { return '₩' + Math.round(Number(n) || 0).toLocaleString('ko-KR'); }

  function renderCost(t) {
    var key = t.key, rows = costRows(key);
    var p = S.costs[key] || {};
    var html = '<div style="font-size:.72rem;color:#6b7280;margin-bottom:.35rem">재고 품목을 고르고 수량을 넣으면 <b>재고 단가 × 수량</b>으로 원가를 계산해요. 소수 수량(0.5, 2.5)도 돼요.</div>';
    if (!rows.length) html += '<div style="font-size:.78rem;color:#9ca3af;padding:.5rem 0">아직 넣은 품목이 없어요. 아래 <b>＋ 품목 추가</b>를 눌러 주세요.</div>';
    rows.forEach(function (r, i) {
      html += '<div class="tp-cost-row">'
        + '<button type="button" class="tp-cost-name" data-tp-cost-pick="' + i + '" data-key="' + esc(key) + '" title="품목 바꾸기">' + esc(r.name || '품목 선택') + '</button>'
        + '<input class="tp-cost-qty" type="number" step="any" min="0" inputmode="decimal" data-tp-qty="' + i + '" data-key="' + esc(key) + '" value="' + esc(r.qty === '' || r.qty == null ? '' : r.qty) + '" aria-label="수량">'
        + '<span class="tp-cost-unit">' + esc(r.unit || '개') + '</span>'
        + '<span class="tp-cost-amt" data-tp-amt="' + esc(key) + ':' + i + '">' + won(TP.rowCost(r)) + '</span>'
        + '<button type="button" class="tp-cost-del" data-tp-cost-del="' + i + '" data-key="' + esc(key) + '" aria-label="삭제">×</button>'
        + '</div>'
        + '<div class="tp-cost-sub">단가 ' + won(r.unitPrice) + ' / ' + esc(r.unit || '개') + '</div>';
    });
    html += '<button type="button" data-tp-cost-add="' + esc(key) + '" style="width:100%;margin-top:.5rem;padding:.5rem;border:1px dashed #a78bfa;background:#fff;color:#5b21b6;font-weight:700;font-size:.8rem;border-radius:var(--r-sm);cursor:pointer;font-family:inherit">＋ 품목 추가</button>'
      + '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:.6rem;padding:.55rem .6rem;background:#ede9fe;border-radius:var(--r-sm)">'
      + '  <span style="font-weight:700;font-size:.82rem;color:#5b21b6">총 원가</span>'
      + '  <span data-tp-total="' + esc(key) + '" style="font-weight:800;font-size:.95rem;color:#4c1d95">' + won(TP.costTotal(rows)) + '</span>'
      + '</div>'
      + '<div style="display:flex;align-items:center;gap:.5rem;margin-top:.45rem;flex-wrap:wrap">'
      + '  <button type="button" data-tp-cost-save="' + esc(key) + '" style="padding:.42rem .9rem;border:none;background:#7c3aed;color:#fff;font-weight:700;font-size:.78rem;border-radius:var(--r-sm);cursor:pointer;font-family:inherit">원가 저장</button>'
      + '  <span data-tp-cost-status="' + esc(key) + '" style="font-size:.7rem;color:#7c3aed;font-weight:600">' + esc(S.costStatus[key] || (S.cost[key] ? '저장 안 된 변경이 있어요' : '')) + '</span>'
      + '</div>'
      + '<div style="font-size:.68rem;color:#6b7280;margin-top:.35rem">' + (p.costUpdatedAt ? '마지막 수정: ' + esc(p.costUpdatedBy || '?') + ' · ' + esc(TP.fmtTime(p.costUpdatedAt)) + (typeof p.costTotal === 'number' ? ' · 저장된 합계 ' + won(p.costTotal) : '') : '아직 저장된 원가가 없습니다.') + '</div>';
    return html;
  }
  function rerenderDetail(key) {
    var td = document.querySelector('#invPrepView [data-tp-detail="' + key + '"]');
    var t = findTreatment(key);
    if (td && t) td.innerHTML = renderDetail(t);
  }
  function setCostStatus(key, txt) {
    S.costStatus[key] = txt || '';
    var el = document.querySelector('#invPrepView [data-tp-cost-status="' + key + '"]');
    if (el) el.textContent = S.costStatus[key];
  }
  function setSub(key, sub) {
    if (!key) return;
    S.sub[key] = sub === 'cost' ? 'cost' : 'prep';
    if (S.sub[key] === 'cost' && typeof window._ensureInvItems === 'function') {
      // 재고 단가를 쓰려면 재고 목록이 있어야 한다 — 받은 뒤 다시 그림
      Promise.resolve(window._ensureInvItems()).then(function () { rerenderDetail(key); }, function () {});
    }
    rerenderDetail(key);
  }
  function onQtyInput(key, i, val) {
    var rows = editRows(key);
    if (!rows[i]) return;
    rows[i].qty = val;
    var a = document.querySelector('#invPrepView [data-tp-amt="' + key + ':' + i + '"]');
    if (a) a.textContent = won(TP.rowCost(rows[i]));
    var tt = document.querySelector('#invPrepView [data-tp-total="' + key + '"]');
    if (tt) tt.textContent = won(TP.costTotal(rows));
    setCostStatus(key, '저장 안 된 변경이 있어요');
  }
  function pickCostItem(key, idx) {
    if (!key) return;
    if (typeof window.openItemPicker !== 'function') { alert('품목 선택 창을 열 수 없습니다.'); return; }
    window.openItemPicker('inv', function (m) {
      var it = invByName(m.value);
      var row = { itemId: it ? it.id : '', name: m.value, unit: (it && it.unit) || '개', qty: 1, unitPrice: it ? unitPriceOfInv(it) : 0 };
      var rows = editRows(key);
      if (idx >= 0 && rows[idx]) { row.qty = rows[idx].qty; rows[idx] = row; } else rows.push(row);
      S.costStatus[key] = '저장 안 된 변경이 있어요';
      rerenderDetail(key);
    }, '원가 품목 선택 (재고)');
  }
  function delCostRow(key, i) {
    var rows = editRows(key);
    if (!rows[i]) return;
    rows.splice(i, 1);
    S.costStatus[key] = '저장 안 된 변경이 있어요';
    rerenderDetail(key);
  }
  function saveCost(key) {
    var t = findTreatment(key), d = getDb();
    if (!t || !d) { alert('저장할 수 없습니다(로그인·연결 확인).'); return; }
    if (!canCost()) { alert('원가는 관리자 계정만 저장할 수 있어요.'); return; }
    var rows = TP.cleanCostRows(costRows(key));
    var total = TP.costTotal(rows);
    var patch = { cat: t.cat, name: t.name, costItems: rows, costTotal: total,
      costUpdatedAt: new Date().toISOString(), costUpdatedBy: whoAmI() };
    setCostStatus(key, '저장 중…');
    d.collection(TP.COST_COLLECTION).doc(key).set(patch, { merge: true }).then(function () {
      S.costs[key] = Object.assign({}, S.costs[key] || {}, patch);
      delete S.cost[key];
      S.costStatus[key] = '저장됨 ✓';
      rerenderDetail(key);
      refreshMeta(key);
      setTimeout(function () { if (S.costStatus[key] === '저장됨 ✓') setCostStatus(key, ''); }, 2500);
    }).catch(function (e) {
      setCostStatus(key, '저장 실패 — 다시 눌러 주세요');
      alert('원가 저장 실패: ' + (e && e.message || e));
    });
  }

  function renderPrep(t) {
    var v = currentValues(t.key);
    var ta = 'width:100%;box-sizing:border-box;font-family:inherit;font-size:.8rem;line-height:1.5;padding:.45rem .5rem;border:1px solid #ddd6fe;border-radius:var(--r-sm);background:#fff;color:var(--text);resize:vertical';
    return ''
      + '<div style="font-size:.74rem;font-weight:700;color:#5b21b6;margin-bottom:.3rem">🧰 시술 준비 방법</div>'
      + '<textarea data-tp-field="protocol" data-key="' + esc(t.key) + '" rows="6" style="' + ta + '" '
      + 'placeholder="예) 마취크림 30분 · 주사기 1cc 2개 · 약제/믹스 · 준비 순서 · 주의사항">' + esc(v.protocol) + '</textarea>'
      + '<div style="font-size:.7rem;font-weight:600;color:#6b7280;margin:.45rem 0 .25rem">보조 메모 (선택)</div>'
      + '<textarea data-tp-field="note" data-key="' + esc(t.key) + '" rows="2" style="' + ta + '" placeholder="참고 사항">' + esc(v.note) + '</textarea>'
      + '<div style="display:flex;align-items:center;gap:.5rem;margin-top:.45rem;flex-wrap:wrap">'
      + '  <button type="button" data-tp-save="' + esc(t.key) + '" style="padding:.42rem .9rem;border:none;background:#7c3aed;color:#fff;font-weight:700;font-size:.78rem;border-radius:var(--r-sm);cursor:pointer;font-family:inherit">저장</button>'
      + '  <span data-tp-status="' + esc(t.key) + '" style="font-size:.7rem;color:#7c3aed;font-weight:600">' + esc(S.status[t.key] || '') + '</span>'
      + '</div>'
      + '<div data-tp-meta="' + esc(t.key) + '" style="font-size:.68rem;color:#6b7280;margin-top:.35rem">' + metaHtml(t.key) + '</div>';
  }
  function costMark(key) { return (canCost() && TP.hasCost(S.costs[key])) ? '💰' : ''; }
  function treatmentMark(t) { return (TP.hasRecord(S.protos[t.key]) ? '📝' : '') + costMark(t.key); }

  function whoAmI() {
    var u = (typeof currentUser !== 'undefined' && currentUser) ? currentUser : null;
    var email = '';
    try { email = (window.firebase && firebase.auth && firebase.auth().currentUser && firebase.auth().currentUser.email) || ''; } catch (e) { /* noop */ }
    return (u && (u.name || u.email || u.id)) || email || 'staff';
  }
  function getDb() { return (typeof db !== 'undefined' && db) ? db : null; }

  function loadProtocols() {
    var d = getDb();
    if (!d) return Promise.resolve(S.protos);
    return d.collection(TP.COLLECTION).get().then(function (snap) {
      var m = {};
      snap.forEach(function (doc) { m[doc.id] = doc.data() || {}; });
      S.protos = m;
      S.protosLoaded = true;
      // 화면이 떠 있으면 표시 갱신 (펼친 칸의 입력 중인 값은 drafts 로 유지된다)
      var v = $('invPrepView');
      if (v && v.style.display !== 'none' && S.mounted) {
        var ae = document.activeElement;
        if (ae && ae.getAttribute && (ae.getAttribute('data-tp-field') || ae.getAttribute('data-tp-qty') != null) && $('tpBody').contains(ae)) {
          // 입력 중이면 목록을 다시 만들지 않는다(포커스 유지) — 표시·입력 안 한 칸만 갱신
          Object.keys(S.open).forEach(refreshMeta);
          document.querySelectorAll('#invPrepView [data-tp-mark]').forEach(function (el) {
            var mkk = el.getAttribute('data-tp-mark'); el.textContent = (TP.hasRecord(S.protos[mkk]) ? '📝' : '') + costMark(mkk);
          });
          document.querySelectorAll('#invPrepView [data-tp-field]').forEach(function (el) {
            var k = el.getAttribute('data-key');
            if (el !== ae && !S.drafts[k]) el.value = savedValues(k)[el.getAttribute('data-tp-field')] || '';
          });
        } else {
          renderList();
        }
      }
      var h = $('invHomeView');
      if (h && h.style.display !== 'none' && typeof window.renderInvHome === 'function') window.renderInvHome();
      return m;
    }).catch(function (e) {
      console.warn('[시술준비] 준비방법 로드 실패:', e && e.message || e);
      return S.protos;
    });
  }

  // 💰 원가 읽기 (관리자만). 예전(12/17 잠깐)처럼 treatmentProtocols 에 원가가 들어 있으면 이쪽으로 옮기고 거기서는 지운다.
  function loadCosts() {
    var d = getDb();
    if (!d || !canCost()) return Promise.resolve(S.costs);
    return d.collection(TP.COST_COLLECTION).get().then(function (snap) {
      var m = {};
      snap.forEach(function (doc) { m[doc.id] = doc.data() || {}; });
      S.costs = m; S.costsLoaded = true;
      Object.keys(S.protos).forEach(function (k) {
        var p = S.protos[k];
        if (!p || !Array.isArray(p.costItems)) return;
        var moved = { cat: p.cat || '', name: p.name || '', costItems: p.costItems, costTotal: p.costTotal || 0,
          costUpdatedAt: p.costUpdatedAt || '', costUpdatedBy: p.costUpdatedBy || '' };
        var FV = window.firebase && firebase.firestore && firebase.firestore.FieldValue;
        var write = m[k] ? Promise.resolve() : d.collection(TP.COST_COLLECTION).doc(k).set(moved, { merge: true }).then(function () { S.costs[k] = moved; });
        write.then(function () {
          if (!FV) return;
          return d.collection(TP.COLLECTION).doc(k).update({ costItems: FV.delete(), costTotal: FV.delete(), costUpdatedAt: FV.delete(), costUpdatedBy: FV.delete() })
            .then(function () { delete p.costItems; delete p.costTotal; delete p.costUpdatedAt; delete p.costUpdatedBy; });
        }).catch(function (e) { console.warn('[시술준비] 원가 옮기기 실패:', e && e.message || e); });
      });
      var v = $('invPrepView');
      if (v && v.style.display !== 'none' && S.mounted) Object.keys(S.open).forEach(function (k) {
        var td = document.querySelector('#invPrepView [data-tp-detail="' + k + '"]');
        var typing = td && document.activeElement && td.contains(document.activeElement);
        if (!S.cost[k] && !typing) rerenderDetail(k);   // 입력 중인 칸은 다시 그리지 않는다
        refreshMeta(k);
      });
      return m;
    }).catch(function (e) {
      console.warn('[시술준비] 원가 로드 실패:', e && e.message || e);
      return S.costs;
    });
  }

  function saveProto(key) {
    if (!key || S.saving[key]) return;
    if (!isDirty(key)) { delete S.drafts[key]; return; }
    var t = findTreatment(key);
    var d = getDb();
    if (!t || !d) { alert('저장할 수 없습니다(로그인·연결 확인).'); return; }
    var before = S.protos[key] ? Object.assign({}, S.protos[key]) : null;
    var v = currentValues(key);
    var doc = {
      cat: t.cat, name: t.name,
      protocol: v.protocol, note: v.note,
      updatedAt: new Date().toISOString(), updatedBy: whoAmI()
    };
    S.saving[key] = true;
    setStatus(key, '저장 중…');
    d.collection(TP.COLLECTION).doc(key).set(doc, { merge: true }).then(function () {
      S.protos[key] = Object.assign({}, S.protos[key] || {}, doc);   // 원가(costItems)는 그대로 둔다
      // 저장하는 사이 더 입력했으면 drafts 를 남겨 다음 blur 때 이어서 저장
      var dr = S.drafts[key];
      if (dr && dr.protocol === v.protocol && dr.note === v.note) delete S.drafts[key];
      setStatus(key, '저장됨 ✓');
      refreshMeta(key);
      setTimeout(function () { if (S.status[key] === '저장됨 ✓') setStatus(key, ''); }, 2500);
    }).catch(function (e) {
      // 실패 → 화면 값을 저장돼 있던 값으로 되돌리고 알림
      if (before) S.protos[key] = before; else delete S.protos[key];
      delete S.drafts[key];
      var sv = savedValues(key);
      document.querySelectorAll('#invPrepView [data-key="' + key + '"][data-tp-field]').forEach(function (el) {
        el.value = sv[el.getAttribute('data-tp-field')] || '';
      });
      setStatus(key, '');
      alert('준비방법 저장 실패: ' + (e && e.message || e) + '\n입력 전 내용으로 되돌렸습니다.');
    }).then(function () { delete S.saving[key]; });
  }

  function renderTreatment(t) {
    var isOpen = !!S.open[t.key];
    var n = t.options.length || 1;
    var cls = 'tp-row' + (isOpen ? ' tp-open' : '');
    var html = '';
    var opts = t.options.length ? t.options : [{ range: '', display: '' }];
    opts.forEach(function (o, i) {
      html += '<tr class="' + cls + '" data-key="' + esc(t.key) + '">';
      if (i === 0) {
        html += '<td rowspan="' + n + '"><span class="tp-name"><span class="tp-caret">' + (isOpen ? '▼' : '▶') + '</span>'
          + esc(t.name) + '<span class="tp-mark" data-tp-mark="' + esc(t.key) + '">' + treatmentMark(t) + '</span></span>'
          + (t.desc ? '<span class="tp-desc">' + esc(t.desc) + '</span>' : '') + '</td>';
      }
      html += '<td class="tp-range">' + esc(o.range || '') + '</td>'
        + '<td class="tp-price">' + esc(TP.priceLabel(o)) + '</td></tr>';
    });
    if (isOpen) html += '<tr class="tp-detail-row"><td class="tp-detail" colspan="3" data-tp-detail="' + esc(t.key) + '">' + renderDetail(t) + '</td></tr>';
    return html;
  }

  function protoMap() { return S.protos; }

  function renderList() {
    var body = $('tpBody');
    if (!body) return;
    if (!S.model) {
      body.innerHTML = '<div class="tp-empty">' + (S.loading ? '가격안내 불러오는 중…' : esc(S.loadError || '가격안내를 불러오지 못했습니다')) + '</div>';
      return;
    }
    var cats = TP.filter(S.model, S.q, protoMap());
    if (!cats.length) { body.innerHTML = '<div class="tp-empty">검색 결과가 없습니다.</div>'; return; }
    body.innerHTML = cats.map(function (c) {
      return '<section class="tp-cat"><h3>' + esc(c.cat) + '</h3>'
        + (c.desc ? '<p class="tp-cat-desc">' + esc(c.desc) + '</p>' : '')
        + '<table class="tp-tbl"><thead><tr><th>시술</th><th class="tp-c-range">범위</th><th class="tp-c-price">가격</th></tr></thead><tbody>'
        + c.treatments.map(renderTreatment).join('')
        + '</tbody></table></section>';
    }).join('');
  }

  function renderFoot() {
    var f = $('tpFoot');
    if (!f) return;
    if (!S.model) { f.innerHTML = ''; return; }
    var gen = S.model.generatedAt ? TP.fmtTime(S.model.generatedAt) : '';
    var src = '가격안내 v' + esc(S.model.version || '?') + (gen ? ' · ' + esc(gen) : '')
      + (S.source === 'cache' && !S.loading ? ' · ⚠️ 오프라인 — 저장된 사본(' + esc(TP.fmtTime(S.savedAt)) + ')' : '');
    f.innerHTML = (S.model.foot.length ? '<div class="tp-foot">' + S.model.foot.map(function (x) { return '· ' + esc(x); }).join('<br>') + '</div>' : '')
      + '<div class="tp-src">' + src + ' — 원본: 홈페이지 가격안내</div>';
  }

  function loadPrices() {
    S.loading = true;
    if (!S.model) renderList();
    return TP.load(window.fetch ? window.fetch.bind(window) : null, window.localStorage)
      .then(function (r) {
        S.model = r.model; S.source = r.source; S.savedAt = r.savedAt; S.loadError = '';
        console.log('[시술준비] 가격안내 v' + r.model.version + ' (' + r.source + ')');
      })
      .catch(function (e) { S.loadError = '가격안내를 불러오지 못했습니다: ' + (e && e.message || e); })
      .then(function () { S.loading = false; renderList(); renderFoot(); });
  }

  // 재고 홈 카드에서 진입
  function open() {
    if (!mountShell()) return;
    // 캐시가 있으면 먼저 그리고, 최신본을 받아 다시 그린다
    if (!S.model) {
      var c = TP.readCache(window.localStorage);
      if (c) { S.model = TP.normalize(c); S.source = 'cache'; S.savedAt = c.savedAt || ''; }
    }
    S.loading = true;
    renderList(); renderFoot();
    loadPrices();
    loadProtocols().then(loadCosts);     // 진입할 때마다 최신 준비방법 (+ 관리자면 원가)
  }

  window.TreatPrepTab = {
    open: open,
    loadProtocols: loadProtocols,
    count: function () { return S.protosLoaded ? TP.countRecorded(S.protos) : ''; }
  };
})();
