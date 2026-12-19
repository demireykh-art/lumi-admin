/* ===========================================================
   erp-dashboard-tab.js — ERP 4-2 📊 경영 대시보드 탭 (#tab-erpDashboard · 원장 전용)
   -----------------------------------------------------------
   · 계산은 erp-roi.js(window.ErpRoi) — computeProcedureRoi + 4-2 화면 헬퍼(기간·정렬·Top 칩·소계·상세).
   · staff.html 은 마운트 지점(#tab-erpDashboard)·홈 카드(topHomeErpDashBtn)·라우터 두 줄·스크립트 태그만 가진다.
   · 보는 계정 = ErpCore.isStockAdmin(원가 관리자 ∪ adminHigh ∪ settings/erp.visibleAlert) — 🚨 비정상 재고 알림과 같다.
     권한이 없으면 Firestore 를 읽지 않고 안내만 그린다. 읽기 거부·빈 데이터는 컬렉션별로 빈 값으로 대신하고 짧게 안내한다.
   · alert/confirm 사용 금지(iOS 대화상자 차단) — 상세는 화면 안 모달.
   · staff.html 인라인 스크립트의 전역(db·_isStockAdminUser·_ensureInvItems·invItems·loadErpSettings·_erpSettings·
     ensureFeeData·_feeData·_migrateVisit·_esc·showTop)을 쓴다. 이 파일은 그 뒤에 로드된다.
   · ERP 4-3: [제품·브랜드 ROI](computeProductRoi · 정렬 표 · 품목 상세 모달 · 💤 데드스톡 · 🏷️ 브랜드 단가 비교 토글)
     · [로스·누출](summarizeLossAndDeadstock — 로스율·폐기 사유별·실사 부족) · 요약 카드 폐기·부족 손실 / 데드스톡 타일.
     제품 계산이 실패해도 시술 ROI 는 그대로 그린다(state.product 만 비움).
   =========================================================== */
(function () {
  'use strict';

  var state = {
    periodKind: 'this_month',
    custom: { from: '', to: '' },
    period: null,
    sub: 'roi',
    sort: null,
    group: false,
    chip: null,            // {type:'topMargin'|'topDoctorHourly'|'caution', keys:[]}
    data: null,            // {visits, txs, procedures, erpEquipment, opts}
    result: null,
    failed: [],
    loading: false,
    seq: 0,
    // ERP 4-3
    product: null,         // {result, loss, brand} | {error}
    pSort: null,
    showDead: false,
    showBrand: false,
    deadTxFailed: false
  };

  function R() { return window.ErpRoi || null; }
  function esc(s) { return typeof _esc === 'function' ? _esc(s) : String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function $(id) { return document.getElementById(id); }
  function allowed() { try { return typeof _isStockAdminUser === 'function' && _isStockAdminUser(); } catch (_) { return false; } }
  function isDenied(e) { return e && (e.code === 'permission-denied' || /permission/i.test(String(e.message || ''))); }

  // ── 홈 카드 노출 (refreshBizAdminStatus · loadErpSettings 뒤에 호출) ──
  function applyHomeUi() {
    var b = $('topHomeErpDashBtn');
    if (b) b.style.display = allowed() ? 'flex' : 'none';
    if (typeof _homeSyncSections === 'function') { try { _homeSyncSections(); } catch (_) { } }
  }

  // ── 데이터 읽기 (컬렉션별 실패 허용) ──
  async function safe(label, fn, fallback) {
    try { return await fn(); }
    catch (e) {
      state.failed.push({ label: label, denied: isDenied(e) });
      console.warn('[경영 대시보드] ' + label + ' 읽기 생략:', (e && (e.code || e.message)) || e);
      return fallback;
    }
  }
  function docs(snap) { return snap.docs.map(function (d) { var x = d.data() || {}; x.id = d.id; return x; }); }

  async function loadData(period) {
    var lib = R();
    var b = lib.periodQueryBounds(period, 1);
    state.failed = [];
    // visits: 'date' 범위 + 'visitDate' 범위(있으면) 합치기 — 단일 필드 범위라 복합 색인 불필요
    var vByDate = safe('방문(visits)', async function () {
      return docs(await db.collection('visits').where('date', '>=', b.fromYmd).where('date', '<=', b.toYmd).get());
    }, []);
    var vByVisitDate = (async function () {
      try { return docs(await db.collection('visits').where('visitDate', '>=', b.fromYmd).where('visitDate', '<=', b.toYmd).get()); }
      catch (_) { return []; }   // 보조 조회 — 실패해도 안내하지 않음
    })();
    var txs = safe('재고 원장(inventoryTransactions)', async function () {
      return docs(await db.collection('inventoryTransactions').where('createdAt', '>=', b.fromIso).where('createdAt', '<', b.toIsoExclusive).get());
    }, []);
    var procDocs = safe('시술 마스터(procedures)', async function () { return docs(await db.collection('procedures').get()); }, []);
    var equip = safe('장비 원가(erpEquipment)', async function () { return docs(await db.collection('erpEquipment').get()); }, []);
    var ptimes = safe('시술시간(procedureTimes/main)', async function () {
      var d = await db.collection('procedureTimes').doc('main').get(); return d.exists ? (d.data() || {}) : {};
    }, {});
    var settings = (async function () {
      try { if (typeof loadErpSettings === 'function') return await loadErpSettings(); } catch (_) { }
      return (typeof _erpSettings !== 'undefined' && _erpSettings) || {};
    })();
    var inv = (async function () {
      try { if (typeof _ensureInvItems === 'function') return (await _ensureInvItems()) || []; } catch (_) { }
      return [];
    })();
    var fee = (async function () {
      try { if (typeof ensureFeeData === 'function') return (await ensureFeeData()) || []; } catch (_) { }
      return [];
    })();

    // ERP 4-3 — 데드스톡 판정용 최근 90일 원장(보조 · 실패해도 안내만), 매입 폴백 receiveHistory, 기초재고 실사(stockCounts)
    state.deadTxFailed = false;
    var nowMs = Date.now();
    var txs90 = (async function () {
      try {
        var iso90 = new Date(nowMs - 91 * 86400000).toISOString();
        return docs(await db.collection('inventoryTransactions').where('createdAt', '>=', iso90).get());
      } catch (_) { state.deadTxFailed = true; return []; }
    })();
    var recv = safe('입고 이력(receiveHistory)', async function () {
      return docs(await db.collection('receiveHistory').where('receiveDate', '>=', b.fromYmd).where('receiveDate', '<=', b.toYmd).get());
    }, []);
    var counts = (async function () {
      try {
        var f = new Date(Date.parse(b.fromYmd + 'T00:00:00Z') - 9 * 3600e3 - 8 * 86400000).toISOString();
        var t = new Date(Date.parse(b.fromYmd + 'T00:00:00Z') - 9 * 3600e3 + 86400000).toISOString();
        return docs(await db.collection('stockCounts').where('createdAt', '>=', f).where('createdAt', '<', t).get());
      } catch (_) { return []; }   // 선택 입력 — 없으면 원장으로 기초재고를 재구성
    })();

    var got = await Promise.all([vByDate, vByVisitDate, txs, procDocs, equip, ptimes, settings, inv, fee, txs90, recv, counts]);
    var invList = Array.isArray(got[7]) ? got[7] : [];
    if (!invList.length) {
      invList = await safe('재고(inventory)', async function () { return docs(await db.collection('inventory').get()); }, []);
    }
    // 제품 계산용 원장 = 기간 ∪ 최근 90일 (doc id 중복 제거). 시술 ROI(4-2)는 예전처럼 기간 원장만 쓴다.
    var txSeen = {}, productTxs = [];
    (got[2] || []).concat(got[9] || []).forEach(function (t) {
      if (!t) return;
      if (t.id) { if (txSeen[t.id]) return; txSeen[t.id] = true; }
      productTxs.push(t);
    });
    var seen = {}, visits = [];
    got[0].concat(got[1]).forEach(function (v) {
      if (!v || seen[v.id]) return;
      seen[v.id] = true;
      var m = v;
      if (typeof _migrateVisit === 'function') { try { m = _migrateVisit(v); m.id = v.id; } catch (_) { m = v; } }
      visits.push(m);
    });
    var refs = lib.voucherRefsOf(visits);
    var vouchers = [];
    if (refs.length) {
      var deniedOnce = false;
      vouchers = (await Promise.all(refs.map(function (id) {
        return db.collection('vouchers').doc(id).get().then(function (d) {
          if (!d.exists) return null; var x = d.data() || {}; x.id = d.id; return x;
        }).catch(function (e) { if (!deniedOnce) { deniedOnce = true; state.failed.push({ label: '바우처(vouchers)', denied: isDenied(e) }); } return null; });
      }))).filter(Boolean);
    }
    return {
      visits: visits,
      txs: got[2],
      procedures: lib.buildRoiProcedures(got[8], got[3]),
      erpEquipment: got[4],
      opts: { inventory: invList, vouchers: vouchers, procedureTimes: got[5], settings: got[6] || {} },
      productTxs: productTxs,
      receiveHistory: got[10] || [],
      stockCounts: got[11] || [],
      now: nowMs
    };
  }

  // ── 진입 ──
  async function init(force) {
    var root = $('erpDashBody');
    if (!allowed()) {
      state.data = null; state.result = null;
      if (root) root.innerHTML = '<div class="empty" style="padding:1.5rem .5rem">📊 경영 대시보드는 원장·관리자 계정만 볼 수 있어요.</div>';
      var s = $('erpDashSummary'); if (s) s.innerHTML = '';
      return;
    }
    if (!R() || typeof R().computeProcedureRoi !== 'function' || typeof R().dashboardPeriod !== 'function') {
      if (root) root.innerHTML = '<div class="empty">계산 모듈(erp-roi.js)을 불러오지 못했습니다. 새로고침해 주세요.</div>';
      return;
    }
    if (!state.sort) state.sort = { key: R().DEFAULT_SORT.key, dir: R().DEFAULT_SORT.dir };
    renderPeriodBar();
    renderSubTabs();
    if (force || !state.result) await reload();
    else renderAll();
  }

  function setPeriod(kind) {
    state.periodKind = kind;
    if (kind !== 'custom') state.custom = { from: '', to: '' };
    reload();
  }
  function onCustomDate() {
    var f = $('erpDashFrom'), t = $('erpDashTo');
    state.custom = { from: f ? f.value : '', to: t ? t.value : '' };
    if (!state.custom.from && !state.custom.to) { state.periodKind = 'this_month'; }
    else state.periodKind = 'custom';
    reload();
  }

  async function reload() {
    if (!allowed()) return init();
    var lib = R();
    var p = lib.dashboardPeriod(state.periodKind, Date.now(), state.custom);
    state.period = p;
    state.chip = null;
    renderPeriodBar();
    var my = ++state.seq;
    state.loading = true;
    var line = $('erpDashStatus');
    if (line) { line.textContent = '불러오는 중… (' + p.from + ' ~ ' + p.to + ')'; line.style.display = ''; }
    var body = $('erpDashBody');
    if (body && !state.result) body.innerHTML = '<div class="empty">불러오는 중...</div>';
    try {
      var data = await loadData(p);
      if (my !== state.seq) return;          // 그 사이 기간이 또 바뀜
      state.data = data;
      state.result = lib.computeProcedureRoi(data.visits, data.txs, data.procedures, data.erpEquipment, { from: p.from, to: p.to }, data.opts);
      state.product = computeProduct(data, p);
    } catch (e) {
      if (my !== state.seq) return;
      console.warn('[경영 대시보드] 계산 실패:', e);
      state.data = null;
      state.product = null;
      state.result = { rows: [], categories: [], summary: {}, warnings: [] };
      state.failed.push({ label: '계산 오류: ' + ((e && e.message) || e), denied: false });
    } finally {
      if (my === state.seq) state.loading = false;
    }
    renderAll();
  }

  // ERP 4-3 제품·로스 계산 — 실패해도 시술 ROI 는 살린다
  function computeProduct(data, p) {
    var lib = R();
    if (!lib || typeof lib.computeProductRoi !== 'function') return { error: '계산 모듈(erp-roi.js 4-3)이 없습니다' };
    try {
      var period = { from: p.from, to: p.to, days: p.days };
      var items = data.opts.inventory || [];
      var result = lib.computeProductRoi(items, data.productTxs || data.txs, data.visits, data.opts.vouchers, period,
        { receiveHistory: data.receiveHistory, stockCounts: data.stockCounts, now: data.now, procedures: data.procedures });
      var loss = lib.summarizeLossAndDeadstock(result, data.productTxs || data.txs, items, period, {});
      var brand = lib.buildBrandComparison(items, {});
      return { result: result, loss: loss, brand: brand };
    } catch (e) {
      console.warn('[경영 대시보드] 제품 ROI 계산 실패:', e);
      return { error: (e && e.message) || String(e) };
    }
  }

  // ── 그리기 ──
  function renderAll() {
    renderPeriodBar();
    renderSummary();
    renderSubTabs();
    renderStatus();
    renderBody();
  }

  function renderPeriodBar() {
    var el = $('erpDashPeriod'); if (!el) return;
    var lib = R(); if (!lib) return;
    var p = state.period || lib.dashboardPeriod(state.periodKind, Date.now(), state.custom);
    var btn = function (k) {
      var on = state.periodKind === k && !(p.error && k === 'custom');
      return '<button type="button" class="view-btn" data-k="' + k + '" onclick="ErpDashTab.setPeriod(\'' + k + '\')" style="' +
        (on ? 'background:#4f46e5;color:#fff;border-color:#4f46e5' : '') + '">' + esc(lib.PERIOD_LABEL[k]) + '</button>';
    };
    var fromV = state.periodKind === 'custom' ? (state.custom.from || '') : p.from;
    var toV = state.periodKind === 'custom' ? (state.custom.to || '') : p.to;
    var note = '';
    if (p.error) note = '<span style="color:#b91c1c">날짜 형식이 올바르지 않아 이번 달로 계산했어요.</span>';
    else if (p.swapped) note = '<span style="color:#b45309">종료일이 시작일보다 빨라 두 날짜를 바꿔 계산했어요.</span>';
    el.innerHTML = '<div style="display:flex;gap:.35rem;flex-wrap:wrap;align-items:center">' +
      ['this_month', 'last_month', 'last_30', 'last_90'].map(btn).join('') + '</div>' +
      '<div style="display:flex;gap:.35rem;flex-wrap:wrap;align-items:center;margin-top:.4rem;font-size:.8rem">' +
      '<input type="date" id="erpDashFrom" value="' + esc(fromV) + '" onchange="ErpDashTab.onCustomDate()" style="padding:.3rem .4rem;border:1px solid #d1d5db;border-radius:var(--r-sm)">' +
      '<span>~</span>' +
      '<input type="date" id="erpDashTo" value="' + esc(toV) + '" onchange="ErpDashTab.onCustomDate()" style="padding:.3rem .4rem;border:1px solid #d1d5db;border-radius:var(--r-sm)">' +
      '<span style="color:var(--text-secondary)">' + esc(p.label) + ' · ' + esc(p.from) + ' ~ ' + esc(p.to) + ' (' + p.days + '일, 한국 시간)</span>' +
      (note ? '<span>' + note + '</span>' : '') + '</div>';
  }

  function tile(label, value, sub, color) {
    return '<div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:var(--r-sm);padding:.5rem .6rem">' +
      '<div style="font-size:.72rem;color:var(--text-secondary)">' + esc(label) + '</div>' +
      '<div style="font-size:1rem;font-weight:700;color:' + (color || '#111827') + ';margin-top:.1rem">' + esc(value) + '</div>' +
      (sub ? '<div style="font-size:.7rem;color:var(--text-muted)">' + esc(sub) + '</div>' : '') + '</div>';
  }
  function renderSummary() {
    var el = $('erpDashSummary'); if (!el) return;
    var lib = R();
    if (!state.result) { el.innerHTML = ''; return; }
    var s = lib.dashboardSummary(state.result);
    el.innerHTML = tile('시술 매출 (차팅 합계)', lib.fmtWon(s.revenue), '') +
      tile('실재료비', lib.fmtWon(s.materialCost), '원가율 ' + lib.fmtPct(s.materialPct)) +
      tile('장비·위생비', lib.fmtWon(s.equipHygieneCost), '장비 ' + lib.fmtWon(s.equipCost) + ' · 위생 ' + lib.fmtWon(s.hygieneCost)) +
      tile('순마진', lib.fmtWon(s.margin), '마진율 ' + lib.fmtPct(s.marginPct), s.margin < 0 ? '#b91c1c' : '#047857') +
      tile('표본', '시술 ' + s.procedureCount + '종 / ' + s.caseCount + '건', s.lowSampleCount ? '표본 부족 ' + s.lowSampleCount + '종' : '') +
      productTiles();
  }
  // ERP 4-3 — 폐기·부족 손실 / 데드스톡(잠긴 자본) 실데이터
  function productTiles() {
    var lib = R(), pr = state.product;
    if (!pr || pr.error || !pr.loss) return tile('폐기·부족 손실', '—', pr && pr.error ? '제품 계산 실패' : '') + tile('데드스톡 (잠긴 자본)', '—', '');
    var L = pr.loss;
    return tile('폐기·부족 손실', lib.fmtWon(L.totalLossWon), '폐기 ' + lib.fmtWon(L.disposeLossWon) + ' · 실사 부족 ' + lib.fmtWon(L.auditLossWon) +
        ' · 로스율 ' + lib.fmtPct(L.lossRatePct), L.totalLossWon > 0 ? '#b91c1c' : '') +
      tile('데드스톡 (잠긴 자본)', lib.fmtWon(L.lockedCapitalWon), L.deadstockCount + '품목 · ' + (pr.result.deadstockDays || 90) + '일 미소비', L.deadstockCount ? '#b45309' : '');
  }

  function renderStatus() {
    var el = $('erpDashStatus'); if (!el) return;
    if (state.loading) return;
    var parts = [];
    if (state.failed.length) {
      var den = state.failed.filter(function (f) { return f.denied; }).map(function (f) { return f.label; });
      var oth = state.failed.filter(function (f) { return !f.denied; }).map(function (f) { return f.label; });
      if (den.length) parts.push('⚠ 읽기 권한 없음: ' + den.join(', ') + ' — 빈 값으로 계산했어요');
      if (oth.length) parts.push('⚠ 읽기 실패: ' + oth.join(', '));
    }
    var w = state.result && state.result.warnings ? state.result.warnings.length : 0;
    if (w) parts.push('매출 경고 ' + w + '건(바우처 정보 없음 등 — 매출 0으로 계산)');
    el.innerHTML = parts.map(function (t) { return '<div>' + esc(t) + '</div>'; }).join('');
    el.style.display = parts.length ? '' : 'none';
  }

  var SUBS = [
    { k: 'roi', t: '시술 ROI' },
    { k: 'brand', t: '제품·브랜드 ROI' },
    { k: 'loss', t: '로스·누출' },
    { k: 'order', t: '발주 최적화' }
  ];
  function renderSubTabs() {
    var el = $('erpDashSubTabs'); if (!el) return;
    el.innerHTML = SUBS.map(function (s) {
      var on = state.sub === s.k;
      return '<button type="button" onclick="ErpDashTab.setSub(\'' + s.k + '\')" style="flex:1;min-width:max-content;padding:.45rem .6rem;font-size:.82rem;font-weight:' + (on ? 700 : 500) +
        ';border:none;border-bottom:2px solid ' + (on ? '#4f46e5' : 'transparent') + ';background:none;color:' + (on ? '#4f46e5' : 'var(--text-secondary)') + ';cursor:pointer">' + esc(s.t) + '</button>';
    }).join('');
  }
  function setSub(k) { state.sub = k; renderSubTabs(); renderBody(); }

  function renderBody() {
    var el = $('erpDashBody'); if (!el) return;
    if (state.sub === 'order') { el.innerHTML = '<div class="empty" style="padding:1.5rem .5rem">📦 발주 최적화 — 준비 중</div>'; return; }
    if (state.sub === 'brand') { el.innerHTML = productBodyHtml(); return; }
    if (state.sub === 'loss') { el.innerHTML = lossBodyHtml(); return; }
    if (state.loading && !state.result) { el.innerHTML = '<div class="empty">불러오는 중...</div>'; return; }
    var res = state.result;
    if (!res || !res.rows || !res.rows.length) {
      el.innerHTML = '<div class="empty" style="padding:1.5rem .5rem">선택한 기간에 시술 데이터가 없습니다.</div>';
      return;
    }
    el.innerHTML = chipsHtml() + tableHtml();
  }

  // ── Top 칩 ──
  var CHIP_META = {
    topMargin: { t: '💎 고마진 효자 Top 5', c: '#047857', bg: '#ecfdf5' },
    topDoctorHourly: { t: '⏱ 원장 시간당 Top 5', c: '#1d4ed8', bg: '#eff6ff' },
    caution: { t: '📉 저마진/원가율 주의', c: '#b91c1c', bg: '#fef2f2' }
  };
  function chipsHtml() {
    var lib = R();
    var chips = lib.roiTopChips(state.result.rows);
    return '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:.4rem;margin-bottom:.6rem">' +
      ['topMargin', 'topDoctorHourly', 'caution'].map(function (type) {
        var m = CHIP_META[type], list = chips[type] || [];
        var on = state.chip && state.chip.type === type;
        var items = list.length ? list.map(function (x, i) {
          var v = type === 'caution' ? (x.reasons || []).join(' · ') : lib.fmtWon(x.value) + (type === 'topDoctorHourly' ? '/h' : '');
          return '<div style="display:flex;gap:.3rem;font-size:.74rem;line-height:1.45"><span style="color:var(--text-muted)">' + (i + 1) + '.</span>' +
            '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(x.procName) + (x.lowSample ? ' <span style="color:#b45309">·표본↓</span>' : '') + '</span>' +
            '<span style="font-weight:600;color:' + m.c + ';white-space:nowrap">' + esc(v) + '</span></div>';
        }).join('') : '<div style="font-size:.74rem;color:var(--text-muted)">해당 시술 없음</div>';
        return '<button type="button" ' + (list.length ? 'onclick="ErpDashTab.toggleChip(\'' + type + '\')"' : 'disabled') +
          ' style="text-align:left;padding:.45rem .55rem;border:1.5px solid ' + (on ? m.c : '#e5e7eb') + ';background:' + (on ? m.bg : '#fff') +
          ';border-radius:var(--r-sm);cursor:' + (list.length ? 'pointer' : 'default') + '">' +
          '<div style="font-size:.78rem;font-weight:700;color:' + m.c + ';margin-bottom:.2rem">' + m.t + (on ? ' · 필터 중 ✕' : '') + '</div>' + items + '</button>';
      }).join('') + '</div>';
  }
  function toggleChip(type) {
    if (state.chip && state.chip.type === type) state.chip = null;
    else {
      var chips = R().roiTopChips(state.result ? state.result.rows : []);
      var keys = (chips[type] || []).map(function (x) { return x.key; });
      state.chip = keys.length ? { type: type, keys: keys } : null;
    }
    renderBody();
  }

  // ── 표 ──
  function tableHtml() {
    var lib = R();
    var cols = lib.ROI_COLUMNS;
    var list = lib.buildRoiTable(state.result, { sort: state.sort, groupByCategory: state.group, onlyKeys: state.chip ? state.chip.keys : undefined });
    var th = cols.map(function (c, i) {
      var sk = c.sortKey || c.key;
      var arrow = c.id === 'sample' ? '' : lib.sortArrow(state.sort, sk);
      var onclk = c.id === 'sample' ? '' : ' onclick="ErpDashTab.sortBy(\'' + sk + '\')"';
      return '<th' + onclk + ' style="position:sticky;top:0;background:#f3f4f6;padding:.4rem .45rem;font-size:.72rem;font-weight:700;color:#374151;white-space:nowrap;cursor:' +
        (c.id === 'sample' ? 'default' : 'pointer') + ';text-align:' + (i === 0 ? 'left' : 'right') + (i === 0 ? ';left:0;z-index:2' : '') + '">' + esc(c.label) +
        (arrow ? ' <span style="color:#4f46e5">' + arrow + '</span>' : '') + '</th>';
    }).join('');
    var td = 'padding:.38rem .45rem;font-size:.76rem;border-bottom:1px solid #f3f4f6;white-space:nowrap;text-align:right';
    var body = list.map(function (it) {
      if (it.kind === 'category') {
        return '<tr style="background:#eef2ff;font-weight:700">' +
          '<td style="' + td + ';text-align:left;position:sticky;left:0;background:#eef2ff">' + esc(it.label) + '</td>' +
          '<td style="' + td + '">' + it.count + '</td>' +
          '<td style="' + td + '">' + esc(it.revenuePerCaseText) + '</td>' +
          '<td style="' + td + '">' + esc(it.costPerCaseText) + '</td>' +
          '<td style="' + td + '">' + esc(it.marginPerCaseText) + '</td>' +
          '<td style="' + td + '">' + esc(it.marginPctText) + '</td>' +
          '<td style="' + td + '" colspan="3">총 순마진 ' + esc(it.marginText) + '</td>' +
          '<td style="' + td + '">' + esc(it.roiMultipleText) + '</td>' +
          '<td style="' + td + '">매출 ' + esc(it.revenueText) + '</td></tr>';
      }
      var r = it.row;
      var hl = state.chip && state.chip.keys.indexOf(r.key) >= 0;
      var bg = hl ? (CHIP_META[state.chip.type] || {}).bg || '#fff' : '#fff';
      var cells = cols.map(function (c, i) {
        var txt;
        if (c.id === 'sample') {
          txt = r.lowSample ? '<span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:.68rem;font-weight:700">표본 부족(&lt;' + lib.MIN_SAMPLE + ')</span>'
            : '<span style="color:#047857">' + r.count + '건</span>';
        } else if (i === 0) {
          txt = esc(r.procName || '(이름 없음)') + '<div style="font-size:.66rem;color:var(--text-muted)">' + esc(r.category || '') +
            (r.doctorInvolved === false ? ' · 원장 미관여' : '') +
            (r.materialCostSource === 'standard_fallback' ? ' · 표준원가' : r.materialCostSource === 'mixed' ? ' · 일부 표준원가' : '') +
            (r.timeReplaced ? ' · 실측시간' : '') + '</div>';
        } else {
          txt = esc(lib.fmtCell(r, c));
          if (c.key === 'marginPerCase' || c.key === 'marginPct') { if (Number(r[c.key]) < 0) txt = '<span style="color:#b91c1c">' + txt + '</span>'; }
        }
        return '<td style="' + td + (i === 0 ? ';text-align:left;position:sticky;left:0;background:' + bg + ';max-width:180px;white-space:normal' : '') + '">' + txt + '</td>';
      }).join('');
      return '<tr data-key="' + esc(r.key) + '" onclick="ErpDashTab.openDetail(this.getAttribute(\'data-key\'))" style="cursor:pointer;background:' + bg + '">' + cells + '</tr>';
    }).join('');
    var tools = '<div style="display:flex;gap:.4rem;align-items:center;flex-wrap:wrap;margin-bottom:.35rem;font-size:.76rem;color:var(--text-secondary)">' +
      '<label style="display:flex;gap:.25rem;align-items:center;cursor:pointer"><input type="checkbox" ' + (state.group ? 'checked' : '') + ' onchange="ErpDashTab.toggleGroup(this.checked)"> 카테고리 합계 행 보기</label>' +
      '<span>· 헤더를 누르면 정렬 (기본 총 순마진 ▼)</span>' +
      (state.sort && !(state.sort.key === 'margin' && state.sort.dir === 'desc') ? '<button type="button" class="view-btn" style="padding:.15rem .5rem;font-size:.72rem" onclick="ErpDashTab.sortBy(null)">기본 정렬</button>' : '') +
      (state.chip ? '<button type="button" class="view-btn" style="padding:.15rem .5rem;font-size:.72rem" onclick="ErpDashTab.toggleChip(\'' + state.chip.type + '\')">칩 필터 해제 ✕</button>' : '') +
      '</div>';
    return tools + '<div style="overflow:auto;max-height:65vh;border:1px solid #e5e7eb;border-radius:var(--r-sm)">' +
      '<table style="width:100%;border-collapse:collapse;min-width:900px"><thead><tr>' + th + '</tr></thead><tbody>' + body + '</tbody></table></div>' +
      '<div style="font-size:.7rem;color:var(--text-muted);margin-top:.35rem;line-height:1.5">건당실원가 = 재료(실차감, 없으면 표준 레시피) + 장비 + 위생비. 시간당 마진 = 총 순마진 ÷ (건수 × 소요분). ' +
      '원장1h 마진은 원장 관여 시술만. 행을 누르면 상세.</div>';
  }
  function sortBy(key) {
    var lib = R();
    state.sort = key ? lib.nextSort(state.sort, key) : { key: lib.DEFAULT_SORT.key, dir: lib.DEFAULT_SORT.dir };
    renderBody();
  }
  function toggleGroup(on) { state.group = !!on; renderBody(); }

  // ── 상세 모달 ──
  function closeDetail() { var m = $('erpDashDetailModal'); if (m) m.remove(); }
  function openDetail(key) {
    var lib = R();
    if (!state.result || !state.data) return;
    var row = null;
    state.result.rows.forEach(function (r) { if (r.key === key) row = r; });
    if (!row) return;
    var d;
    try {
      var p = state.period;
      d = lib.buildRoiDetail(key, { visits: state.data.visits, txs: state.data.txs, procedures: state.data.procedures,
        erpEquipment: state.data.erpEquipment, period: { from: p.from, to: p.to }, opts: state.data.opts, row: row });
    } catch (e) { console.warn('[경영 대시보드] 상세 계산 실패:', e); d = null; }
    closeDetail();
    var ov = document.createElement('div');
    ov.id = 'erpDashDetailModal';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99000;display:flex;align-items:flex-end;justify-content:center';
    ov.onclick = function (e) { if (e.target === ov) closeDetail(); };
    var sec = function (t, inner) { return '<div style="margin-top:.75rem"><div style="font-size:.8rem;font-weight:700;color:#374151;margin-bottom:.3rem">' + t + '</div>' + inner + '</div>'; };
    var kv = function (k, v, strong) { return '<div style="display:flex;justify-content:space-between;gap:.5rem;font-size:.78rem;padding:.2rem 0;border-bottom:1px dashed #f3f4f6"><span style="color:var(--text-secondary)">' + k + '</span><span style="' + (strong ? 'font-weight:700' : '') + '">' + v + '</span></div>'; };
    var html = '<div style="background:#fff;border-radius:14px 14px 0 0;max-width:640px;width:100%;max-height:88vh;overflow:auto;padding:1rem 1rem 1.4rem;box-shadow:0 -8px 30px rgba(0,0,0,.2)">' +
      '<div style="display:flex;align-items:flex-start;gap:.5rem"><div style="flex:1;min-width:0"><div style="font-size:1rem;font-weight:700">' + esc(row.procName) + '</div>' +
      '<div style="font-size:.74rem;color:var(--text-secondary)">' + esc(row.category) + ' · ' + row.count + '건 · ' + esc(state.period.from) + ' ~ ' + esc(state.period.to) +
      (row.lowSample ? ' · <span style="color:#b45309;font-weight:700">표본 부족(&lt;' + lib.MIN_SAMPLE + ')</span>' : '') + '</div></div>' +
      '<button type="button" class="view-btn" onclick="ErpDashTab.closeDetail()">닫기</button></div>';
    html += sec('요약', kv('매출', esc(lib.fmtWon(row.revenue)), true) + kv('총원가', esc(lib.fmtWon(row.cost))) +
      kv('순마진', esc(lib.fmtWon(row.margin)) + ' (' + esc(lib.fmtPct(row.marginPct)) + ')', true) +
      kv('시간', '소요 ' + esc(lib.fmtMin(row.avgMin)) + (row.timeReplaced ? ' (실측 ' + row.timeSampleCount + '건)' : ' (계획)') + ' · 원장 ' + esc(lib.fmtMin(row.doctorMin))) +
      kv('시간당 / 원장1h 마진', esc(lib.fmtWon(row.hourlyMargin)) + ' / ' + esc(row.doctorHourlyMargin == null ? '—' : lib.fmtWon(row.doctorHourlyMargin))));
    if (!d) {
      html += '<div class="empty">상세를 계산하지 못했습니다.</div>';
    } else {
      html += sec('💰 매출 구성', d.revenueMix.map(function (m) {
        return kv(esc(m.label) + (m.count ? ' <span style="color:var(--text-muted)">' + m.count + '건</span>' : ''), esc(lib.fmtWon(m.amount)));
      }).join('') + '<div style="font-size:.68rem;color:var(--text-muted);margin-top:.2rem">차팅 오더에는 현금·카드 구분이 없어 단건 결제는 대부분 \'결제수단 미기록\'으로 나옵니다(오더에 payMethod 가 있으면 나눔). 회차권·S/V 는 1회분(총액÷회차), 금액권은 사용액.</div>');
      var srcLabel = { actual_tx: '전부 실차감', standard_fallback: '전부 표준레시피 폴백', mixed: '실차감 + 일부 표준레시피' }[d.material.source] || d.material.source;
      var aItems = d.material.actualItems.length ? '<table style="width:100%;border-collapse:collapse;margin-top:.25rem">' + d.material.actualItems.map(function (a) {
        return '<tr><td style="font-size:.74rem;padding:.15rem 0">' + esc(a.name) + '</td><td style="font-size:.74rem;text-align:right">' + esc(String(a.qtyBase)) + ' ' + esc(a.baseUnit) + '</td><td style="font-size:.74rem;text-align:right;width:90px">' + esc(lib.fmtWon(a.cost)) + '</td></tr>';
      }).join('') + '</table>' : '';
      html += sec('🧾 원가 세부', kv('재료원가 출처', esc(srcLabel)) +
        kv('실차감 재료원가', esc(lib.fmtWon(d.material.actualTotal)) + ' <span style="color:var(--text-muted)">(' + d.material.actualCases + '건 · tx ' + d.material.actualTxCount + ')</span>') +
        aItems +
        kv('표준레시피 폴백', esc(lib.fmtWon(d.material.standardTotal)) + ' <span style="color:var(--text-muted)">(' + d.material.fallbackCases + '건 × ' + esc(lib.fmtWon(d.material.standardPerCase)) + ')</span>') +
        kv('장비원가', esc(lib.fmtWon(d.equipment.total)) + ' <span style="color:var(--text-muted)">(건당 ' + esc(lib.fmtWon(d.equipment.perCase)) + ' · ' + esc({ equipment_usage: '샷·팁 사용량', equip_cost_per_use: '건당 고정', none: '미설정' }[d.equipment.source] || d.equipment.source) + ')</span>') +
        kv('위생비', esc(lib.fmtWon(d.hygiene.total)) + ' <span style="color:var(--text-muted)">(건당 ' + esc(lib.fmtWon(d.hygiene.perCase)) + ')</span>') +
        (d.equipment.missingEq && d.equipment.missingEq.length ? '<div style="font-size:.7rem;color:#b45309">⚠ 장비 원가 문서 없음: ' + esc(d.equipment.missingEq.join(', ')) + '</div>' : ''));
      var bomRows = d.bom.length ? d.bom.map(function (b) {
        var err = b.error === 'NOITEM' ? '<span style="color:#b91c1c">⚠ 재고 품목 없음</span>' : b.error === 'UNIT' ? '<span style="color:#b91c1c">⚠ 단위 불일치</span>' : '';
        return '<tr><td style="font-size:.74rem;padding:.2rem .25rem">' + esc(b.name) + (b.optional ? ' <span style="color:var(--text-muted)">(선택)</span>' : '') + '</td>' +
          '<td style="font-size:.74rem;text-align:right;padding:.2rem .25rem">' + esc(String(b.qty == null ? '' : b.qty)) + ' ' + esc(b.unit) + (b.baseQty != null ? '<div style="font-size:.66rem;color:var(--text-muted)">= ' + b.baseQty + ' ' + esc(b.baseUnit) + '</div>' : '') + '</td>' +
          '<td style="font-size:.74rem;text-align:right;padding:.2rem .25rem">' + (err || esc(lib.fmtWon(b.unitCost)) + '/' + esc(b.baseUnit || '단위')) + '</td>' +
          '<td style="font-size:.74rem;text-align:right;padding:.2rem .25rem;font-weight:600">' + (b.cost == null ? '—' : esc(lib.fmtWon(b.cost))) + '</td></tr>';
      }).join('') + '<tr><td colspan="3" style="font-size:.74rem;text-align:right;padding:.25rem;font-weight:700">1건 표준 재료원가</td><td style="font-size:.74rem;text-align:right;padding:.25rem;font-weight:700">' + esc(lib.fmtWon(d.material.standardPerCase)) + '</td></tr>'
        : '<tr><td colspan="4" style="font-size:.74rem;color:var(--text-muted);padding:.3rem">시술 마스터에 레시피가 없습니다.</td></tr>';
      html += sec('📋 BOM · 단가 (표준 레시피 1건)', '<table style="width:100%;border-collapse:collapse"><thead><tr>' +
        ['품목', '사용량', '단가', '원가'].map(function (h, i) { return '<th style="font-size:.7rem;color:#6b7280;text-align:' + (i ? 'right' : 'left') + ';padding:.2rem .25rem;border-bottom:1px solid #e5e7eb">' + h + '</th>'; }).join('') +
        '</tr></thead><tbody>' + bomRows + '</tbody></table>');
      if (row.revenueWarnings && row.revenueWarnings.length) html += '<div style="font-size:.72rem;color:#b45309;margin-top:.5rem">⚠ 매출 경고 ' + row.revenueWarnings.length + '건 (바우처 문서 없음·회차 정보 오류 → 매출 0)</div>';
    }
    html += '</div>';
    ov.innerHTML = html;
    document.body.appendChild(ov);
  }

  // ═════════════ ERP 4-3 🧴 제품·브랜드 ROI ═════════════
  var TH = 'position:sticky;top:0;background:#f3f4f6;padding:.4rem .45rem;font-size:.72rem;font-weight:700;color:#374151;white-space:nowrap';
  var TD = 'padding:.38rem .45rem;font-size:.76rem;border-bottom:1px solid #f3f4f6;white-space:nowrap;text-align:right';
  var STATUS_BADGE = {
    deadstock: '<span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#e5e7eb;color:#374151;font-size:.68rem;font-weight:700">💤 데드스톡</span>',
    overstock: '<span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:.68rem;font-weight:700">⚠️ 과다</span>',
    normal: '<span style="color:#047857;font-size:.72rem">정상</span>'
  };
  function productNotReady() {
    if (state.loading && !state.product) return '<div class="empty">불러오는 중...</div>';
    var pr = state.product;
    if (!pr) return '<div class="empty" style="padding:1.5rem .5rem">선택한 기간에 제품 데이터가 없습니다.</div>';
    if (pr.error) return '<div class="empty" style="padding:1.5rem .5rem">제품 ROI 를 계산하지 못했습니다: ' + esc(pr.error) + '</div>';
    return '';
  }
  function productBodyHtml() {
    var nr = productNotReady(); if (nr) return nr;
    var lib = R(), res = state.product.result;
    if (!state.pSort) state.pSort = { key: lib.PRODUCT_DEFAULT_SORT.key, dir: lib.PRODUCT_DEFAULT_SORT.dir };
    var s = res.summary;
    var head = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:.4rem;margin-bottom:.6rem">' +
      tile('기간 매입액', lib.fmtWon(s.purchaseWon), '') +
      tile('소비 원가', lib.fmtWon(s.consumeCostWon), '사용 + 실사용 차액 + 폐기') +
      tile('귀속 매출', lib.fmtWon(s.attributedRevenueWon), '제품 ROI ' + lib.fmtMult(s.productRoi)) +
      tile('매입 대비 창출', lib.fmtMult(s.revenueOverPurchase), '귀속매출 ÷ 매입액') + '</div>';
    var table;
    var active = res.rows.filter(function (r) { return r.hasActivity; });
    if (s.empty || !active.length) table = '<div class="empty" style="padding:1.2rem .5rem">선택한 기간에 제품 데이터가 없습니다.</div>';
    else table = productTableHtml(active);
    return head + table + deadSectionHtml() + brandSectionHtml();
  }
  function productTableHtml(rows) {
    var lib = R(), cols = lib.PRODUCT_COLUMNS;
    var sorted = lib.sortProductRows(rows, state.pSort);
    var th = cols.map(function (c, i) {
      var arrow = lib.sortArrow(state.pSort, c.key);
      return '<th onclick="ErpDashTab.productSortBy(\'' + c.key + '\')" style="' + TH + ';cursor:pointer;text-align:' + (i === 0 ? 'left' : 'right') + (i === 0 ? ';left:0;z-index:2' : '') + '">' +
        esc(c.label) + (arrow ? ' <span style="color:#4f46e5">' + arrow + '</span>' : '') + '</th>';
    }).join('');
    var body = sorted.map(function (r) {
      var cells = cols.map(function (c, i) {
        var txt;
        if (i === 0) {
          txt = esc(r.name) + '<div style="font-size:.66rem;color:var(--text-muted)">' + esc(r.category || '') +
            (r.discontinued ? ' · 단종' : '') + (r.isFreeGift ? ' · 🎁 증정' : '') +
            (r.purchaseSource === 'receive_history' ? ' · 매입=입고이력' : '') + '</div>';
        } else if (c.key === 'status') txt = STATUS_BADGE[r.status] || STATUS_BADGE.normal;
        else if (c.key === 'turnover') {
          txt = esc(lib.fmtTurnover(r.turnover)) + (r.turnoverAnnual != null ? '<div style="font-size:.64rem;color:var(--text-muted)">연 ' + esc(lib.fmtTurnover(r.turnoverAnnual)) + '</div>' : '');
        } else {
          txt = esc(lib.fmtProductCell(r, c));
          if (c.key === 'disposeLossWon' && r.disposeLossWon > 0) txt = '<span style="color:#b91c1c">' + txt + '</span>';
        }
        return '<td style="' + TD + (i === 0 ? ';text-align:left;position:sticky;left:0;background:#fff;max-width:180px;white-space:normal' : '') + '">' + txt + '</td>';
      }).join('');
      return '<tr data-item="' + esc(r.itemId) + '" onclick="ErpDashTab.openProductDetail(this.getAttribute(\'data-item\'))" style="cursor:pointer">' + cells + '</tr>';
    }).join('');
    var isDef = state.pSort.key === lib.PRODUCT_DEFAULT_SORT.key && state.pSort.dir === lib.PRODUCT_DEFAULT_SORT.dir;
    return '<div style="display:flex;gap:.4rem;align-items:center;flex-wrap:wrap;margin-bottom:.35rem;font-size:.76rem;color:var(--text-secondary)">' +
      '<span>헤더를 누르면 정렬 (기본 귀속매출 ▼) · 기간에 매입·사용·폐기·귀속매출이 있는 품목 ' + rows.length + '개</span>' +
      (isDef ? '' : '<button type="button" class="view-btn" style="padding:.15rem .5rem;font-size:.72rem" onclick="ErpDashTab.productSortBy(null)">기본 정렬</button>') + '</div>' +
      '<div style="overflow:auto;max-height:60vh;border:1px solid #e5e7eb;border-radius:var(--r-sm)">' +
      '<table style="width:100%;border-collapse:collapse;min-width:820px"><thead><tr>' + th + '</tr></thead><tbody>' + body + '</tbody></table></div>' +
      '<div style="font-size:.7rem;color:var(--text-muted);margin-top:.35rem;line-height:1.5">귀속매출 = 품목이 쓰인 준비카드 매출 × (그 카드 재료원가 중 이 품목 비중). 제품ROI = 귀속매출 ÷ 소비원가. ' +
      '회전율 = 기간 사용량 ÷ 평균재고((기초+기말)/2), 아래 작은 글씨는 연환산. DOH = 기간일수 ÷ 회전율. 행을 누르면 상세.</div>';
  }
  function productSortBy(key) {
    var lib = R();
    state.pSort = lib.nextProductSort(state.pSort, key);
    renderBody();
  }
  function toggleSection(which) {
    if (which === 'dead') state.showDead = !state.showDead;
    else if (which === 'brand') state.showBrand = !state.showBrand;
    renderBody();
  }
  function sectionHead(which, title, on, sub) {
    return '<button type="button" onclick="ErpDashTab.toggleSection(\'' + which + '\')" style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:.5rem;margin-top:.8rem;padding:.5rem .6rem;border:1px solid #e5e7eb;border-radius:var(--r-sm);background:' + (on ? '#eef2ff' : '#fff') + ';cursor:pointer;text-align:left">' +
      '<span style="font-size:.82rem;font-weight:700;color:#374151">' + title + '</span><span style="font-size:.74rem;color:var(--text-secondary)">' + sub + ' ' + (on ? '▲' : '▼') + '</span></button>';
  }
  function deadSectionHtml() {
    var lib = R(), L = state.product.loss;
    var head = sectionHead('dead', '💤 데드스톡 (' + (state.product.result.deadstockDays || 90) + '일 미소비)', state.showDead, L.deadstockCount + '품목 · 잠긴 자본 ' + esc(lib.fmtWon(L.lockedCapitalWon)));
    if (!state.showDead) return head;
    var warn = state.deadTxFailed ? '<div style="font-size:.72rem;color:#b45309;margin:.3rem 0">⚠ 최근 90일 원장을 읽지 못해 데드스톡 판정이 부정확할 수 있어요.</div>' : '';
    if (!L.deadstock.length) return head + warn + '<div class="empty" style="padding:.8rem .5rem">90일 동안 소비가 없는 재고 품목이 없습니다.</div>';
    return head + warn + '<div id="erpDashDeadList" style="overflow:auto;max-height:45vh;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 var(--r-sm) var(--r-sm)">' +
      '<table style="width:100%;border-collapse:collapse"><thead><tr>' +
      ['품목', '현재고', '단가', '잠긴 자본', '마지막 사용'].map(function (h, i) { return '<th style="' + TH + ';text-align:' + (i ? 'right' : 'left') + '">' + h + '</th>'; }).join('') + '</tr></thead><tbody>' +
      L.deadstock.map(function (d) {
        return '<tr data-item="' + esc(d.itemId) + '" onclick="ErpDashTab.openProductDetail(this.getAttribute(\'data-item\'))" style="cursor:pointer"><td style="' + TD + ';text-align:left;white-space:normal">' + esc(d.name) + '</td>' +
          '<td style="' + TD + '">' + esc(String(d.stockNowBase)) + ' ' + esc(d.unit || '') + '</td><td style="' + TD + '">' + esc(lib.fmtUnitPrice(d.unitCost)) + '</td>' +
          '<td style="' + TD + ';font-weight:700">' + esc(lib.fmtWon(d.lockedCapitalWon)) + '</td><td style="' + TD + '">' + esc(d.lastUseAt ? d.lastUseAt.slice(0, 10) : '기록 없음') + '</td></tr>';
      }).join('') +
      '<tr style="background:#f9fafb;font-weight:700"><td style="' + TD + ';text-align:left" colspan="3">합계 ' + L.deadstockCount + '품목</td><td style="' + TD + '">' + esc(lib.fmtWon(L.lockedCapitalWon)) + '</td><td style="' + TD + '"></td></tr>' +
      '</tbody></table></div>';
  }
  function brandTableHtml(groups, opts) {
    var lib = R();
    opts = opts || {};
    if (!groups.length) return '<div class="empty" style="padding:.8rem .5rem">비교할 제품 단가가 없습니다.</div>';
    return groups.map(function (g) {
      var unitLabel = g.usageUnit ? '원/' + g.usageUnit : '원/사용단위';
      var rows = g.rows.map(function (r) {
        var best = g.usageUnit && r.pricePerUsage != null && r.pricePerUsage === g.minPerUsage && g.rows.length > 1;
        return '<tr' + (best ? ' style="background:#ecfdf5"' : '') + '>' +
          '<td style="' + TD + ';text-align:left;white-space:normal">' + esc(r.brand) + (r.isDefault && !r.fromItem ? ' <span style="color:#4f46e5;font-size:.66rem">기본</span>' : '') + '</td>' +
          (opts.hideItem ? '' : '<td style="' + TD + ';text-align:left;white-space:normal">' + esc(r.itemName) + '</td>') +
          '<td style="' + TD + ';text-align:left;white-space:normal">' + esc(r.productName) + (r.spec ? '<div style="font-size:.66rem;color:var(--text-muted)">' + esc(r.spec) + '</div>' : '') + '</td>' +
          '<td style="' + TD + '">' + esc(lib.fmtUnitPrice(r.pricePerBase)) + '<span style="color:var(--text-muted)">/' + esc(r.baseUnit) + '</span></td>' +
          '<td style="' + TD + ';font-weight:600">' + (r.pricePerUsage == null ? '—' : esc(lib.fmtUnitPrice(r.pricePerUsage)) + '<span style="color:var(--text-muted)">/' + esc(r.usageUnit) + '</span>') + '</td></tr>';
      }).join('');
      var heads = ['브랜드', opts.hideItem ? null : '품목', '제품·규격', '원/기본단위', unitLabel].filter(function (x) { return x != null; });
      return '<div style="margin-top:.45rem"><div style="font-size:.74rem;font-weight:700;color:#4b5563;margin-bottom:.2rem">' + esc(g.label) +
        (g.spreadPct != null && g.rows.length > 1 ? ' <span style="font-weight:500;color:var(--text-muted)">· 최저↔최고 ' + esc(lib.fmtPct(g.spreadPct)) + ' 차이</span>' : '') + '</div>' +
        '<div style="overflow:auto;border:1px solid #e5e7eb;border-radius:var(--r-sm)"><table style="width:100%;border-collapse:collapse"><thead><tr>' +
        heads.map(function (h, i) { return '<th style="' + TH + ';text-align:' + (i >= heads.length - 2 ? 'right' : 'left') + '">' + esc(h) + '</th>'; }).join('') +
        '</tr></thead><tbody>' + rows + '</tbody></table></div></div>';
    }).join('');
  }
  function brandSectionHtml() {
    var b = state.product.brand;
    var withUnit = b.groups.filter(function (g) { return g.usageUnit; });
    var head = sectionHead('brand', '🏷️ 브랜드·제품 단가 비교', state.showBrand, withUnit.length + '개 사용단위 · ' + b.rows.length + '제품');
    if (!state.showBrand) return head;
    return head + '<div id="erpDashBrandList" style="padding:.2rem 0">' + brandTableHtml(withUnit.length ? withUnit : b.groups) +
      '<div style="font-size:.7rem;color:var(--text-muted);margin-top:.35rem">원/기본단위 = 구매제품 낱개 단가(포장단가 ÷ 포장수량). 원/사용단위 = 그 단가 ÷ 함량(contentQty). 같은 사용단위끼리 싼 순, 초록 = 최저가.' +
      (withUnit.length && withUnit.length < b.groups.length ? ' 함량이 없는 품목은 품목 상세에서 볼 수 있어요.' : '') + '</div></div>';
  }

  // ── 품목 상세 모달 ──
  function closeProductDetail() { var m = $('erpDashProductModal'); if (m) m.remove(); }
  function openProductDetail(itemId) {
    var lib = R(), pr = state.product;
    if (!pr || pr.error) return;
    var row = null;
    pr.result.rows.forEach(function (r) { if (r.itemId === itemId) row = r; });
    if (!row) return;
    closeProductDetail();
    var ov = document.createElement('div');
    ov.id = 'erpDashProductModal';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99000;display:flex;align-items:flex-end;justify-content:center';
    ov.onclick = function (e) { if (e.target === ov) closeProductDetail(); };
    var sec = function (t, inner) { return '<div style="margin-top:.75rem"><div style="font-size:.8rem;font-weight:700;color:#374151;margin-bottom:.3rem">' + t + '</div>' + inner + '</div>'; };
    var kv = function (k, v, strong) { return '<div style="display:flex;justify-content:space-between;gap:.5rem;font-size:.78rem;padding:.2rem 0;border-bottom:1px dashed #f3f4f6"><span style="color:var(--text-secondary)">' + k + '</span><span style="' + (strong ? 'font-weight:700' : '') + '">' + v + '</span></div>'; };
    var html = '<div style="background:#fff;border-radius:14px 14px 0 0;max-width:640px;width:100%;max-height:88vh;overflow:auto;padding:1rem 1rem 1.4rem;box-shadow:0 -8px 30px rgba(0,0,0,.2)">' +
      '<div style="display:flex;align-items:flex-start;gap:.5rem"><div style="flex:1;min-width:0"><div style="font-size:1rem;font-weight:700">' + esc(row.name) + ' ' + (STATUS_BADGE[row.status] || '') + '</div>' +
      '<div style="font-size:.74rem;color:var(--text-secondary)">' + esc(row.category || '') + ' · ' + esc(state.period.from) + ' ~ ' + esc(state.period.to) +
      (row.statusReasons && row.statusReasons.length && row.status !== 'normal' ? ' · ' + esc(row.statusReasons.join(', ')) : '') + '</div></div>' +
      '<button type="button" class="view-btn" onclick="ErpDashTab.closeProductDetail()">닫기</button></div>';
    var openLbl = { stock_count: '실사 기준', ledger: '원장 재구성', current: '현재고 근사' }[row.openingSource] || row.openingSource;
    html += sec('요약', kv('기간 매입액', esc(lib.fmtWon(row.purchaseWon)) + (row.purchaseSource === 'receive_history' ? ' <span style="color:var(--text-muted)">(입고 이력)</span>' : '')) +
      kv('소비 원가', esc(lib.fmtWon(row.consumeCostWon)) + ' <span style="color:var(--text-muted)">(사용 ' + esc(String(row.useBase)) + ' ' + esc(row.unit) + ')</span>') +
      kv('귀속 매출', esc(lib.fmtWon(row.attributedRevenueWon)), true) +
      kv('제품 ROI / 매입 대비 창출', esc(lib.fmtMult(row.productRoi)) + ' / ' + esc(lib.fmtMult(row.revenueOverPurchase))) +
      kv('회전율 (연환산)', esc(lib.fmtTurnover(row.turnover)) + ' (' + esc(lib.fmtTurnover(row.turnoverAnnual)) + ')') +
      kv('DOH', esc(lib.fmtDays(row.doh))) +
      kv('재고 기초 → 기말 (현재)', esc(String(row.openingBase)) + ' → ' + esc(String(row.closingBase)) + ' (' + esc(String(row.stockNowBase)) + ') ' + esc(row.unit) + ' <span style="color:var(--text-muted)">· 기초 ' + esc(openLbl) + '</span>') +
      (row.deadstock ? kv('잠긴 자본', esc(lib.fmtWon(row.lockedCapitalWon)), true) : ''));
    html += sec('🩺 사용처 시술 Top 3', row.topUses.length ? '<table style="width:100%;border-collapse:collapse"><thead><tr>' +
      ['시술', '건수', '기여 매출', '원가'].map(function (h, i) { return '<th style="font-size:.7rem;color:#6b7280;text-align:' + (i ? 'right' : 'left') + ';padding:.2rem .25rem;border-bottom:1px solid #e5e7eb">' + h + '</th>'; }).join('') +
      '</tr></thead><tbody>' + row.topUses.map(function (u) {
        return '<tr><td style="font-size:.74rem;padding:.2rem .25rem">' + esc(u.procName) + '</td><td style="font-size:.74rem;text-align:right;padding:.2rem .25rem">' + u.count + '건</td>' +
          '<td style="font-size:.74rem;text-align:right;padding:.2rem .25rem">' + esc(lib.fmtWon(u.revenueWon)) + '</td><td style="font-size:.74rem;text-align:right;padding:.2rem .25rem">' + esc(lib.fmtWon(u.costWon)) + '</td></tr>';
      }).join('') + '</tbody></table>' : '<div style="font-size:.74rem;color:var(--text-muted)">기간에 시술 사용 기록이 없습니다.</div>');
    html += sec('🗑 폐기 사유별', row.disposeByReason.length ? row.disposeByReason.map(function (g) {
      return kv(esc(g.label) + ' <span style="color:var(--text-muted)">' + g.count + '건 · ' + esc(String(g.qtyBase)) + ' ' + esc(row.unit) + '</span>', esc(lib.fmtWon(g.costWon)));
    }).join('') + kv('합계', esc(lib.fmtWon(row.disposeLossWon)), true) : '<div style="font-size:.74rem;color:var(--text-muted)">기간에 폐기 기록이 없습니다.</div>');
    var b = lib.buildBrandComparison(state.data && state.data.opts ? state.data.opts.inventory : [], { itemId: itemId });
    html += sec('🏷️ 제품·브랜드 단가', brandTableHtml(b.groups, { hideItem: true }));
    html += '</div>';
    ov.innerHTML = html;
    document.body.appendChild(ov);
  }

  // ═════════════ ERP 4-3 🚨 로스·누출 ═════════════
  function lossBodyHtml() {
    var lib = R();
    var link = '<div style="text-align:center;margin-top:.9rem"><button type="button" class="view-btn" onclick="showTop(\'stockAlerts\')">🚨 비정상 재고 알림 열기</button>' +
      '<div style="font-size:.7rem;color:var(--text-muted);margin-top:.3rem">실사 오차 추세·기록 없는 출고·패턴 알림은 알림 탭에서 확인·처리합니다.</div></div>';
    var nr = productNotReady(); if (nr) return nr + link;
    var L = state.product.loss;
    var p = state.period || {};
    var head = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:.4rem;margin-bottom:.6rem">' +
      tile('로스율', lib.fmtPct(L.lossRatePct), '(폐기 + 실사 부족) ÷ 재료원가', L.lossRatePct >= 5 ? '#b91c1c' : '') +
      tile('폐기 손실', lib.fmtWon(L.disposeLossWon), L.disposeCount + '건', L.disposeLossWon > 0 ? '#b91c1c' : '') +
      tile('실사 부족 손실', lib.fmtWon(L.auditLossWon), L.auditLossCount + '건' + (L.auditGainCount ? ' · 과잉 ' + lib.fmtWon(L.auditGainWon) + '(상계 안 함)' : '')) +
      tile('총 재료 원가', lib.fmtWon(L.totalMaterialCostWon), '사용 + 실사용 차액 + 폐기') + '</div>' +
      '<div style="font-size:.72rem;color:var(--text-secondary);margin-bottom:.4rem">' + esc(p.from || '') + ' ~ ' + esc(p.to || '') + ' 기준 · 되돌리기·방문 삭제로 환원된 원장은 제외</div>';
    var reasons = L.disposeByReason.length ? '<table id="erpDashLossReasons" style="width:100%;border-collapse:collapse"><thead><tr>' +
      ['사유', '건수', '수량(base)', '금액'].map(function (h, i) { return '<th style="' + TH + ';text-align:' + (i ? 'right' : 'left') + '">' + h + '</th>'; }).join('') + '</tr></thead><tbody>' +
      L.disposeByReason.map(function (g) {
        var sub = g.reasons.length > 1 ? '<div style="font-size:.66rem;color:var(--text-muted)">' + g.reasons.map(function (x) { return esc(x.label) + ' ' + x.count + '건'; }).join(' · ') + '</div>' : '';
        return '<tr><td style="' + TD + ';text-align:left;white-space:normal">' + esc(g.label) + sub + '</td><td style="' + TD + '">' + g.count + '</td><td style="' + TD + '">' + esc(String(g.qtyBase)) + '</td><td style="' + TD + ';font-weight:600">' + esc(lib.fmtWon(g.costWon)) + '</td></tr>';
      }).join('') + '<tr style="background:#f9fafb;font-weight:700"><td style="' + TD + ';text-align:left">합계</td><td style="' + TD + '">' + L.disposeCount + '</td><td style="' + TD + '"></td><td style="' + TD + '">' + esc(lib.fmtWon(L.disposeLossWon)) + '</td></tr></tbody></table>'
      : '<div class="empty" style="padding:.8rem .5rem">선택한 기간에 폐기 기록이 없습니다.</div>';
    return head + '<div style="font-size:.8rem;font-weight:700;color:#374151;margin:.4rem 0 .3rem">🗑 폐기 사유별 손실</div>' + reasons +
      '<div style="font-size:.8rem;font-weight:700;color:#374151;margin:.8rem 0 .3rem">📏 실사 부족 손실</div>' +
      '<div style="font-size:.78rem">기간 내 실사 부족(audit_loss) ' + L.auditLossCount + '건 · 합계 <b>' + esc(lib.fmtWon(L.auditLossWon)) + '</b></div>' + link;
  }

  window.ErpDashTab = {
    init: init, reload: reload, applyHomeUi: applyHomeUi,
    setPeriod: setPeriod, onCustomDate: onCustomDate, setSub: setSub,
    toggleChip: toggleChip, sortBy: sortBy, toggleGroup: toggleGroup,
    openDetail: openDetail, closeDetail: closeDetail,
    productSortBy: productSortBy, toggleSection: toggleSection,
    openProductDetail: openProductDetail, closeProductDetail: closeProductDetail,
    _state: state
  };
})();
