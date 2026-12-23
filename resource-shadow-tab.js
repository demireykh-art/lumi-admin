/**
 * 📅 예약판 — 🧮 수용력 섀도우 패널 (읽기 전용, 2026-12-24)
 *   계산 = resource-scheduler-lib.js(window.ResourceScheduler) · 레시피 = resource-recipes.js
 *   예약판(booking-board-tab.js) render() 가 #bbShadowMount 를 만들고 ResourceShadowPanel.render(el, ctx) 를 부른다.
 *   ⚠️ 섀도우 모드: 예약 저장·차단·네이버 반영·Firestore 쓰기 없음. 표시만 한다.
 *   ctx = { date, appointments, staff({employees, leaveRequests}|null), config, times['HH:MM'], closeAt('HH:MM') }
 */
(function () {
  'use strict';
  if (window.ResourceShadowPanel) return;
  var KEY = 'lumi_rs_shadow_v1';
  var st = { open: false, recipeId: 'filler', count: 1, doctor: '' };
  try { var sv = JSON.parse(localStorage.getItem(KEY) || 'null'); if (sv && typeof sv === 'object') Object.assign(st, sv); } catch (_) {}
  function save() { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (_) {} }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var last = null;

  function injectStyle() {
    if (document.getElementById('rsStyle')) return;
    var s = document.createElement('style');
    s.id = 'rsStyle';
    s.textContent = '.rs-box{border:1px dashed #94a3b8;border-radius:10px;padding:.5rem .7rem;margin:.5rem 0;background:#f8fafc;font-size:.8rem}'
      + '.rs-head{display:flex;align-items:center;gap:.4rem;flex-wrap:wrap;cursor:pointer}'
      + '.rs-head b{font-size:.85rem}.rs-tag{font-size:.68rem;padding:1px 6px;border-radius:999px;background:#e2e8f0;color:#334155}'
      + '.rs-ctl{display:flex;gap:.4rem;flex-wrap:wrap;margin:.45rem 0}.rs-ctl select,.rs-ctl input{font-size:.8rem;padding:.25rem .35rem;border:1px solid #cbd5e1;border-radius:6px;min-height:32px}'
      + '.rs-row{display:flex;align-items:flex-start;gap:.45rem;padding:.22rem 0;border-top:1px solid #e2e8f0}'
      + '.rs-t{width:3.1rem;font-variant-numeric:tabular-nums;color:#334155}.rs-b{min-width:2.6rem;text-align:center;border-radius:6px;padding:0 .35rem;font-weight:600}'
      + '.rs-ok{background:#dcfce7;color:#166534}.rs-tight{background:#fef3c7;color:#92400e}.rs-full{background:#fee2e2;color:#991b1b}'
      + '.rs-why{flex:1;color:#475569;word-break:keep-all}.rs-note{color:#64748b;font-size:.72rem;margin-top:.3rem}';
    document.head.appendChild(s);
  }
  function badgeCls(s) { return s === '가능' ? 'rs-ok' : (s === '빠듯' ? 'rs-tight' : 'rs-full'); }
  function recipeLabel(r) { return (r.no ? r.no + '. ' : '') + r.name + ' (' + r.total + '분)' + (r.draft ? ' [초안]' : ''); }

  function render(el, ctx) {
    var RS = window.ResourceScheduler;
    if (!el || !RS) return;
    injectStyle();
    last = { el: el, ctx: ctx };
    var head = '<div class="rs-head" data-rs="toggle"><b>🧮 수용력 섀도우</b><span class="rs-tag">읽기 전용 · 시험</span>'
      + '<span class="rs-tag">원장·간호·피부·공간</span><span style="margin-left:auto">' + (st.open ? '▲' : '▼') + '</span></div>';
    if (!st.open) { el.innerHTML = '<div class="rs-box">' + head + '</div>'; bind(el); return; }
    var opts = RS.RECIPES.map(function (r) {
      return '<option value="' + esc(r.id) + '"' + (r.id === st.recipeId ? ' selected' : '') + '>' + esc(recipeLabel(r)) + '</option>';
    }).join('');
    var docs = ['', '유경훈', '김민정'].map(function (d) {
      return '<option value="' + d + '"' + (d === st.doctor ? ' selected' : '') + '>' + (d ? '원장 ' + d : '원장 자동') + '</option>';
    }).join('');
    var body = '';
    var times = (ctx && ctx.times) || [];
    if (!times.length) body = '<div class="rs-note">이 날은 열린 시간이 없습니다.</div>';
    else {
      var rows = [], info = null;
      try {
        rows = RS.daySlots({ date: ctx.date, appointments: ctx.appointments || [], staff: ctx.staff || null, config: ctx.config,
          recipeId: st.recipeId, count: st.count, doctor: st.doctor, times: times, closeAt: ctx.closeAt });
        var pools = RS.staffPools({ date: ctx.date, staff: ctx.staff || null, config: ctx.config });
        var occ = RS.buildOccupancy({ date: ctx.date, appointments: ctx.appointments || [], config: ctx.config, pools: pools });
        info = { pools: pools, est: occ.placed.filter(function (p) { return p.estimated; }).length, n: occ.placed.length, conflicts: occ.conflicts.length };
      } catch (e) {
        console.warn('[resource-shadow] 계산 실패:', e && e.message);
        body = '<div class="rs-note">계산하지 못했습니다.</div>';
      }
      body += rows.map(function (r) {
        return '<div class="rs-row"><span class="rs-t">' + esc(r.time) + '</span><span class="rs-b ' + badgeCls(r.status) + '">' + esc(r.status) + '</span>'
          + '<span class="rs-why">' + esc(r.reason || (r.anyRoom ? '모든 공간 가능' : (r.availableRooms || []).join(', '))) + '</span></div>';
      }).join('');
      if (info) {
        var p = info.pools;
        body += '<div class="rs-note">근무 ' + (p.known
          ? '원장 ' + Object.keys(p.doctors).filter(function (d) { return p.doctors[d].am || p.doctors[d].pm; }).join('·') + ' · 간호 ' + p.nurse.am + '/' + p.nurse.pm + '명 · 피부 ' + p.skin.am + '/' + p.skin.pm + '명 (오전/오후)'
          : '미확인 — 직원 목록 읽는 중(원장 2·간호 1·피부 1 로 가정)')
          + ' · 기존 예약 ' + info.n + '건 반영' + (info.est ? ' (시술명 미상 ' + info.est + '건은 30분 추정)' : '') + (info.conflicts ? ' · 이미 겹친 예약 ' + info.conflicts + '건' : '') + '</div>';
      }
    }
    el.innerHTML = '<div class="rs-box">' + head
      + '<div class="rs-ctl"><select data-rs="recipe" aria-label="시술">' + opts + '</select>'
      + '<select data-rs="doctor" aria-label="원장">' + docs + '</select>'
      + '<label>인원 <input data-rs="count" type="number" min="1" max="6" value="' + st.count + '" style="width:3.2rem"></label></div>'
      + body
      + '<div class="rs-note">섀도우 모드 — 실제 예약 저장·차단·네이버 반영은 하지 않습니다. 레시피: 예약자원_설계(12/24 확정, [초안] 표시 행은 미확정).</div></div>';
    bind(el);
  }
  function rerender() { if (last) render(last.el, last.ctx); }
  function bind(el) {
    el.onclick = function (ev) {
      var t = ev.target.closest && ev.target.closest('[data-rs="toggle"]');
      if (!t) return;
      st.open = !st.open; save(); rerender();
    };
    el.onchange = function (ev) {
      var k = ev.target.getAttribute && ev.target.getAttribute('data-rs');
      if (k === 'recipe') st.recipeId = ev.target.value;
      else if (k === 'doctor') st.doctor = ev.target.value;
      else if (k === 'count') st.count = Math.min(6, Math.max(1, Math.floor(Number(ev.target.value) || 1)));
      else return;
      ev.stopPropagation();
      save(); rerender();
    };
    el.oninput = function (ev) { ev.stopPropagation(); };
  }
  window.ResourceShadowPanel = { render: render };
})();
