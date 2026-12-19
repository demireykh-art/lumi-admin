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
    seq: 0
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

    var got = await Promise.all([vByDate, vByVisitDate, txs, procDocs, equip, ptimes, settings, inv, fee]);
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
      opts: { inventory: got[7], vouchers: vouchers, procedureTimes: got[5], settings: got[6] || {} }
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
    } catch (e) {
      if (my !== state.seq) return;
      console.warn('[경영 대시보드] 계산 실패:', e);
      state.data = null;
      state.result = { rows: [], categories: [], summary: {}, warnings: [] };
      state.failed.push({ label: '계산 오류: ' + ((e && e.message) || e), denied: false });
    } finally {
      if (my === state.seq) state.loading = false;
    }
    renderAll();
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
      tile('표본', '시술 ' + s.procedureCount + '종 / ' + s.caseCount + '건', s.lowSampleCount ? '표본 부족 ' + s.lowSampleCount + '종' : '');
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
    if (state.sub === 'brand') { el.innerHTML = '<div class="empty" style="padding:1.5rem .5rem">🧴 제품·브랜드 ROI — 준비 중 (ERP 4-3에서 구현)</div>'; return; }
    if (state.sub === 'order') { el.innerHTML = '<div class="empty" style="padding:1.5rem .5rem">📦 발주 최적화 — 준비 중</div>'; return; }
    if (state.sub === 'loss') {
      el.innerHTML = '<div style="padding:1rem .25rem;text-align:center;font-size:.85rem;color:var(--text-secondary)">' +
        '<div>로스·누출 분석은 준비 중입니다. 지금은 실사 오차·기록 없는 출고 알림을 아래에서 볼 수 있어요.</div>' +
        '<button type="button" class="view-btn" style="margin-top:.6rem" onclick="showTop(\'stockAlerts\')">🚨 비정상 재고 알림 열기</button></div>';
      return;
    }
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

  window.ErpDashTab = {
    init: init, reload: reload, applyHomeUi: applyHomeUi,
    setPeriod: setPeriod, onCustomDate: onCustomDate, setSub: setSub,
    toggleChip: toggleChip, sortBy: sortBy, toggleGroup: toggleGroup,
    openDetail: openDetail, closeDetail: closeDetail,
    _state: state
  };
})();
