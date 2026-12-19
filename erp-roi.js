/* ===========================================================
   erp-roi.js — ERP 4-1 시술별 매출·원가 귀속 및 ROI 순수 계산 엔진 (화면 없음)
   · ERP 4-3: 제품·브랜드 ROI(computeProductRoi)·브랜드 단가 비교(buildBrandComparison)·로스/데드스톡 요약(summarizeLossAndDeadstock) 덧붙임
   -----------------------------------------------------------
   · 2026-12-20 ERP Phase 4-1. 화면(📊 경영 대시보드·시술 ROI 표)은 4-2 에서 붙인다.
   · 통합앱은 window.ErpRoi 로, Node 테스트는 require 로 쓴다.
     의존: erp-core.js(ErpCore — toBase·invUnitCost·normalizeErpSettings),
           equipment.js(ErpEquipment — calcShotCost·tipCost). 브라우저에서는 두 스크립트를 먼저 읽는다.
   · 모든 함수는 순수 함수 — 입력 배열·객체를 바꾸지 않는다.

   입력 데이터(실제 스키마)
   · visits[]: { id, date|visitDate, location?, consultSection:{ confirmedOrders:[order] }, confirmedOrders?(하위 호환),
                 staffSection:{ prepCards:[{ cardId, orderId, procId, status, preparedAt, deductionTxIds, deductionSkipped }] } }
     order: { orderId, procId, procName, orderType('single'|'sessions'|'amount'|'sv'), price|priceWon,
              voucherConsumed, voucherRef, voucherAmountUsed }
   · txs[] (inventoryTransactions): procedure_use / adjust / dispose(reason 'residual_single_use') / refund(refundedFrom)
     — itemId, qty(base 부호), unitCost, costWon, cardId, visitId, procId
   · procedures: 맵 {procId: doc} 또는 배열(procId|id). doc = procedures 문서 + 수가표 파생 필드 합본
     { name, category, price, recipe[{itemId, qty, unit, baseQty}], minutes, procMin, doctorInvolved,
       equipmentUsage?[{eqId, shots, uses}], equipCostPerUse?, doctorMin? }   ← ? 는 4-1 이 정의한 선택 입력(4-4 에서 채움)
   · erpEquipment: 맵 {eqId: doc} 또는 배열 — { shotCost, shotCostManual, purchasePrice, maintenance, totalShots, tip{itemId, usesPerUnit} }
   · opts.inventory: 맵/배열 — 재고 품목(unitPrice·purchasePrice·purchaseQty·baseUnit·contentQty·contentUnit…)
   · opts.vouchers: 맵/배열 — vouchers 문서 { type('sessions'|'amount'|'sv'), price, totalSessions, totalAmount }
   · opts.procedureTimes: procedureTimes/main 문서 { visits:[{ orders:[{ values:{ orderName, procMin, anesMin, price } }] }] }
   =========================================================== */
(function (root, factory) {
  'use strict';
  var core = null, equip = null;
  if (typeof module === 'object' && module.exports && typeof require === 'function') {
    core = require('./erp-core.js');
    equip = require('./equipment.js');
  } else if (root) {
    core = root.ErpCore || null;
    equip = root.ErpEquipment || null;
  }
  var api = factory(core, equip);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ErpRoi = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function (CoreArg, EquipArg) {
  'use strict';

  var MIN_SAMPLE = 3;          // 표본 부족 기준(nᵥ < 3) · 실측 시간 대체 기준(표본 ≥ 3)
  var KST_OFFSET_MS = 9 * 3600 * 1000;

  function core() {
    var c = CoreArg || (typeof globalThis !== 'undefined' && globalThis.ErpCore) || null;
    if (!c) throw new Error('ErpRoi: erp-core.js(ErpCore) 가 먼저 로드되어야 합니다');
    return c;
  }
  function equipLib() {
    return EquipArg || (typeof globalThis !== 'undefined' && globalThis.ErpEquipment) || null;
  }

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function r2(n) { return Math.round((n + (n >= 0 ? Number.EPSILON : -Number.EPSILON)) * 100) / 100; }
  function r4(n) { var v = Math.round((n + (n >= 0 ? Number.EPSILON : -Number.EPSILON)) * 1e4) / 1e4; return v === 0 ? 0 : v; }
  function won(n) { var v = Math.round(num(n)); return v === 0 ? 0 : v; }
  function has(o, k) { return o != null && Object.prototype.hasOwnProperty.call(o, k); }

  // 맵 또는 배열(id 필드) → 맵. 입력은 건드리지 않는다.
  function toMap(src, idFields) {
    var out = {};
    if (!src) return out;
    if (Array.isArray(src)) {
      src.forEach(function (x) {
        if (!x) return;
        for (var i = 0; i < idFields.length; i++) {
          var k = x[idFields[i]];
          if (k != null && k !== '') { out[String(k)] = x; return; }
        }
      });
      return out;
    }
    if (typeof src === 'object') {
      for (var k in src) if (has(src, k) && src[k]) out[k] = src[k];
    }
    return out;
  }

  // staff.html _ptNorm 과 같은 오더명 정규화
  function normName(s) { return String(s == null ? '' : s).trim().toLowerCase().replace(/[·\s]+/g, ''); }

  // 날짜 → KST YYYY-MM-DD ('YYYY-MM-DD' 문자열은 그대로)
  function toMs(v) {
    if (v == null || v === '') return NaN;
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'number') return v;
    if (typeof v.toDate === 'function') return v.toDate().getTime();
    if (typeof v === 'object' && v.seconds != null) return Number(v.seconds) * 1000;
    return new Date(v).getTime();
  }
  function ymdOf(v) {
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return v.trim();
    var t = toMs(v);
    if (!isFinite(t)) return '';
    return new Date(t + KST_OFFSET_MS).toISOString().slice(0, 10);
  }
  function normPeriod(period) {
    period = period || {};
    return { from: ymdOf(period.from) || '', to: ymdOf(period.to) || '' };
  }
  function inPeriod(ymd, p) {
    if (!p.from && !p.to) return true;
    if (!ymd) return false;
    if (p.from && ymd < p.from) return false;
    if (p.to && ymd > p.to) return false;
    return true;
  }

  // ---------- 공통 조회 ----------
  function ordersOf(visit) {
    visit = visit || {};
    var cs = visit.consultSection;
    var list = (cs && Array.isArray(cs.confirmedOrders)) ? cs.confirmedOrders
      : (Array.isArray(visit.confirmedOrders) ? visit.confirmedOrders : []);
    return list;
  }
  function prepCardsOf(visit) {
    var s = visit && visit.staffSection;
    return (s && Array.isArray(s.prepCards)) ? s.prepCards : [];
  }
  function cardForOrder(visit, order) {
    if (!order || !order.orderId) return null;
    var cards = prepCardsOf(visit);
    for (var i = 0; i < cards.length; i++) if (cards[i] && cards[i].orderId === order.orderId) return cards[i];
    return null;
  }
  // 기간 기준 날짜: visit.visitDate → visit.date → card.preparedAt
  function visitYmd(visit, card) {
    visit = visit || {};
    return ymdOf(visit.visitDate) || ymdOf(visit.date) || ymdOf(card && card.preparedAt) || '';
  }

  function normalizeProcedures(procedures) { return toMap(procedures, ['procId', 'id']); }
  function findProcedure(procMap, order, nameIndex) {
    if (order && order.procId && procMap[order.procId]) return { procId: String(order.procId), proc: procMap[order.procId] };
    var n = normName(order && order.procName);
    if (n && nameIndex && nameIndex[n]) return nameIndex[n];
    return { procId: order && order.procId ? String(order.procId) : '', proc: null };
  }
  function buildNameIndex(procMap) {
    var idx = {};
    for (var id in procMap) {
      if (!has(procMap, id)) continue;
      var n = normName(procMap[id] && procMap[id].name);
      if (n && !idx[n]) idx[n] = { procId: id, proc: procMap[id] };
    }
    return idx;
  }

  function isDoctorInvolved(proc, opts) {
    if (proc && proc.doctorInvolved === false) return false;
    if (proc && proc.doctorInvolved === true) return true;
    return !(opts && opts.doctorInvolved === false); // 기본 true
  }

  function variantKeyOf(procId, order, doctorInvolved) {
    var base = procId ? procId : ('name:' + normName(order && order.procName));
    return base + '|' + (doctorInvolved ? 'doc' : 'nodoc');
  }

  // ---------- 1) 매출 귀속 ----------
  // 오더 1건의 귀속 매출. 반환 { revenue, source, voucherRef?, warning? }
  //  · single(무료·증정 0원 포함): price ?? priceWon
  //  · 바우처 사용(voucherConsumed + voucherRef):
  //      금액권(voucher.type 'amount' 또는 orderType 'amount') → voucherAmountUsed
  //      회차권·S/V(그 외) → voucher.price / voucher.totalSessions (1회분, staff.html _voucherRemaining 의 sessions·sv 분기와 같음)
  //      totalSessions <= 0·비숫자·바우처 문서 없음 → 0 (오더는 건수에 그대로 포함)
  function orderRevenue(order, voucherMap) {
    order = order || {};
    voucherMap = voucherMap || {};
    if (order.voucherConsumed && order.voucherRef) {
      var ref = String(order.voucherRef);
      var v = voucherMap[ref] || null;
      var isAmount = (v && v.type === 'amount') || (!v && order.orderType === 'amount');
      if (isAmount) {
        var used = Number(order.voucherAmountUsed);
        if (!(used > 0) || !isFinite(used)) return { revenue: 0, source: 'voucher_amount', voucherRef: ref, warning: 'NO_AMOUNT_USED' };
        return { revenue: r4(used), source: 'voucher_amount', voucherRef: ref };
      }
      var kind = v && v.type === 'sv' ? 'voucher_sv' : 'voucher_session';
      if (!v) return { revenue: 0, source: kind, voucherRef: ref, warning: 'VOUCHER_NOT_FOUND' };
      var total = Number(v.totalSessions), price = Number(v.price);
      if (!isFinite(total) || total <= 0) return { revenue: 0, source: kind, voucherRef: ref, warning: 'BAD_TOTAL_SESSIONS' };
      if (!isFinite(price) || price < 0) return { revenue: 0, source: kind, voucherRef: ref, warning: 'BAD_VOUCHER_PRICE' };
      return { revenue: r4(price / total), source: kind, voucherRef: ref };
    }
    var p = order.price != null && order.price !== '' ? Number(order.price) : Number(order.priceWon);
    return { revenue: isFinite(p) && p > 0 ? r4(p) : 0, source: 'single' };
  }

  // 기간 안 오더를 시술 variant 단위로 묶는다.
  // opts: { vouchers, doctorInvolved(기본 true), categories[], locations[], filter(fn(order, visit, proc)) }
  // 반환 { period, orders[], byVariant{key:{key, procId, procName, category, doctorInvolved, count, revenue, orders[]}}, totalRevenue, totalCount, warnings[] }
  function attributeOrderRevenue(visits, procedures, period, opts) {
    opts = opts || {};
    var p = normPeriod(period);
    var procMap = normalizeProcedures(procedures);
    var nameIndex = buildNameIndex(procMap);
    var voucherMap = toMap(opts.vouchers, ['id', 'voucherRef']);
    var cats = Array.isArray(opts.categories) && opts.categories.length ? opts.categories.map(String) : null;
    var locs = Array.isArray(opts.locations) && opts.locations.length ? opts.locations.map(String) : null;
    var rows = [], byVariant = {}, warnings = [], totalRevenue = 0;

    (Array.isArray(visits) ? visits : []).forEach(function (visit) {
      if (!visit) return;
      if (locs) {
        var loc = visit.location != null ? visit.location : visit.branch;
        if (locs.indexOf(String(loc)) < 0) return;
      }
      ordersOf(visit).forEach(function (order, idx) {
        if (!order || !(order.procId || String(order.procName || '').trim())) return; // 빈 줄
        var card = cardForOrder(visit, order);
        var ymd = visitYmd(visit, card);
        if (!inPeriod(ymd, p)) return;
        var found = findProcedure(procMap, order, nameIndex);
        var proc = found.proc;
        var category = (proc && proc.category) || order.category || '기타';
        if (cats && cats.indexOf(String(category)) < 0) return;
        if (typeof opts.filter === 'function' && !opts.filter(order, visit, proc)) return;
        var docInv = isDoctorInvolved(proc, opts);
        var rev = orderRevenue(order, voucherMap);
        var key = variantKeyOf(found.procId, order, docInv);
        var row = {
          key: key, visitId: visit.id || '', orderId: order.orderId || '', orderIndex: idx,
          procId: found.procId, procName: (proc && proc.name) || order.procName || '',
          category: category, doctorInvolved: docInv, date: ymd,
          cardId: card && card.cardId ? card.cardId : '', revenue: rev.revenue, revenueSource: rev.source
        };
        if (rev.voucherRef) row.voucherRef = rev.voucherRef;
        if (rev.warning) { row.warning = rev.warning; warnings.push({ visitId: row.visitId, orderId: row.orderId, code: rev.warning }); }
        rows.push(row);
        totalRevenue += rev.revenue;
        var g = byVariant[key];
        if (!g) {
          g = byVariant[key] = { key: key, procId: found.procId, procName: row.procName, category: category,
            doctorInvolved: docInv, count: 0, revenue: 0, orders: [] };
        }
        g.count += 1;
        g.revenue = r4(g.revenue + rev.revenue);
        g.orders.push(row);
      });
    });
    return { period: p, orders: rows, byVariant: byVariant, totalRevenue: won(totalRevenue), totalCount: rows.length, warnings: warnings };
  }

  // ---------- 2) 원가 귀속 ----------
  // 원장 tx 1건의 재료 원가(원). 포함 대상이 아니면 null.
  //  · procedure_use: |qty| × unitCost
  //  · dispose(reason 'residual_single_use'만): |qty| × unitCost — 2-3(usageQty +)·2-4(usageQty −) 부호 차이와 무관
  //  · adjust: 부호 유지 (−qty) × unitCost — 추가 사용(qty −)은 +, 환원(qty +)은 −  ⚠ 절댓값이면 덜 쓴 기록이 원가를 늘린다
  //  qty 가 없으면 |costWon| (adjust 는 costWon 부호 그대로). unitCost 없으면 품목 현재 invUnitCost.
  function txMaterialCost(tx, invMap) {
    if (!tx) return null;
    var type = tx.type;
    if (type === 'dispose' && tx.reason !== 'residual_single_use') return null;
    if (type !== 'procedure_use' && type !== 'adjust' && type !== 'dispose') return null;
    var qty = tx.qty != null && tx.qty !== '' ? Number(tx.qty) : (tx.baseQty != null ? Number(tx.baseQty) : (tx.qtyBase != null ? -Math.abs(Number(tx.qtyBase)) : NaN));
    var unitCost = Number(tx.unitCost);
    if (!(unitCost > 0)) unitCost = core().invUnitCost(invMap && invMap[tx.itemId]);
    if (isFinite(qty) && (qty !== 0 || !(Number(tx.costWon)))) {
      if (type === 'adjust') return r4(-qty * unitCost);
      return r4(Math.abs(qty) * unitCost);
    }
    var cw = Number(tx.costWon);
    if (!isFinite(cw)) return 0;
    return type === 'adjust' ? r4(cw) : r4(Math.abs(cw));
  }

  // 카드(또는 visitId+procId) 단위 실제 재료 원가.
  // 반환 { byCard{cardId:{cost, txCount, txIds[]}}, byVisitProc{'visitId|procId':…} }
  function attributeCardMaterialCost(txs, opts) {
    opts = opts || {};
    var invMap = toMap(opts.inventory, ['id', 'itemId']);
    var list = Array.isArray(txs) ? txs : [];
    var refunded = {};
    list.forEach(function (tx) { if (tx && tx.type === 'refund' && tx.refundedFrom) refunded[tx.refundedFrom] = true; });
    var byCard = {}, byVisitProc = {};
    function add(map, key, tx, cost) {
      var g = map[key] || (map[key] = { cost: 0, txCount: 0, txIds: [] });
      g.cost = r4(g.cost + cost);
      g.txCount += 1;
      if (tx.id) g.txIds.push(tx.id);
    }
    list.forEach(function (tx) {
      if (!tx || (tx.id && refunded[tx.id])) return; // 되돌리기·방문 삭제로 환원된 원본은 제외
      var cost = txMaterialCost(tx, invMap);
      if (cost == null) return;
      if (tx.cardId) add(byCard, String(tx.cardId), tx, cost);
      else if (tx.visitId && tx.procId) add(byVisitProc, tx.visitId + '|' + tx.procId, tx, cost);
    });
    return { byCard: byCard, byVisitProc: byVisitProc };
  }

  // 표준 원가: recipe[] × invUnitCost × toBase. 환산 불가 행은 빼고 unitErrors 에 남긴다.
  function standardMaterialCost(proc, opts) {
    opts = opts || {};
    var invMap = toMap(opts.inventory, ['id', 'itemId']);
    var recipe = proc && Array.isArray(proc.recipe) ? proc.recipe : [];
    var C = core(), total = 0, errors = [];
    recipe.forEach(function (r, i) {
      if (!r || !r.itemId) return;
      var item = invMap[r.itemId];
      if (!item) { errors.push({ idx: i, itemId: r.itemId, code: 'NOITEM' }); return; }
      var base = (r.baseQty != null && r.baseQty !== '' && isFinite(Number(r.baseQty))) ? Number(r.baseQty) : C.toBase(item, r.qty, r.unit);
      if (base == null) { errors.push({ idx: i, itemId: r.itemId, code: 'UNIT' }); return; }
      total += Math.abs(base) * C.invUnitCost(item);
    });
    return { cost: r4(total), unitErrors: errors };
  }

  // 시술 1건당 장비 원가.
  //  equipmentUsage[{eqId, shots, uses}] 있으면 Σ shots × 샷당원가 + Σ (uses/usesPerUnit) × 팁 단가
  //  → 없으면 equipCostPerUse(건당 고정) → 둘 다 없으면 0.
  //  샷당 원가 = equipment.js calcShotCost(수동값 우선, 구입가+유지보수÷정격샷) → 계산 불가면 저장된 shotCost.
  function computeEquipCost(proc, erpEquipment, opts) {
    opts = opts || {};
    var eqMap = toMap(erpEquipment, ['id', 'eqId']);
    var invMap = toMap(opts.inventory, ['id', 'itemId']);
    var usage = proc && Array.isArray(proc.equipmentUsage) ? proc.equipmentUsage : [];
    var E = equipLib();
    if (usage.length) {
      var shotTotal = 0, tipTotal = 0, missing = [];
      usage.forEach(function (u) {
        if (!u) return;
        var eq = eqMap[u.eqId];
        if (!eq) { missing.push(u.eqId); return; }
        var sc = E ? E.calcShotCost(eq) : null;
        if (sc == null) sc = num(eq.shotCost);
        shotTotal += r2(num(u.shots) * sc);
        if (eq.tip && eq.tip.itemId && num(u.uses) > 0) {
          var item = invMap[eq.tip.itemId];
          tipTotal += E ? E.tipCost(eq.tip, item, u.uses)
            : (num(eq.tip.usesPerUnit) > 0 ? r2(num(u.uses) / num(eq.tip.usesPerUnit) * core().invUnitCost(item)) : 0);
        }
      });
      return { perCase: r2(shotTotal + tipTotal), shotCost: r2(shotTotal), tipCost: r2(tipTotal), source: 'equipment_usage', missingEq: missing };
    }
    var fixed = Number(proc && proc.equipCostPerUse);
    if (isFinite(fixed) && fixed > 0) return { perCase: r2(fixed), shotCost: 0, tipCost: 0, source: 'equip_cost_per_use', missingEq: [] };
    return { perCase: 0, shotCost: 0, tipCost: 0, source: 'none', missingEq: [] };
  }

  // ---------- 시간 ----------
  // procedureTimes/main 표에서 오더명별 실측 표본. 반환 {정규화명: {count, avgProcMin, avgAnesMin, samples}}
  function measuredTimesByName(procedureTimes) {
    var out = {};
    var visits = procedureTimes && Array.isArray(procedureTimes.visits) ? procedureTimes.visits : [];
    visits.forEach(function (v) {
      (v && Array.isArray(v.orders) ? v.orders : []).forEach(function (o) {
        var vals = (o && o.values) || {};
        var n = normName(vals.orderName);
        var pm = num(String(vals.procMin == null ? '' : vals.procMin).replace(/[,\s]/g, ''));
        if (!n || !(pm > 0)) return;
        var am = num(String(vals.anesMin == null ? '' : vals.anesMin).replace(/[,\s]/g, ''));
        var g = out[n] || (out[n] = { count: 0, sumProc: 0, sumAnes: 0 });
        g.count += 1; g.sumProc += pm; g.sumAnes += am > 0 ? am : 0;
      });
    });
    var res = {};
    for (var k in out) if (has(out, k)) {
      res[k] = { count: out[k].count, avgProcMin: r2(out[k].sumProc / out[k].count), avgAnesMin: r2(out[k].sumAnes / out[k].count) };
    }
    return res;
  }

  // 계획 시술시간: minutes → procMin
  function plannedMinOf(proc) {
    var m = num(proc && proc.minutes);
    if (m > 0) return m;
    var pm = num(proc && proc.procMin);
    return pm > 0 ? pm : 0;
  }
  // 원장 관여 시간: doctorMin → minutes → procMin
  function doctorMinOf(proc) {
    var d = num(proc && proc.doctorMin);
    return d > 0 ? d : plannedMinOf(proc);
  }

  // ---------- 3) 시술별 ROI ----------
  function div(a, b) { return b > 0 ? a / b : null; }

  function computeProcedureRoi(visits, txs, procedures, erpEquipment, period, opts) {
    opts = opts || {};
    var settings = core().normalizeErpSettings(opts.settings || {});
    var hygiene = num(settings.hygieneCostPerCase);
    var procMap = normalizeProcedures(procedures);
    var rev = attributeOrderRevenue(visits, procedures, period, opts);
    var mat = attributeCardMaterialCost(txs, opts);
    var measured = measuredTimesByName(opts.procedureTimes);
    var rows = [];

    Object.keys(rev.byVariant).forEach(function (key) {
      var g = rev.byVariant[key];
      var proc = g.procId ? procMap[g.procId] || null : null;
      var n = g.count;
      var M = 0, actualTxCount = 0, actualCards = 0, standardFallbackCount = 0, unitErrors = [];
      var std = null;
      g.orders.forEach(function (o) {
        var a = (o.cardId && mat.byCard[o.cardId]) || (o.visitId && o.procId && mat.byVisitProc[o.visitId + '|' + o.procId]) || null;
        if (a && a.txCount > 0) {
          M += a.cost; actualTxCount += a.txCount; actualCards += 1;
        } else {
          if (!std) std = standardMaterialCost(proc, opts);
          M += std.cost; standardFallbackCount += 1;
        }
      });
      if (std && std.unitErrors.length) unitErrors = std.unitErrors;
      var eqc = computeEquipCost(proc, erpEquipment, opts);
      var E = eqc.perCase * n;
      var H = hygiene * n;
      var R = won(g.revenue);
      M = won(M); E = won(E); H = won(H);
      var C = M + E + H;
      var margin = R - C;

      var planned = plannedMinOf(proc);
      var nm = normName((proc && proc.name) || g.procName);
      var ms = measured[nm] || null;
      var timeReplaced = !!(ms && ms.count >= MIN_SAMPLE);
      var avgMin = timeReplaced ? ms.avgProcMin : planned;
      var stayMin = timeReplaced ? r2(ms.avgProcMin + ms.avgAnesMin) : planned;
      var docMin = doctorMinOf(proc);

      var hours = n * avgMin / 60;
      var docHours = n * docMin / 60;
      var hourly = div(margin, hours);
      var docHourly = g.doctorInvolved !== false ? div(margin, docHours) : null;
      var perStayMin = div(margin, n * stayMin);

      var source = actualCards === 0 ? 'standard_fallback' : (standardFallbackCount === 0 ? 'actual_tx' : 'mixed');
      rows.push({
        key: key, procId: g.procId, procName: g.procName, category: g.category, doctorInvolved: g.doctorInvolved,
        count: n, revenue: R, materialCost: M, equipCost: E, hygieneCost: H, cost: C, margin: margin,
        revenuePerCase: n > 0 ? won(R / n) : 0,
        costPerCase: n > 0 ? won(C / n) : 0,
        marginPerCase: n > 0 ? won(margin / n) : 0,
        marginPct: R > 0 ? r2(margin / R * 100) : null,
        hourlyMargin: hourly == null ? null : won(hourly),
        doctorHourlyMargin: docHourly == null ? null : won(docHourly),
        marginPerStayMin: perStayMin == null ? null : won(perStayMin),
        roiMultiple: C > 0 ? r2(R / C) : null,
        lowSample: n < MIN_SAMPLE,
        avgMin: avgMin, plannedMin: planned, stayMin: stayMin, doctorMin: docMin,
        timeSource: timeReplaced ? 'measured' : 'planned', timeSampleCount: ms ? ms.count : 0, timeReplaced: timeReplaced,
        materialCostSource: source, actualTxCount: actualTxCount, actualCardCount: actualCards,
        standardFallbackCount: standardFallbackCount, unitErrors: unitErrors,
        equipSource: eqc.source, equipPerCase: eqc.perCase, missingEq: eqc.missingEq,
        revenueWarnings: g.orders.filter(function (o) { return o.warning; }).map(function (o) { return { orderId: o.orderId, code: o.warning }; })
      });
    });

    rows.sort(function (a, b) { return b.margin - a.margin || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); });

    var cats = {};
    rows.forEach(function (r) {
      var c = cats[r.category] || (cats[r.category] = { category: r.category, count: 0, revenue: 0, cost: 0, margin: 0, procedures: 0 });
      c.count += r.count; c.revenue += r.revenue; c.cost += r.cost; c.margin += r.margin; c.procedures += 1;
    });
    var categories = Object.keys(cats).map(function (k) {
      var c = cats[k];
      c.marginPct = c.revenue > 0 ? r2(c.margin / c.revenue * 100) : null;
      return c;
    }).sort(function (a, b) { return b.margin - a.margin; });

    var totRev = 0, totCost = 0, totCount = 0;
    rows.forEach(function (r) { totRev += r.revenue; totCost += r.cost; totCount += r.count; });
    var ranking = rows.filter(function (r) { return r.doctorHourlyMargin != null; })
      .sort(function (a, b) { return b.doctorHourlyMargin - a.doctorHourlyMargin; })
      .map(function (r, i) { return { rank: i + 1, key: r.key, procName: r.procName, doctorHourlyMargin: r.doctorHourlyMargin, lowSample: r.lowSample }; });

    return {
      period: rev.period,
      settings: { hygieneCostPerCase: hygiene },
      rows: rows,
      categories: categories,
      summary: {
        count: totCount, revenue: totRev, cost: totCost, margin: totRev - totCost,
        marginPct: totRev > 0 ? r2((totRev - totCost) / totRev * 100) : null,
        doctorRoiRanking: ranking
      },
      warnings: rev.warnings
    };
  }

  // =====================================================================
  //  ERP 4-2 📊 경영 대시보드 — 화면용 순수 헬퍼 (기존 계산 함수는 그대로 두고 덧붙임)
  //  기간 · 정렬 · Top 칩 · 카테고리 소계 · 요약 · 상세(매출 구성·원가·BOM) · 수가표 합본 · 권한
  // =====================================================================
  var DAY_MS = 86400000;
  var PERIOD_KINDS = ['this_month', 'last_month', 'last_30', 'last_90', 'custom'];
  var PERIOD_LABEL = { this_month: '이번 달', last_month: '지난 달', last_30: '최근 30일', last_90: '최근 90일', custom: '사용자 지정' };

  function kstYmd(ms) { return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10); }
  function isYmd(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var d = new Date(s + 'T00:00:00Z');
    return isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }
  function ymdAddDays(ymd, n) { return new Date(Date.parse(ymd + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10); }
  function lastDayOfMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); } // m: 1~12
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  // 기간 범위(KST, 양 끝 포함). kind: this_month(기본) | last_month | last_30 | last_90 | custom
  // custom: {from, to} 'YYYY-MM-DD'. 한쪽만 있으면 그 하루, 역전이면 맞바꾸고 swapped:true, 형식 오류면 이번 달 + error.
  // 반환 { kind, label, from, to, days, swapped?, error? }
  function dashboardPeriod(kind, now, custom) {
    var t = toMs(now == null ? Date.now() : now);
    if (!isFinite(t)) t = Date.now();
    var today = kstYmd(t);
    var y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
    if (PERIOD_KINDS.indexOf(kind) < 0) kind = 'this_month';
    var from, to, out = {};
    if (kind === 'this_month') { from = today.slice(0, 8) + '01'; to = today; }
    else if (kind === 'last_month') {
      var py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
      from = py + '-' + pad2(pm) + '-01'; to = py + '-' + pad2(pm) + '-' + pad2(lastDayOfMonth(py, pm));
    } else if (kind === 'last_30') { from = ymdAddDays(today, -29); to = today; }
    else if (kind === 'last_90') { from = ymdAddDays(today, -89); to = today; }
    else {
      custom = custom || {};
      var f = typeof custom.from === 'string' ? custom.from.trim() : '';
      var e = typeof custom.to === 'string' ? custom.to.trim() : '';
      var fOk = isYmd(f), eOk = isYmd(e);
      if ((f && !fOk) || (e && !eOk) || (!fOk && !eOk)) {
        var fb = dashboardPeriod('this_month', t);
        fb.error = 'INVALID_RANGE';
        fb.requestedKind = 'custom';
        return fb;
      }
      if (!fOk) f = e; if (!eOk) e = f;
      if (e < f) { var tmp = f; f = e; e = tmp; out.swapped = true; }
      from = f; to = e;
    }
    out.kind = kind; out.label = PERIOD_LABEL[kind]; out.from = from; out.to = to;
    out.days = Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS) + 1;
    return out;
  }

  // Firestore 조회 경계. visits 는 'date' 문자열 범위(양 끝 포함),
  // inventoryTransactions.createdAt(ISO) 는 KST 시작 시각 ~ (to 다음날 + txSlackDays) 시작 전. 실사용 기록은 당일에 잠기지만 여유 1일.
  function periodQueryBounds(period, txSlackDays) {
    var p = normPeriod(period);
    var slack = txSlackDays == null ? 1 : Math.max(0, Number(txSlackDays) || 0);
    var fromIso = p.from ? new Date(Date.parse(p.from + 'T00:00:00Z') - KST_OFFSET_MS).toISOString() : '';
    var toIso = p.to ? new Date(Date.parse(ymdAddDays(p.to, 1 + slack) + 'T00:00:00Z') - KST_OFFSET_MS).toISOString() : '';
    return { fromYmd: p.from, toYmd: p.to, fromIso: fromIso, toIsoExclusive: toIso };
  }

  // 표 컬럼(왼→오 11개). sortKey 는 computeProcedureRoi rows 필드.
  var ROI_COLUMNS = [
    { key: 'procName', label: '시술', type: 'text' },
    { key: 'count', label: '건수', type: 'int' },
    { key: 'revenuePerCase', label: '건당매출', type: 'won' },
    { key: 'costPerCase', label: '건당실원가', type: 'won' },
    { key: 'marginPerCase', label: '건당순마진', type: 'won' },
    { key: 'marginPct', label: '마진율', type: 'pct' },
    { key: 'avgMin', label: '소요분', type: 'min' },
    { key: 'hourlyMargin', label: '시간당 마진', type: 'won' },
    { key: 'doctorHourlyMargin', label: '원장1h 마진', type: 'won' },
    { key: 'roiMultiple', label: 'ROI배수', type: 'mult' },
    { key: 'count', label: '표본', type: 'sample', sortKey: 'count', id: 'sample' }
  ];
  var DEFAULT_SORT = { key: 'margin', dir: 'desc' };

  function sortVal(r, key) {
    var v = r ? r[key] : null;
    if (v == null || v === '') return null;
    if (key === 'procName' || key === 'category') return String(v);
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  // 정렬된 새 배열(입력 불변). null(계산 불가)은 방향과 무관하게 맨 아래. 동률은 총 순마진 내림차순 → key.
  function sortRoiRows(rows, sort) {
    sort = sort || DEFAULT_SORT;
    var key = sort.key || DEFAULT_SORT.key;
    var sign = sort.dir === 'asc' ? 1 : -1;
    return (Array.isArray(rows) ? rows.slice() : []).sort(function (a, b) {
      var va = sortVal(a, key), vb = sortVal(b, key);
      if (va == null && vb != null) return 1;
      if (vb == null && va != null) return -1;
      if (va != null && vb != null && va !== vb) {
        if (typeof va === 'string') return sign * va.localeCompare(vb, 'ko');
        return sign * (va - vb);
      }
      var m = num(b.margin) - num(a.margin);
      if (m) return m;
      return String(a.key || '') < String(b.key || '') ? -1 : String(a.key || '') > String(b.key || '') ? 1 : 0;
    });
  }
  // 헤더 클릭: 같은 컬럼이면 방향 전환, 새 컬럼이면 숫자 내림차순 · 시술명 오름차순부터.
  function nextSort(current, key) {
    current = current || DEFAULT_SORT;
    if (!key) return { key: current.key, dir: current.dir };
    if (current.key === key) return { key: key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
    return { key: key, dir: key === 'procName' ? 'asc' : 'desc' };
  }
  function sortArrow(sort, key) {
    if (!sort || sort.key !== key) return '';
    return sort.dir === 'asc' ? '▲' : '▼';
  }

  // 재료 원가율(%) = 실재료비 ÷ 매출
  function materialPctOf(r) { return r && num(r.revenue) > 0 ? r2(num(r.materialCost) / num(r.revenue) * 100) : null; }

  // Top 칩. opts { limit=5, lowMarginPct=30, highMaterialPct=40 }
  //  topMargin: 총 순마진(=건당 순마진×건수) 상위(양수만) · topDoctorHourly: doctorHourlyMargin 상위(null 제외)
  //  caution: 매출>0 이면서 마진율<lowMarginPct 또는 재료 원가율≥highMaterialPct, 매출 0인데 원가가 있으면 손실로 포함 — 마진율 낮은 순
  function roiTopChips(rows, opts) {
    opts = opts || {};
    var limit = opts.limit > 0 ? opts.limit : 5;
    var lowM = opts.lowMarginPct != null ? Number(opts.lowMarginPct) : 30;
    var highC = opts.highMaterialPct != null ? Number(opts.highMaterialPct) : 40;
    var list = (Array.isArray(rows) ? rows : []).filter(function (r) { return r && num(r.count) > 0; });
    function pick(r, extra) {
      var o = { key: r.key, procName: r.procName, category: r.category, count: r.count, margin: r.margin, lowSample: !!r.lowSample };
      for (var k in extra) if (has(extra, k)) o[k] = extra[k];
      return o;
    }
    var topMargin = sortRoiRows(list.filter(function (r) { return num(r.margin) > 0; }), { key: 'margin', dir: 'desc' })
      .slice(0, limit).map(function (r) { return pick(r, { value: r.margin }); });
    var topDoctorHourly = sortRoiRows(list.filter(function (r) { return r.doctorHourlyMargin != null; }), { key: 'doctorHourlyMargin', dir: 'desc' })
      .slice(0, limit).map(function (r) { return pick(r, { value: r.doctorHourlyMargin }); });
    var caution = list.map(function (r) {
      var mp = r.marginPct == null ? null : Number(r.marginPct);
      var cp = materialPctOf(r);
      var reasons = [];
      if (num(r.revenue) <= 0) { if (num(r.cost) > 0) reasons.push('매출 0 · 원가만 발생'); }
      else {
        if (mp != null && mp < lowM) reasons.push('마진율 ' + mp + '%');
        if (cp != null && cp >= highC) reasons.push('재료 원가율 ' + cp + '%');
      }
      return reasons.length ? pick(r, { value: mp, marginPct: mp, materialPct: cp, reasons: reasons }) : null;
    }).filter(Boolean).sort(function (a, b) {
      var ma = a.marginPct == null ? -Infinity : a.marginPct, mb = b.marginPct == null ? -Infinity : b.marginPct;
      return ma - mb || num(a.margin) - num(b.margin);
    }).slice(0, limit);
    return { topMargin: topMargin, topDoctorHourly: topDoctorHourly, caution: caution, thresholds: { lowMarginPct: lowM, highMaterialPct: highC } };
  }

  // ---------- 포맷 ----------
  function fmtWon(n) {
    if (n == null || n === '' || !isFinite(Number(n))) return '—';
    var v = Math.round(Number(n));
    var s = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (v < 0 ? '−' : '') + s + '원';
  }
  function fmtPct(n, digits) {
    if (n == null || n === '' || !isFinite(Number(n))) return '—';
    var d = digits == null ? 1 : digits;
    var v = Number(Number(n).toFixed(d));
    return (v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + '%';
  }
  function fmtMult(n) { return n == null || !isFinite(Number(n)) ? '—' : Number(n).toFixed(2) + '×'; }
  function fmtMin(n) { return n == null || !(Number(n) > 0) ? '—' : (Math.round(Number(n) * 10) / 10) + '분'; }
  function fmtCell(r, col) {
    var v = r ? r[col.key] : null;
    switch (col.type) {
      case 'text': return String(v == null ? '' : v);
      case 'int': return String(num(v));
      case 'won': return fmtWon(v);
      case 'pct': return fmtPct(v);
      case 'min': return fmtMin(v);
      case 'mult': return fmtMult(v);
      case 'sample': return r && r.lowSample ? '표본 부족(<' + MIN_SAMPLE + ')' : String(num(r && r.count)) + '건';
      default: return String(v == null ? '' : v);
    }
  }

  // 카테고리 소계 행 — computeProcedureRoi().categories 1건 → 표 셀 문자열
  function formatCategorySubtotal(cat) {
    cat = cat || {};
    var n = num(cat.count);
    var rev = num(cat.revenue), cost = num(cat.cost), margin = num(cat.margin);
    var mp = cat.marginPct != null ? cat.marginPct : (rev > 0 ? r2(margin / rev * 100) : null);
    return {
      kind: 'category', category: cat.category || '기타',
      label: (cat.category || '기타') + ' 합계 (' + num(cat.procedures) + '종)',
      count: n, revenue: rev, cost: cost, margin: margin, marginPct: mp,
      revenueText: fmtWon(rev), costText: fmtWon(cost), marginText: fmtWon(margin), marginPctText: fmtPct(mp),
      revenuePerCaseText: n > 0 ? fmtWon(rev / n) : '—',
      costPerCaseText: n > 0 ? fmtWon(cost / n) : '—',
      marginPerCaseText: n > 0 ? fmtWon(margin / n) : '—',
      roiMultipleText: cost > 0 ? fmtMult(r2(rev / cost)) : '—'
    };
  }

  // 표에 그릴 행 목록. opts { sort, groupByCategory, onlyKeys(배열 — 칩 필터) }
  //  groupByCategory=true: 카테고리(총 순마진 순)마다 [소계 행, 그 카테고리 행들(정렬)] · false: 정렬된 행만
  function buildRoiTable(result, opts) {
    opts = opts || {};
    var rows = result && Array.isArray(result.rows) ? result.rows : [];
    if (Array.isArray(opts.onlyKeys)) {
      var set = {}; opts.onlyKeys.forEach(function (k) { set[k] = true; });
      rows = rows.filter(function (r) { return set[r.key]; });
    }
    var sorted = sortRoiRows(rows, opts.sort);
    if (!opts.groupByCategory) return sorted.map(function (r) { return { kind: 'row', row: r }; });
    var cats = result && Array.isArray(result.categories) ? result.categories : [];
    var out = [];
    var present = {};
    sorted.forEach(function (r) { present[r.category] = true; });
    var catOrder = cats.map(function (c) { return c.category; }).filter(function (c) { return present[c]; });
    sorted.forEach(function (r) { if (catOrder.indexOf(r.category) < 0) catOrder.push(r.category); });
    catOrder.forEach(function (c) {
      var inCat = sorted.filter(function (r) { return r.category === c; });
      var cat = null;
      if (!Array.isArray(opts.onlyKeys)) for (var i = 0; i < cats.length; i++) if (cats[i].category === c) { cat = cats[i]; break; }
      if (!cat) { // 필터 중이면 보이는 행으로 다시 합산
        cat = { category: c, count: 0, revenue: 0, cost: 0, margin: 0, procedures: inCat.length };
        inCat.forEach(function (r) { cat.count += num(r.count); cat.revenue += num(r.revenue); cat.cost += num(r.cost); cat.margin += num(r.margin); });
      }
      out.push(formatCategorySubtotal(cat));
      inCat.forEach(function (r) { out.push({ kind: 'row', row: r }); });
    });
    return out;
  }

  // 📊 경영 요약 카드
  function dashboardSummary(result) {
    var rows = result && Array.isArray(result.rows) ? result.rows : [];
    var s = { revenue: 0, materialCost: 0, equipCost: 0, hygieneCost: 0, cost: 0, margin: 0, procedureCount: 0, caseCount: 0, lowSampleCount: 0 };
    rows.forEach(function (r) {
      if (!r) return;
      s.revenue += num(r.revenue); s.materialCost += num(r.materialCost); s.equipCost += num(r.equipCost);
      s.hygieneCost += num(r.hygieneCost); s.cost += num(r.cost); s.margin += num(r.margin);
      s.caseCount += num(r.count); s.procedureCount += 1; if (r.lowSample) s.lowSampleCount += 1;
    });
    s.equipHygieneCost = s.equipCost + s.hygieneCost;
    s.materialPct = s.revenue > 0 ? r2(s.materialCost / s.revenue * 100) : null;
    s.marginPct = s.revenue > 0 ? r2(s.margin / s.revenue * 100) : null;
    s.empty = rows.length === 0;
    return s;
  }

  // 수가표(feeSchedule) + procedures 문서 → computeProcedureRoi 의 procedures 인자.
  //  feeData: [{name(카테고리), treatments:[{name, variants:[{id, label, price(만원), procMin, anesMin}]}]}]
  //  procDocs: 맵/배열 — procedures/{procId} 원본(recipe·minutes·doctorInvolved·equipmentUsage·equipCostPerUse·doctorMin). 문서 필드가 우선.
  function buildRoiProcedures(feeData, procDocs) {
    var out = {};
    (Array.isArray(feeData) ? feeData : []).forEach(function (c) {
      (c && Array.isArray(c.treatments) ? c.treatments : []).forEach(function (t) {
        (t && Array.isArray(t.variants) ? t.variants : []).forEach(function (v) {
          if (!v || !v.id) return;
          var label = v.label || t.name || '(무명)';
          out[v.id] = {
            procId: v.id,
            name: (t.name && v.label && t.name !== v.label) ? t.name + ' · ' + v.label : label,
            category: (c && c.name) || '기타',
            price: num(v.price) * 10000,
            procMin: num(v.procMin), anesMin: num(v.anesMin)
          };
        });
      });
    });
    var docs = toMap(procDocs, ['procId', 'id']);
    for (var id in docs) if (has(docs, id)) {
      var d = docs[id], base = out[id] || { procId: id, name: d.name || id, category: d.category || '기타' };
      var m = {};
      for (var k in base) if (has(base, k)) m[k] = base[k];
      for (var k2 in d) if (has(d, k2) && d[k2] != null && k2 !== 'id') {
        if ((k2 === 'name' || k2 === 'category') && base[k2] && m[k2]) continue; // 수가표 명칭·분류 우선
        m[k2] = d[k2];
      }
      m.procId = id;
      out[id] = m;
    }
    return out;
  }

  // 기간 안 오더가 쓰는 바우처 id 목록(중복 제거)
  function voucherRefsOf(visits) {
    var seen = {}, out = [];
    (Array.isArray(visits) ? visits : []).forEach(function (v) {
      ordersOf(v).forEach(function (o) {
        if (o && o.voucherConsumed && o.voucherRef && !seen[o.voucherRef]) { seen[o.voucherRef] = true; out.push(String(o.voucherRef)); }
      });
    });
    return out;
  }

  // 권한 게이트 — ErpCore.isStockAdmin 와 같은 기준. 예외는 false.
  function canViewDashboard(staff, erpSettings) {
    try { return !!core().isStockAdmin(staff || {}, erpSettings || {}); } catch (_) { return false; }
  }

  // 행 상세(모달용) — computeProcedureRoi 와 같은 입력으로 한 variant 를 다시 분해한다(4-1 계산 결과는 그대로).
  //  ctx { visits, txs, procedures, erpEquipment, period, opts, row }
  //  매출 구성: 단건 결제는 오더의 payMethod('cash'|'card')가 있으면 나누고, 없으면 '단건(수단 미기록)'.
  function buildRoiDetail(key, ctx) {
    ctx = ctx || {};
    var opts = ctx.opts || {};
    var C = core();
    var rev = attributeOrderRevenue(ctx.visits, ctx.procedures, ctx.period, opts);
    var g = rev.byVariant[key] || null;
    var procMap = normalizeProcedures(ctx.procedures);
    var proc = g && g.procId ? procMap[g.procId] || null : null;
    var invMap = toMap(opts.inventory, ['id', 'itemId']);
    var visitMap = {};
    (Array.isArray(ctx.visits) ? ctx.visits : []).forEach(function (v) { if (v && v.id) visitMap[v.id] = v; });
    var mix = { cash: 0, card: 0, single_unknown: 0, voucher_session: 0, voucher_sv: 0, voucher_amount: 0 };
    var mixCount = { cash: 0, card: 0, single_unknown: 0, voucher_session: 0, voucher_sv: 0, voucher_amount: 0 };
    var orders = g ? g.orders : [];
    orders.forEach(function (o) {
      var b = o.revenueSource;
      if (b === 'single') {
        var src = visitMap[o.visitId] ? ordersOf(visitMap[o.visitId])[o.orderIndex] : null;
        var pm = String((src && (src.payMethod || src.paymentMethod)) || '').toLowerCase();
        b = pm === 'cash' || pm === '현금' ? 'cash' : (pm === 'card' || pm === '카드' ? 'card' : 'single_unknown');
      }
      if (!has(mix, b)) b = 'single_unknown';
      mix[b] = r4(mix[b] + num(o.revenue)); mixCount[b] += 1;
    });
    var revenueMix = [
      { key: 'cash', label: '현금', amount: won(mix.cash), count: mixCount.cash },
      { key: 'card', label: '카드', amount: won(mix.card), count: mixCount.card },
      { key: 'single_unknown', label: '단건(결제수단 미기록)', amount: won(mix.single_unknown), count: mixCount.single_unknown },
      { key: 'voucher_session', label: '회차권', amount: won(mix.voucher_session), count: mixCount.voucher_session },
      { key: 'voucher_sv', label: 'S/V', amount: won(mix.voucher_sv), count: mixCount.voucher_sv },
      { key: 'voucher_amount', label: '금액권', amount: won(mix.voucher_amount), count: mixCount.voucher_amount }
    ];

    // 실차감 tx (해당 variant 카드들) — 품목별 합
    var cardIds = {}, vpKeys = {};
    orders.forEach(function (o) { if (o.cardId) cardIds[o.cardId] = true; else if (o.visitId && o.procId) vpKeys[o.visitId + '|' + o.procId] = true; });
    var txList = Array.isArray(ctx.txs) ? ctx.txs : [];
    var refunded = {};
    txList.forEach(function (tx) { if (tx && tx.type === 'refund' && tx.refundedFrom) refunded[tx.refundedFrom] = true; });
    var actualByItem = {}, actualTotal = 0, actualTxCount = 0;
    var cardsWithTx = {};
    txList.forEach(function (tx) {
      if (!tx || (tx.id && refunded[tx.id])) return;
      var mine = tx.cardId ? cardIds[tx.cardId] : (tx.visitId && tx.procId && vpKeys[tx.visitId + '|' + tx.procId]);
      if (!mine) return;
      var cost = txMaterialCost(tx, invMap);
      if (cost == null) return;
      var ck = tx.cardId || (tx.visitId + '|' + tx.procId);
      cardsWithTx[ck] = true;
      var it = invMap[tx.itemId] || {};
      var a = actualByItem[tx.itemId] || (actualByItem[tx.itemId] = { itemId: tx.itemId, name: it.name || tx.itemName || tx.itemId, baseUnit: it.baseUnit || '', qtyBase: 0, cost: 0, txCount: 0 });
      var q = Number(tx.qty);
      if (isFinite(q)) a.qtyBase = r4(a.qtyBase + (tx.type === 'adjust' ? -q : Math.abs(q)));
      a.cost = r4(a.cost + cost); a.txCount += 1;
      actualTotal += cost; actualTxCount += 1;
    });
    var fallbackCases = orders.filter(function (o) {
      var ck = o.cardId || (o.visitId && o.procId ? o.visitId + '|' + o.procId : '');
      return !(ck && cardsWithTx[ck]);
    }).length;

    // 표준 레시피 BOM (1건 기준)
    var bom = [], stdPerCase = 0;
    (proc && Array.isArray(proc.recipe) ? proc.recipe : []).forEach(function (r, i) {
      if (!r || !r.itemId) return;
      var item = invMap[r.itemId];
      var line = { idx: i, itemId: r.itemId, name: item ? (item.name || r.itemId) : (r.itemName || r.itemId), qty: r.qty, unit: r.unit || '',
        baseQty: null, baseUnit: item ? (item.baseUnit || '') : '', unitCost: null, cost: null, error: null, optional: !!r.optional };
      if (!item) { line.error = 'NOITEM'; bom.push(line); return; }
      var base = (r.baseQty != null && r.baseQty !== '' && isFinite(Number(r.baseQty))) ? Number(r.baseQty) : C.toBase(item, r.qty, r.unit);
      if (base == null) { line.error = 'UNIT'; bom.push(line); return; }
      line.baseQty = r4(Math.abs(base));
      line.unitCost = r4(C.invUnitCost(item));
      line.cost = r4(line.baseQty * line.unitCost);
      stdPerCase += line.cost;
      bom.push(line);
    });
    var eq = computeEquipCost(proc, ctx.erpEquipment, opts);
    var settings = C.normalizeErpSettings(opts.settings || {});
    var n = orders.length;
    return {
      key: key, found: !!g, procId: g ? g.procId : '', procName: g ? g.procName : '', category: g ? g.category : '',
      count: n, revenue: g ? won(g.revenue) : 0, revenueMix: revenueMix,
      material: {
        actualTotal: won(actualTotal), actualTxCount: actualTxCount, actualCases: n - fallbackCases,
        actualItems: Object.keys(actualByItem).map(function (k) { var a = actualByItem[k]; a.cost = won(a.cost); return a; })
          .sort(function (a, b) { return b.cost - a.cost; }),
        standardPerCase: won(stdPerCase), fallbackCases: fallbackCases, standardTotal: won(stdPerCase * fallbackCases),
        source: ctx.row ? ctx.row.materialCostSource : (n - fallbackCases === 0 ? 'standard_fallback' : (fallbackCases === 0 ? 'actual_tx' : 'mixed'))
      },
      equipment: { perCase: eq.perCase, total: won(eq.perCase * n), source: eq.source, missingEq: eq.missingEq },
      hygiene: { perCase: num(settings.hygieneCostPerCase), total: won(num(settings.hygieneCostPerCase) * n) },
      bom: bom,
      row: ctx.row || null
    };
  }

  // =====================================================================
  //  ERP 4-3 🧴 제품·브랜드 ROI · 회전율/DOH · 데드스톡 · 로스율 · 브랜드 단가 비교 (순수 함수, 덧붙임)
  //  4-1(computeProcedureRoi 등)·4-2 화면 헬퍼는 그대로 — 여기서는 호출·재사용만 한다.
  //  수량은 모두 base 단위(tx.qty 부호 포함), 날짜 경계는 KST.
  // =====================================================================
  var DEADSTOCK_DAYS = 90;
  var OVERSTOCK_DOH = 180;
  var OPENING_COUNT_WINDOW_DAYS = 7;   // 기간 시작 전 이 일수 안의 실사만 기초재고로 쓴다
  var CONSUME_TYPES = { procedure_use: true, adjust: true };

  // 되돌리기·방문 삭제로 환원된 쌍(원본 + 환원 tx)을 뺀다. 환원 tx = refundedFrom | reverses 가 원본 id. refunded:true 도 제외.
  function excludeRefundedPairs(txs) {
    var list = Array.isArray(txs) ? txs : [];
    var gone = {};
    list.forEach(function (tx) {
      if (!tx) return;
      var target = tx.refundedFrom || tx.reverses;
      if (target) { gone[String(target)] = true; if (tx.id) gone[String(tx.id)] = true; }
      if (tx.refunded === true && tx.id) gone[String(tx.id)] = true;
    });
    return list.filter(function (tx) {
      if (!tx) return false;
      if (tx.refundedFrom || tx.reverses || tx.refunded === true) return false;
      return !(tx.id && gone[String(tx.id)]);
    });
  }

  function txQty(tx) {
    if (!tx) return 0;
    if (tx.qty != null && tx.qty !== '' && isFinite(Number(tx.qty))) return Number(tx.qty);
    if (tx.baseQty != null && isFinite(Number(tx.baseQty))) return Number(tx.baseQty);
    if (tx.qtyBase != null && isFinite(Number(tx.qtyBase))) return tx.type === 'receive' || tx.type === 'audit_gain' ? Math.abs(Number(tx.qtyBase)) : -Math.abs(Number(tx.qtyBase));
    return 0;
  }
  function txUnitCost(tx, item) {
    var u = Number(tx && tx.unitCost);
    return u > 0 ? u : core().invUnitCost(item);
  }
  // 절댓값 원가(receive·procedure_use·dispose·audit_*): |qty| × 단가, qty 없으면 |costWon|
  function txAbsCost(tx, item) {
    var q = txQty(tx);
    if (q !== 0) return Math.abs(q) * txUnitCost(tx, item);
    var cw = Number(tx && tx.costWon);
    return isFinite(cw) ? Math.abs(cw) : 0;
  }
  // 소비 원가 1건: procedure_use·dispose = 절댓값, adjust = 부호 유지(4-1 규칙). 그 외 null.
  function txConsumeCost(tx, item) {
    if (!tx) return null;
    if (tx.type === 'adjust') {
      var q = txQty(tx);
      if (q !== 0) return -q * txUnitCost(tx, item);
      var cw = Number(tx.costWon);
      return isFinite(cw) ? cw : 0;
    }
    if (tx.type === 'procedure_use' || tx.type === 'dispose') return txAbsCost(tx, item);
    return null;
  }
  // 소비량(base): procedure_use = |qty|, adjust = −qty(부호 유지)
  function txUseBase(tx) {
    if (!tx) return 0;
    if (tx.type === 'adjust') return -txQty(tx);
    if (tx.type === 'procedure_use') return Math.abs(txQty(tx));
    return 0;
  }
  function txYmd(tx) { return ymdOf(tx && tx.createdAt); }
  // 매입 기준일: receiveDate(YYYY-MM-DD) → createdAt
  function receiveYmd(tx) {
    var r = tx && typeof tx.receiveDate === 'string' ? tx.receiveDate.trim() : '';
    return /^\d{4}-\d{2}-\d{2}$/.test(r) ? r : txYmd(tx);
  }

  // 폐기 사유 묶음
  var DISPOSE_GROUPS = {
    expiry: { label: '유효기간·개봉 후 기한', reasons: ['expired', 'expired_open'] },
    residual: { label: '잔량 폐기(싱글유즈)', reasons: ['residual_single_use'] },
    manual: { label: '수동 폐기·파손', reasons: ['manual_dispose', 'damaged'] }
  };
  var REASON_LABEL = {
    expired: '유효기간 만료', expired_open: '개봉 후 기한 만료', residual_single_use: '싱글유즈 잔량',
    manual_dispose: '수동 폐기', damaged: '파손'
  };
  function disposeGroupOf(reason) {
    var r = String(reason || '');
    for (var g in DISPOSE_GROUPS) if (has(DISPOSE_GROUPS, g) && DISPOSE_GROUPS[g].reasons.indexOf(r) >= 0) return { key: g, label: DISPOSE_GROUPS[g].label };
    return { key: r || 'unknown', label: r || '사유 없음' };
  }
  // 사유별 누적 맵 → 배열(금액 큰 순). 그룹 안에 원 사유 내역(reasons)도 둔다.
  function addDispose(map, tx, cost) {
    var g = disposeGroupOf(tx.reason);
    var e = map[g.key] || (map[g.key] = { key: g.key, label: g.label, count: 0, qtyBase: 0, costWon: 0, reasons: {} });
    var q = Math.abs(txQty(tx));
    e.count += 1; e.qtyBase = r4(e.qtyBase + q); e.costWon = r4(e.costWon + cost);
    var rk = String(tx.reason || 'unknown');
    var rr = e.reasons[rk] || (e.reasons[rk] = { reason: rk, label: REASON_LABEL[rk] || rk, count: 0, qtyBase: 0, costWon: 0 });
    rr.count += 1; rr.qtyBase = r4(rr.qtyBase + q); rr.costWon = r4(rr.costWon + cost);
  }
  function disposeList(map) {
    return Object.keys(map).map(function (k) {
      var e = map[k];
      return { key: e.key, label: e.label, count: e.count, qtyBase: e.qtyBase, costWon: won(e.costWon),
        reasons: Object.keys(e.reasons).map(function (rk) { var x = e.reasons[rk]; return { reason: x.reason, label: x.label, count: x.count, qtyBase: x.qtyBase, costWon: won(x.costWon) }; })
          .sort(function (a, b) { return b.costWon - a.costWon; }) };
    }).sort(function (a, b) { return b.costWon - a.costWon || (a.key < b.key ? -1 : 1); });
  }

  // 현재고(base) = 봉인(currentStock, 없으면 locations 합) + 개봉 잔량(active·만료 포함) ÷ 함량
  function stockNowBase(item, now) {
    if (!item) return 0;
    var C = core();
    var sealed = item.currentStock != null && item.currentStock !== '' ? num(item.currentStock) : 0;
    if ((item.currentStock == null || item.currentStock === '') && item.locations && typeof item.locations === 'object') {
      for (var k in item.locations) if (has(item.locations, k)) sealed += num(item.locations[k]);
    }
    var open = 0;
    if (Array.isArray(item.openUnits) && item.openUnits.length) {
      var s = C.summarizeOpenUnits(item, now);
      var cq = C.contentOf(item).qty;
      s.active.concat(s.expired).forEach(function (ou) {
        var q = cq > 0 ? cq : num(ou.contentQty);
        if (q > 0) open += num(ou.remainingQty) / q;
      });
    }
    return r4(sealed + open);
  }

  function periodOf(period) {
    period = period || {};
    var p = normPeriod({ from: period.from != null ? period.from : period.start, to: period.to != null ? period.to : period.end });
    var days = Number(period.days);
    if (!(days > 0)) days = (p.from && p.to) ? Math.round((Date.parse(p.to + 'T00:00:00Z') - Date.parse(p.from + 'T00:00:00Z')) / DAY_MS) + 1 : 0;
    p.days = days > 0 ? days : 0;
    return p;
  }

  // 기초재고 실사: 기간 시작 전 OPENING_COUNT_WINDOW_DAYS 안(시작일 포함)의 가장 최근 stockCounts 행
  function openingCountOf(itemId, counts, p) {
    if (!p.from || !Array.isArray(counts)) return null;
    var minYmd = ymdAddDays(p.from, -OPENING_COUNT_WINDOW_DAYS), best = null;
    counts.forEach(function (c) {
      if (!c || !Array.isArray(c.items)) return;
      var y = ymdOf(c.createdAt);
      if (!y || y < minYmd || y > p.from) return;
      var ms = toMs(c.createdAt);
      c.items.forEach(function (it) {
        if (!it || String(it.itemId) !== String(itemId) || it.actualBase == null || !isFinite(Number(it.actualBase))) return;
        if (!best || ms > best.ms) best = { ms: ms, actualBase: Number(it.actualBase), countId: c.id || c.countId || '' };
      });
    });
    return best;
  }

  // ---------- 제품별 ROI ----------
  // items: 배열|맵, txs: 기간 + 최근 90일 inventoryTransactions, visits: 기간 방문, vouchers: 배열|맵
  // period { from|start, to|end, days? } · opts { receiveHistory, stockCounts, now, procedures, includeZero, overstockDoh, deadstockDays }
  function computeProductRoi(items, txs, visits, vouchers, period, opts) {
    opts = opts || {};
    var C = core();
    var p = periodOf(period);
    var tNow = toMs(opts.now == null ? Date.now() : opts.now);
    if (!isFinite(tNow)) tNow = Date.now();
    var deadDays = opts.deadstockDays > 0 ? Number(opts.deadstockDays) : DEADSTOCK_DAYS;
    var overDoh = opts.overstockDoh > 0 ? Number(opts.overstockDoh) : OVERSTOCK_DOH;
    var deadFromMs = tNow - deadDays * DAY_MS;
    var invMap = toMap(items, ['id', 'itemId']);
    var procMap = normalizeProcedures(opts.procedures);
    var clean = excludeRefundedPairs(txs);
    var byItem = {};
    clean.forEach(function (tx) { if (tx.itemId) (byItem[tx.itemId] || (byItem[tx.itemId] = [])).push(tx); });

    // 매출 귀속: 기간 오더 → 카드 키(cardId | visitId|procId)
    var rev = attributeOrderRevenue(visits, opts.procedures, p, { vouchers: vouchers });
    var cardRev = {}, cardProc = {};
    rev.orders.forEach(function (o) {
      var k = o.cardId || (o.visitId && o.procId ? o.visitId + '|' + o.procId : '');
      if (!k) return;
      cardRev[k] = r4((cardRev[k] || 0) + num(o.revenue));
      if (!cardProc[k]) cardProc[k] = { procId: o.procId, procName: o.procName };
    });
    // 카드별 품목 재료원가(4-1 txMaterialCost 와 같은 규칙) → 비중
    var cardItem = {};
    clean.forEach(function (tx) {
      var k = tx.cardId ? String(tx.cardId) : (tx.visitId && tx.procId ? tx.visitId + '|' + tx.procId : '');
      if (!k || !has(cardRev, k) || !tx.itemId) return;
      var cost = txMaterialCost(tx, invMap);
      if (cost == null) return;
      var m = cardItem[k] || (cardItem[k] = {});
      m[tx.itemId] = r4((m[tx.itemId] || 0) + cost);
    });
    var itemRev = {}, itemCardRev = {};   // itemId → 귀속 매출, itemId → {cardKey: 귀속}
    Object.keys(cardItem).forEach(function (k) {
      var m = cardItem[k], total = 0;
      for (var id in m) if (has(m, id) && m[id] > 0) total += m[id];
      if (!(total > 0)) return;                            // 카드 원가 0 방어
      for (var id2 in m) if (has(m, id2) && m[id2] > 0) {
        var share = cardRev[k] * (m[id2] / total);
        itemRev[id2] = (itemRev[id2] || 0) + share;
        (itemCardRev[id2] || (itemCardRev[id2] = {}))[k] = share;
      }
    });

    var rhByItem = {};
    (Array.isArray(opts.receiveHistory) ? opts.receiveHistory : []).forEach(function (h) {
      if (!h || !h.itemId) return;
      var y = typeof h.receiveDate === 'string' ? h.receiveDate.trim() : ymdOf(h.createdAt);
      if (!inPeriod(y, p)) return;
      (rhByItem[h.itemId] || (rhByItem[h.itemId] = [])).push(h);
    });

    var rows = [];
    Object.keys(invMap).forEach(function (id) {
      var item = invMap[id];
      var list = byItem[id] || [];
      var purchaseTx = 0, purchaseBase = 0, hasReceiveTx = false;
      var consumeCost = 0, useBase = 0, disposeBase = 0, disposeCost = 0, netPeriod = 0, afterPeriod = 0;
      var periodTxCount = 0, recentUse = 0, lastUseMs = NaN;
      var disp = {}, uses = {};
      list.forEach(function (tx, txIdx) {
        var y = txYmd(tx), q = txQty(tx);
        var inP = inPeriod(y, p);
        if (inP) { netPeriod += q; periodTxCount += 1; }
        else if (p.to && y && y > p.to) afterPeriod += q;
        if (CONSUME_TYPES[tx.type]) {
          var ms = toMs(tx.createdAt);
          if (isFinite(ms) && ms >= deadFromMs && ms <= tNow + DAY_MS) recentUse += 1;
          if (isFinite(ms) && tx.type === 'procedure_use' && !(ms <= lastUseMs)) lastUseMs = ms;
        }
        if (tx.type === 'receive' && inPeriod(receiveYmd(tx), p)) {
          hasReceiveTx = true; purchaseTx += txAbsCost(tx, item); purchaseBase += Math.abs(q);
        }
        if (!inP) return;
        var cc = txConsumeCost(tx, item);
        if (cc != null) consumeCost += cc;
        useBase += txUseBase(tx);
        if (tx.type === 'dispose') {
          var dc = txAbsCost(tx, item);
          disposeCost += dc; disposeBase += Math.abs(q);
          addDispose(disp, tx, dc);
        }
        if (CONSUME_TYPES[tx.type]) {
          var ck = tx.cardId ? String(tx.cardId) : (tx.visitId && tx.procId ? tx.visitId + '|' + tx.procId : '');
          var cp = ck && cardProc[ck];
          var pid = String(tx.procId || (cp && cp.procId) || '');
          var ukey = pid || ('name:' + normName((cp && cp.procName) || tx.procName || ''));
          var u = uses[ukey] || (uses[ukey] = { procId: pid, procName: (cp && cp.procName) || (pid && procMap[pid] && procMap[pid].name) || tx.procName || pid || '(시술 미상)', cards: {}, count: 0, costWon: 0, revenueWon: 0 });
          if (tx.type === 'procedure_use') {
            var cardKey = ck || ('tx:' + (tx.id || txIdx));
            if (!u.cards[cardKey]) { u.cards[cardKey] = true; u.count += 1; if (ck && itemCardRev[id] && itemCardRev[id][ck]) u.revenueWon += itemCardRev[id][ck]; }
          }
          u.costWon += txConsumeCost(tx, item) || 0;
        }
      });
      var purchase = hasReceiveTx ? purchaseTx : 0, purchaseSource = hasReceiveTx ? 'receive_tx' : 'none';
      if (!hasReceiveTx && rhByItem[id]) {
        purchaseSource = 'receive_history';
        rhByItem[id].forEach(function (h) {
          var q = num(h.totalQty);
          var u = Number(h.unitPrice) > 0 ? Number(h.unitPrice) : C.invUnitCost(item);
          purchase += Math.abs(q) * u; purchaseBase += Math.abs(q);
        });
      }

      var nowBase = stockNowBase(item, tNow);
      var closing = r4(nowBase - afterPeriod);
      if (closing < 0) closing = 0;
      var openingSource = 'ledger', opening;
      var oc = openingCountOf(id, opts.stockCounts, p);
      if (oc) {
        var between = 0, fromMs = p.from ? Date.parse(p.from + 'T00:00:00Z') - KST_OFFSET_MS : NaN;
        list.forEach(function (tx) { var ms = toMs(tx.createdAt); if (isFinite(ms) && ms > oc.ms && ms < fromMs) between += txQty(tx); });
        opening = r4(oc.actualBase + between); openingSource = 'stock_count';
      } else if (periodTxCount === 0) { opening = closing; openingSource = 'current'; }
      else opening = r4(closing - netPeriod);
      if (opening < 0) { opening = closing; openingSource = 'current'; }
      var avgStock = r4((opening + closing) / 2);
      useBase = r4(useBase);
      var turnover = avgStock > 0 && useBase > 0 ? r4(useBase / avgStock) : (avgStock > 0 ? 0 : null);
      var turnoverAnnual = turnover != null && p.days > 0 ? r2(turnover * 365 / p.days) : null;
      var doh = turnover > 0 && p.days > 0 ? r2(p.days / turnover) : null;

      consumeCost = won(consumeCost); purchase = won(purchase);
      var attributed = won(itemRev[id] || 0);
      var unitCost = C.invUnitCost(item);
      var deadstock = recentUse === 0 && nowBase > 0;
      var reasons = [];
      if (!deadstock) {
        if (doh != null && doh > overDoh) reasons.push('DOH ' + Math.round(doh) + '일 > ' + overDoh + '일');
        if (num(item.targetStock) > 0 && nowBase > num(item.targetStock) * 2) reasons.push('목표재고 ' + num(item.targetStock) + '의 2배 초과');
        else if (!(num(item.targetStock) > 0) && num(item.safetyStock) > 0 && nowBase > num(item.safetyStock) * 4) reasons.push('안전재고 ' + num(item.safetyStock) + '의 4배 초과');
      }
      var status = deadstock ? 'deadstock' : (reasons.length ? 'overstock' : 'normal');
      var hasActivity = periodTxCount > 0 || purchase > 0 || attributed > 0;
      if (!opts.includeZero && !hasActivity && !(nowBase > 0)) return;           // 재고도 활동도 없는 품목은 표에서 뺀다
      if (item.discontinued && !hasActivity && !(nowBase > 0)) return;

      var topUses = Object.keys(uses).map(function (k) {
        var u = uses[k];
        return { procId: u.procId, procName: u.procName, count: u.count, revenueWon: won(u.revenueWon), costWon: won(u.costWon) };
      }).filter(function (u) { return u.count > 0 || u.costWon !== 0; })
        .sort(function (a, b) { return b.count - a.count || b.costWon - a.costWon; }).slice(0, 3);

      rows.push({
        itemId: id, name: item.name || id, category: item.category || item.categoryName || '', unit: C.baseUnitOf(item),
        discontinued: !!item.discontinued, isFreeGift: !!item.isFreeGift,
        purchaseWon: purchase, purchaseBase: r4(purchaseBase), purchaseSource: purchaseSource,
        consumeCostWon: consumeCost, useBase: useBase,
        attributedRevenueWon: attributed,
        productRoi: consumeCost > 0 ? r2(attributed / consumeCost) : null,
        revenueOverPurchase: purchase > 0 ? r2(attributed / purchase) : null,
        openingBase: opening, closingBase: closing, avgStockBase: avgStock, openingSource: openingSource,
        stockNowBase: nowBase, unitCost: unitCost,
        turnover: turnover, turnoverAnnual: turnoverAnnual, doh: doh,
        disposeLossWon: won(disposeCost), disposeBase: r4(disposeBase), disposeByReason: disposeList(disp),
        deadstock: deadstock, recentUseTxCount: recentUse, lastUseAt: isFinite(lastUseMs) ? new Date(lastUseMs).toISOString() : null,
        lockedCapitalWon: deadstock ? won(nowBase * unitCost) : 0,
        status: status, statusReasons: deadstock ? [deadDays + '일 소비 없음'] : reasons,
        periodTxCount: periodTxCount, hasActivity: hasActivity,
        topUses: topUses
      });
    });
    rows = sortProductRows(rows, PRODUCT_DEFAULT_SORT);
    var s = { itemCount: rows.length, activeCount: 0, purchaseWon: 0, consumeCostWon: 0, attributedRevenueWon: 0, disposeLossWon: 0,
      deadstockCount: 0, lockedCapitalWon: 0, overstockCount: 0 };
    rows.forEach(function (r) {
      if (r.hasActivity) s.activeCount += 1;
      s.purchaseWon += r.purchaseWon; s.consumeCostWon += r.consumeCostWon; s.attributedRevenueWon += r.attributedRevenueWon;
      s.disposeLossWon += r.disposeLossWon; s.lockedCapitalWon += r.lockedCapitalWon;
      if (r.deadstock) s.deadstockCount += 1; if (r.status === 'overstock') s.overstockCount += 1;
    });
    s.productRoi = s.consumeCostWon > 0 ? r2(s.attributedRevenueWon / s.consumeCostWon) : null;
    s.revenueOverPurchase = s.purchaseWon > 0 ? r2(s.attributedRevenueWon / s.purchaseWon) : null;
    s.attributedOrderRevenueWon = won(rev.totalRevenue);
    s.empty = s.activeCount === 0;
    return { period: { from: p.from, to: p.to, days: p.days }, now: new Date(tNow).toISOString(), deadstockDays: deadDays, rows: rows, summary: s };
  }

  // ---------- 브랜드·제품 단가 비교 ----------
  // products[] 1개 = 1행(없으면 품목 자체 1행). brand → vendorName → vendor → productName 순으로 브랜드 라벨.
  // 원/기본단위 = unitPrice → packPrice/packQty (품목 행은 invUnitCost), 원/사용단위 = 원/기본단위 ÷ contentQty.
  // opts { itemId, includeDiscontinued } → { rows, groups[{usageUnit, rows, minPerUsage, maxPerUsage, spreadPct}], byItem }
  function buildBrandComparison(items, opts) {
    opts = opts || {};
    var C = core();
    var invMap = toMap(items, ['id', 'itemId']);
    var rows = [];
    Object.keys(invMap).forEach(function (id) {
      var item = invMap[id];
      if (opts.itemId && String(opts.itemId) !== id) return;
      if (item.discontinued && !opts.includeDiscontinued && !opts.itemId) return;
      var content = C.contentOf(item);
      var baseUnit = C.baseUnitOf(item);
      var prods = Array.isArray(item.products) ? item.products.filter(Boolean) : [];
      function mk(pr, i) {
        var unitPrice = null;
        if (pr) {
          if (Number(pr.unitPrice) > 0) unitPrice = Number(pr.unitPrice);
          else if (Number(pr.packPrice) > 0 && Number(pr.packQty) > 0) unitPrice = Number(pr.packPrice) / Number(pr.packQty);
        } else {
          var u = C.invUnitCost(item); unitPrice = u > 0 ? u : null;
        }
        var cq = pr && Number(pr.contentQty) > 0 ? Number(pr.contentQty) : content.qty;
        var cu = pr && pr.contentUnit ? C.normalizeUnit(pr.contentUnit) : content.unit;
        var hasContent = cq > 0 && !!cu;
        var brand = pr ? (pr.brand || pr.vendorName || pr.vendor || pr.productName || '') : (item.brand || item.vendorName || '');
        return {
          itemId: id, itemName: item.name || id, productId: pr ? (pr.id || ('p' + i)) : '', brand: String(brand || '(미지정)'),
          brandSource: pr ? (pr.brand ? 'brand' : pr.vendorName || pr.vendor ? 'vendor' : pr.productName ? 'productName' : 'none') : 'item',
          productName: pr ? (pr.productName || item.name || '') : (item.name || ''), spec: pr ? (pr.spec || '') : (item.spec || ''),
          vendorName: pr ? (pr.vendorName || pr.vendor || '') : (item.vendorName || ''),
          isDefault: pr ? !!pr.isDefault : true, fromItem: !pr,
          baseUnit: baseUnit, pricePerBase: unitPrice == null ? null : r2(unitPrice),
          usageUnit: hasContent ? cu : null, contentQty: hasContent ? cq : null,
          pricePerUsage: unitPrice != null && hasContent ? r4(unitPrice / cq) : null
        };
      }
      if (prods.length) prods.forEach(function (pr, i) { rows.push(mk(pr, i)); });
      else rows.push(mk(null, 0));
    });
    var groupsMap = {};
    rows.forEach(function (r) {
      var gk = r.usageUnit || '';
      (groupsMap[gk] || (groupsMap[gk] = [])).push(r);
    });
    function cmp(a, b) {
      var va = a.pricePerUsage != null ? a.pricePerUsage : a.pricePerBase, vb = b.pricePerUsage != null ? b.pricePerUsage : b.pricePerBase;
      if (va == null && vb != null) return 1;
      if (vb == null && va != null) return -1;
      if (va != null && vb != null && va !== vb) return va - vb;
      return String(a.itemName).localeCompare(String(b.itemName), 'ko') || String(a.brand).localeCompare(String(b.brand), 'ko');
    }
    var groups = Object.keys(groupsMap).sort(function (a, b) {
      if (!a) return 1; if (!b) return -1;
      return groupsMap[b].length - groupsMap[a].length || (a < b ? -1 : 1);
    }).map(function (k) {
      var list = groupsMap[k].slice().sort(cmp);
      var vals = list.map(function (r) { return k ? r.pricePerUsage : r.pricePerBase; }).filter(function (v) { return v != null; });
      var mn = vals.length ? Math.min.apply(null, vals) : null, mx = vals.length ? Math.max.apply(null, vals) : null;
      return { usageUnit: k || null, label: k ? '원/' + k : '원/기본단위(함량 없음)', rows: list, minPerUsage: mn, maxPerUsage: mx,
        spreadPct: mn > 0 && mx != null ? r2((mx - mn) / mn * 100) : null };
    });
    var sorted = [];
    groups.forEach(function (g) { sorted = sorted.concat(g.rows); });
    var byItem = {};
    sorted.forEach(function (r) { (byItem[r.itemId] || (byItem[r.itemId] = [])).push(r); });
    return { rows: sorted, groups: groups, byItem: byItem };
  }

  // ---------- 로스·데드스톡 요약 ----------
  // productResult = computeProductRoi() 결과, txs = 같은 원장(환원 쌍 포함 가능), items = 재고(단가 폴백)
  // opts { totalMaterialCostWon } — 없으면 rows 소비원가 합
  function summarizeLossAndDeadstock(productResult, txs, items, period, opts) {
    opts = opts || {};
    var p = periodOf(period || (productResult && productResult.period));
    var invMap = toMap(items, ['id', 'itemId']);
    var rows = productResult && Array.isArray(productResult.rows) ? productResult.rows : [];
    var disp = {}, disposeLoss = 0, disposeCount = 0, auditLoss = 0, auditLossCount = 0, auditGain = 0, auditGainCount = 0;
    excludeRefundedPairs(txs).forEach(function (tx) {
      if (!inPeriod(txYmd(tx), p)) return;
      var item = invMap[tx.itemId];
      if (tx.type === 'dispose') { var c = txAbsCost(tx, item); disposeLoss += c; disposeCount += 1; addDispose(disp, tx, c); }
      else if (tx.type === 'audit_loss') {
        var cw = Number(tx.costWon);
        auditLoss += isFinite(cw) && cw !== 0 ? Math.abs(cw) : txAbsCost(tx, item); auditLossCount += 1;
      } else if (tx.type === 'audit_gain') {
        var cg = Number(tx.costWon);
        auditGain += isFinite(cg) && cg !== 0 ? Math.abs(cg) : txAbsCost(tx, item); auditGainCount += 1;
      }
    });
    var total = opts.totalMaterialCostWon != null && isFinite(Number(opts.totalMaterialCostWon)) ? Number(opts.totalMaterialCostWon)
      : rows.reduce(function (s, r) { return s + num(r.consumeCostWon); }, 0);
    total = won(total);
    disposeLoss = won(disposeLoss); auditLoss = won(auditLoss);
    var dead = rows.filter(function (r) { return r.deadstock; }).sort(function (a, b) { return b.lockedCapitalWon - a.lockedCapitalWon; });
    return {
      period: { from: p.from, to: p.to, days: p.days },
      disposeLossWon: disposeLoss, disposeCount: disposeCount, disposeByReason: disposeList(disp),
      auditLossWon: auditLoss, auditLossCount: auditLossCount, auditGainWon: won(auditGain), auditGainCount: auditGainCount,
      totalLossWon: disposeLoss + auditLoss,
      totalMaterialCostWon: total,
      lossRatePct: total > 0 ? r2((disposeLoss + auditLoss) / total * 100) : null,
      deadstockCount: dead.length,
      lockedCapitalWon: dead.reduce(function (s, r) { return s + num(r.lockedCapitalWon); }, 0),
      deadstock: dead.map(function (r) { return { itemId: r.itemId, name: r.name, stockNowBase: r.stockNowBase, unit: r.unit, unitCost: r.unitCost, lockedCapitalWon: r.lockedCapitalWon, lastUseAt: r.lastUseAt }; })
    };
  }

  // ---------- 표 헬퍼 ----------
  var PRODUCT_COLUMNS = [
    { key: 'name', label: '품목', type: 'text' },
    { key: 'purchaseWon', label: '기간매입액', type: 'won' },
    { key: 'consumeCostWon', label: '소비원가', type: 'won' },
    { key: 'attributedRevenueWon', label: '귀속매출', type: 'won' },
    { key: 'productRoi', label: '제품ROI', type: 'mult' },
    { key: 'turnover', label: '회전율', type: 'turnover' },
    { key: 'doh', label: 'DOH', type: 'days' },
    { key: 'disposeLossWon', label: '폐기손실', type: 'won' },
    { key: 'status', label: '상태', type: 'status' }
  ];
  var PRODUCT_DEFAULT_SORT = { key: 'attributedRevenueWon', dir: 'desc' };
  var STATUS_RANK = { deadstock: 3, overstock: 2, normal: 1 };
  var STATUS_LABEL = { deadstock: '💤 데드스톡', overstock: '⚠️ 과다', normal: '정상' };
  function productSortVal(r, key) {
    var v = r ? r[key] : null;
    if (key === 'status') return STATUS_RANK[v] || 0;
    if (v == null || v === '') return null;
    if (key === 'name' || key === 'category') return String(v);
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  // 정렬된 새 배열. null 은 항상 아래, 동률은 귀속매출 ▼ → 소비원가 ▼ → 품목명.
  function sortProductRows(rows, sort) {
    sort = sort || PRODUCT_DEFAULT_SORT;
    var key = sort.key || PRODUCT_DEFAULT_SORT.key;
    var sign = sort.dir === 'asc' ? 1 : -1;
    return (Array.isArray(rows) ? rows.slice() : []).sort(function (a, b) {
      var va = productSortVal(a, key), vb = productSortVal(b, key);
      if (va == null && vb != null) return 1;
      if (vb == null && va != null) return -1;
      if (va != null && vb != null && va !== vb) {
        if (typeof va === 'string') return sign * va.localeCompare(vb, 'ko');
        return sign * (va - vb);
      }
      return num(b.attributedRevenueWon) - num(a.attributedRevenueWon) || num(b.consumeCostWon) - num(a.consumeCostWon) ||
        String(a.name || '').localeCompare(String(b.name || ''), 'ko');
    });
  }
  function nextProductSort(current, key) {
    if (!key) return { key: PRODUCT_DEFAULT_SORT.key, dir: PRODUCT_DEFAULT_SORT.dir };
    current = current || PRODUCT_DEFAULT_SORT;
    if (current.key === key) return { key: key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
    return { key: key, dir: key === 'name' ? 'asc' : 'desc' };
  }
  function fmtDays(n) { return n == null || !isFinite(Number(n)) ? '—' : Math.round(Number(n)) + '일'; }
  function fmtTurnover(n) { return n == null || !isFinite(Number(n)) ? '—' : (Math.round(Number(n) * 100) / 100) + '회'; }
  function fmtUnitPrice(n) {
    if (n == null || !isFinite(Number(n))) return '—';
    var v = Number(n);
    if (Math.abs(v) >= 100) return fmtWon(v);
    var s = (Math.round(v * 100) / 100).toFixed(2).replace(/\.?0+$/, '');
    return s + '원';
  }
  function fmtProductCell(r, col) {
    var v = r ? r[col.key] : null;
    switch (col.type) {
      case 'text': return String(v == null ? '' : v);
      case 'won': return fmtWon(v);
      case 'mult': return fmtMult(v);
      case 'turnover': return fmtTurnover(v);
      case 'days': return fmtDays(v);
      case 'status': return STATUS_LABEL[v] || '정상';
      default: return String(v == null ? '' : v);
    }
  }
  function disposeReasonLabel(reason) { return REASON_LABEL[reason] || disposeGroupOf(reason).label; }

  return {
    MIN_SAMPLE: MIN_SAMPLE,
    normName: normName,
    ordersOf: ordersOf,
    orderRevenue: orderRevenue,
    attributeOrderRevenue: attributeOrderRevenue,
    txMaterialCost: txMaterialCost,
    attributeCardMaterialCost: attributeCardMaterialCost,
    standardMaterialCost: standardMaterialCost,
    computeEquipCost: computeEquipCost,
    measuredTimesByName: measuredTimesByName,
    plannedMinOf: plannedMinOf,
    doctorMinOf: doctorMinOf,
    computeProcedureRoi: computeProcedureRoi,
    // ERP 4-2 대시보드 헬퍼
    PERIOD_KINDS: PERIOD_KINDS,
    PERIOD_LABEL: PERIOD_LABEL,
    ROI_COLUMNS: ROI_COLUMNS,
    DEFAULT_SORT: DEFAULT_SORT,
    dashboardPeriod: dashboardPeriod,
    periodQueryBounds: periodQueryBounds,
    sortRoiRows: sortRoiRows,
    nextSort: nextSort,
    sortArrow: sortArrow,
    materialPctOf: materialPctOf,
    roiTopChips: roiTopChips,
    fmtWon: fmtWon,
    fmtPct: fmtPct,
    fmtMult: fmtMult,
    fmtMin: fmtMin,
    fmtCell: fmtCell,
    formatCategorySubtotal: formatCategorySubtotal,
    buildRoiTable: buildRoiTable,
    dashboardSummary: dashboardSummary,
    buildRoiProcedures: buildRoiProcedures,
    voucherRefsOf: voucherRefsOf,
    canViewDashboard: canViewDashboard,
    buildRoiDetail: buildRoiDetail,
    // ERP 4-3 제품·브랜드 ROI · 로스 · 데드스톡
    DEADSTOCK_DAYS: DEADSTOCK_DAYS,
    OVERSTOCK_DOH: OVERSTOCK_DOH,
    DISPOSE_GROUPS: DISPOSE_GROUPS,
    PRODUCT_COLUMNS: PRODUCT_COLUMNS,
    PRODUCT_DEFAULT_SORT: PRODUCT_DEFAULT_SORT,
    STATUS_LABEL: STATUS_LABEL,
    excludeRefundedPairs: excludeRefundedPairs,
    stockNowBase: stockNowBase,
    computeProductRoi: computeProductRoi,
    buildBrandComparison: buildBrandComparison,
    summarizeLossAndDeadstock: summarizeLossAndDeadstock,
    sortProductRows: sortProductRows,
    nextProductSort: nextProductSort,
    fmtDays: fmtDays,
    fmtTurnover: fmtTurnover,
    fmtUnitPrice: fmtUnitPrice,
    fmtProductCell: fmtProductCell,
    disposeReasonLabel: disposeReasonLabel
  };
});
