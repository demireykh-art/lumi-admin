/* ===========================================================
   erp-roi.js — ERP 4-1 시술별 매출·원가 귀속 및 ROI 순수 계산 엔진 (화면 없음)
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
    computeProcedureRoi: computeProcedureRoi
  };
});
