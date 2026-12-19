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
    buildRoiDetail: buildRoiDetail
  };
});
