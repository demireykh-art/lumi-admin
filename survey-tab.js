/* ===========================================================
   survey-tab.js — 통합앱 「📝 만족도 설문」 탭
   -----------------------------------------------------------
   환자가 QR(www.lumiclinic.co.kr/survey.html)로 남긴 무기명 응답을
   상담 탭에서 보고, 상담할 때 이름·차트번호·메모를 붙여 데이터로 쌓는다.

   · surveys        : 환자가 남긴 원본 (읽기만. 규칙이 update/delete 를 막는다)
   · surveyLinks/{id}: 직원이 붙인 이름·차트번호·메모 (id = surveys 문서 id)
   → 무기명 원칙 유지: 원본에는 누가 썼는지 남기지 않고, 매칭 정보만 따로 둔다.

   화면은 한 번만 만들고(mountShell), 데이터가 바뀌면 통계·목록만 다시 그린다 —
   검색창·날짜 입력을 다시 만들면 타이핑 중 커서와 포커스가 날아가기 때문.
   staff.html 의 전역(db, currentUser, firebase)을 그대로 쓴다.
   =========================================================== */
(function () {
  'use strict';
  if (window.__lumiSurveyTab) return;
  window.__lumiSurveyTab = true;

  var L = window.SurveyLib;
  var SURVEY_LIMIT = 300;          // 최근 300건까지 (그 이상은 기간을 좁혀 본다)
  var SUMMARY_DAYS = 30;

  var S = {
    surveys: [],
    links: {},
    mode: 'all',
    from: '',
    to: '',
    search: '',
    loaded: false,
    error: '',
    unsub: [],
    editing: null,
    mounted: false
  };

  function $(id) { return document.getElementById(id); }
  function body() { return $('surveyBody'); }

  // ── 스타일 (staff.html 과 충돌하지 않게 sv- 접두사만 쓴다) ──────────
  function injectStyle() {
    if ($('svStyle')) return;
    var css = ''
      + '#tab-survey .sv-sum{display:grid;grid-template-columns:repeat(4,1fr);gap:.4rem;margin-bottom:.7rem}'
      + '@media (max-width:420px){#tab-survey .sv-sum{grid-template-columns:repeat(2,1fr)}}'
      + '#tab-survey .sv-stat{background:var(--bg);border:1px solid var(--border);border-radius:var(--r-sm);padding:.5rem .45rem;text-align:center}'
      + '#tab-survey .sv-stat b{display:block;font-size:1.02rem;font-weight:700;letter-spacing:-.4px;color:var(--text)}'
      + '#tab-survey .sv-stat span{display:block;font-size:.6rem;color:var(--text-secondary);margin-top:.15rem;letter-spacing:-.2px;line-height:1.3}'
      + '#tab-survey .sv-modes{display:flex;gap:.3rem;margin-bottom:.5rem}'
      + '#tab-survey .sv-mode{flex:1;padding:.42rem .2rem;font-size:.72rem;font-weight:600;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--bg);color:var(--text-secondary);cursor:pointer}'
      + '#tab-survey .sv-mode.active{background:var(--text);border-color:var(--text);color:#fff}'
      + '#tab-survey .sv-range{display:flex;align-items:center;gap:.3rem;margin-bottom:.4rem}'
      + '#tab-survey .sv-range input{flex:1;min-width:0;padding:.4rem .35rem;font-size:.72rem;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm);background:#fff;color:var(--text)}'
      + '#tab-survey .sv-range span{font-size:.7rem;color:var(--text-secondary)}'
      + '#tab-survey .sv-search{display:block;width:100%;padding:.48rem .6rem;font-size:.8rem;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm);background:#fff;color:var(--text);margin-bottom:.6rem}'
      + '#tab-survey .sv-row{background:#fff;border:1px solid var(--border);border-radius:var(--r-sm);padding:.55rem .6rem;margin-bottom:.45rem}'
      + '#tab-survey .sv-row-top{display:flex;align-items:center;gap:.3rem;flex-wrap:wrap;margin-bottom:.3rem}'
      + '#tab-survey .sv-time{font-size:.68rem;color:var(--text-secondary);font-variant-numeric:tabular-nums}'
      + '#tab-survey .sv-badge{font-size:.62rem;font-weight:700;padding:.1rem .35rem;border-radius:999px;letter-spacing:-.2px}'
      + '#tab-survey .sv-badge.un{background:#fdf1e3;color:#a2671f;border:1px solid #f3ddbd}'
      + '#tab-survey .sv-badge.ok{background:#eaf3ec;color:#3f6b46;border:1px solid #cfe3d4}'
      + '#tab-survey .sv-badge.v1{background:#f0f0f4;color:#666;border:1px solid #e0e0e8}'
      + '#tab-survey .sv-scores{display:flex;gap:.4rem;flex-wrap:wrap;font-size:.72rem;color:var(--text);font-weight:600;margin-bottom:.2rem}'
      + '#tab-survey .sv-scores i{font-style:normal;font-weight:400;color:var(--text-secondary);margin-right:.15rem}'
      + '#tab-survey .sv-comment{font-size:.76rem;color:var(--text);line-height:1.5;margin-top:.25rem;white-space:pre-wrap;background:var(--bg);border-radius:6px;padding:.35rem .45rem}'
      + '#tab-survey .sv-link{display:flex;align-items:center;gap:.35rem;flex-wrap:wrap;margin-top:.35rem;font-size:.72rem}'
      + '#tab-survey .sv-link b{font-weight:700}'
      + '#tab-survey .sv-mini{font-size:.65rem;font-weight:600;font-family:inherit;padding:.2rem .4rem;border:1px solid var(--border);border-radius:999px;background:var(--bg);color:var(--text-secondary);cursor:pointer}'
      + '#tab-survey .sv-edit{margin-top:.4rem;width:100%;padding:.45rem;font-size:.74rem;font-weight:700;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--bg);color:var(--text);cursor:pointer}'
      + '#tab-survey .sv-edit.done{border-color:#cfe3d4;color:#3f6b46;background:#f5faf6}'
      + '#tab-survey .sv-empty{text-align:center;color:var(--text-secondary);padding:1.4rem .8rem;font-size:.82rem;line-height:1.6}'
      + '#tab-survey .sv-err{background:#fdf0ef;border:1px solid #f3d2cf;color:#8c3b3b;border-radius:var(--r-sm);padding:.6rem .7rem;font-size:.76rem;line-height:1.55;margin-bottom:.6rem}'
      + '#tab-survey .sv-note{background:#fdf7ec;border:1px solid #f3e0bd;color:#8a641f;border-radius:var(--r-sm);padding:.5rem .6rem;font-size:.72rem;line-height:1.5;margin-bottom:.6rem}'
      + '#tab-survey .sv-sub{font-size:.68rem;color:var(--text-secondary);margin:-.3rem 0 .55rem}'
      // 매칭 입력 모달
      + '.sv-modal-back{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9000;display:flex;align-items:flex-end;justify-content:center;padding:0}'
      + '.sv-modal{background:#fff;width:100%;max-width:460px;border-radius:14px 14px 0 0;padding:1rem 1rem calc(1rem + env(safe-area-inset-bottom));max-height:88vh;overflow-y:auto}'
      + '.sv-modal h3{font-size:.95rem;font-weight:700;margin-bottom:.15rem}'
      + '.sv-modal .sv-sub{font-size:.7rem;color:var(--text-secondary);line-height:1.5;margin-bottom:.6rem}'
      + '.sv-modal .sv-q{background:var(--bg);border-radius:8px;padding:.45rem .55rem;font-size:.74rem;color:var(--text);margin-bottom:.7rem;line-height:1.5;white-space:pre-wrap}'
      + '.sv-modal label{display:block;font-size:.72rem;font-weight:600;color:var(--text-secondary);margin-bottom:.55rem}'
      + '.sv-modal input,.sv-modal textarea{display:block;width:100%;margin-top:.22rem;padding:.5rem .55rem;font-size:.86rem;font-family:inherit;border:1px solid var(--border);border-radius:var(--r-sm);background:#fff;color:var(--text)}'
      + '.sv-modal textarea{resize:vertical;min-height:64px}'
      + '.sv-modal .sv-actions{display:flex;gap:.4rem;margin-top:.3rem}'
      + '.sv-modal .sv-actions button{flex:1;padding:.62rem;font-size:.82rem;font-weight:700;font-family:inherit;border-radius:var(--r-sm);border:1px solid var(--border);background:var(--bg);color:var(--text);cursor:pointer}'
      + '.sv-modal .sv-actions button.primary{background:var(--text);border-color:var(--text);color:#fff}'
      + '.sv-modal .sv-actions button:disabled{opacity:.6}';
    var st = document.createElement('style');
    st.id = 'svStyle';
    st.textContent = css;
    document.head.appendChild(st);
  }

  // ── 뼈대는 한 번만 만든다 (검색창·날짜 입력은 다시 그리지 않는다) ──────
  function mountShell() {
    var el = body();
    if (!el || S.mounted) return;
    el.innerHTML = ''
      + '<div class="sv-err" id="svErr" style="display:none"></div>'
      + '<div class="sv-sum" id="svStats"></div>'
      + '<div class="sv-sub" id="svSub" style="display:none"></div>'
      + '<div class="sv-note" id="svNote" style="display:none"></div>'
      + '<div class="sv-modes">'
      + '  <button type="button" class="sv-mode" data-mode="all">전체 <span data-cnt="all">0</span></button>'
      + '  <button type="button" class="sv-mode" data-mode="unmatched">미매칭 <span data-cnt="unmatched">0</span></button>'
      + '  <button type="button" class="sv-mode" data-mode="matched">매칭됨 <span data-cnt="matched">0</span></button>'
      + '</div>'
      + '<div class="sv-range">'
      + '  <input type="date" id="svFrom" aria-label="시작일">'
      + '  <span>~</span>'
      + '  <input type="date" id="svTo" aria-label="종료일">'
      + '</div>'
      + '<input type="text" class="sv-search" id="svSearch" placeholder="🔎 이름 · 차트번호로 찾기" autocomplete="off">'
      + '<div id="svList"><div class="sv-empty">불러오는 중…</div></div>';

    $('svFrom').addEventListener('change', function () { S.from = this.value; render(); });
    $('svTo').addEventListener('change', function () { S.to = this.value; render(); });

    var timer = null;
    $('svSearch').addEventListener('input', function () {
      var v = this.value;
      clearTimeout(timer);
      timer = setTimeout(function () { S.search = v; render(); }, 220);
    });

    el.addEventListener('click', function (ev) {
      var modeBtn = ev.target.closest('.sv-mode');
      if (modeBtn) { S.mode = modeBtn.getAttribute('data-mode'); render(); return; }

      var editBtn = ev.target.closest('[data-edit]');
      if (editBtn) { openEditor(editBtn.getAttribute('data-edit')); return; }

      var same = ev.target.closest('[data-same-chart]');
      if (same) {
        S.search = same.getAttribute('data-same-chart');
        S.mode = 'matched';
        $('svSearch').value = S.search;
        render();
      }
    });

    S.mounted = true;
  }

  // ── 데이터 구독 ───────────────────────────────────────────────
  function detach() {
    (S.unsub || []).forEach(function (fn) { try { fn(); } catch (e) {} });
    S.unsub = [];
  }
  window.surveyDetach = detach;

  function subscribe() {
    detach();
    S.error = '';

    var q = db.collection('surveys').orderBy('createdAt', 'desc').limit(SURVEY_LIMIT);
    S.unsub.push(q.onSnapshot(function (snap) {
      S.surveys = snap.docs.map(function (d) {
        var v = d.data() || {};
        v.id = d.id;
        return v;
      });
      S.loaded = true;
      S.error = '';
      render();
    }, function (err) {
      console.warn('[설문] surveys 구독 실패', err);
      S.error = '설문 응답을 불러오지 못했습니다. (권한 또는 연결 문제'
        + (err && err.code ? ' · ' + err.code : '') + ')';
      S.loaded = true;
      render();
    }));

    S.unsub.push(db.collection('surveyLinks').onSnapshot(function (snap) {
      var map = {};
      snap.docs.forEach(function (d) { map[d.id] = d.data() || {}; });
      S.links = map;
      render();
    }, function (err) {
      console.warn('[설문] surveyLinks 구독 실패', err);
      S.error = S.error || ('매칭 정보를 불러오지 못했습니다. '
        + (err && err.code ? '(' + err.code + ')' : ''));
      render();
    }));
  }

  window.surveyReload = function () {
    if (!body()) return;
    mountShell();
    if (!S.unsub.length) subscribe();
    render();
  };

  // ── 렌더 (통계·목록만 갱신) ────────────────────────────────────
  function counts() {
    var m = 0;
    S.surveys.forEach(function (s) { if (S.links[s.id]) m++; });
    return { matched: m, unmatched: S.surveys.length - m, all: S.surveys.length };
  }

  function statHtml() {
    var sum = L.summarize(S.surveys, { days: SUMMARY_DAYS, links: S.links });
    function fmt(v) { return v === null ? '-' : String(v); }
    return ''
      + '<div class="sv-stat"><b>' + sum.count + '</b><span>최근 ' + SUMMARY_DAYS + '일 응답</span></div>'
      + '<div class="sv-stat"><b>' + fmt(sum.avgSatisfaction) + '</b><span>관리 만족 평균</span></div>'
      + '<div class="sv-stat"><b>' + fmt(sum.avgSkill) + '</b><span>스킬 평균</span></div>'
      + '<div class="sv-stat"><b>' + (sum.yesRate === null ? '-' : sum.yesRate + '%') + '</b><span>꼭 다시 오고 싶어요</span></div>'
      + '';
  }

  function rowHtml(s) {
    var link = S.links[s.id] || null;
    var v2 = L.isVersion2(s);
    var parts = [];
    parts.push('<div class="sv-row">');
    parts.push('<div class="sv-row-top">');
    parts.push('<span class="sv-time">' + L.esc(L.stamp(s.createdAt)) + '</span>');
    parts.push(link ? '<span class="sv-badge ok">매칭됨</span>' : '<span class="sv-badge un">미매칭</span>');
    if (!v2) parts.push('<span class="sv-badge v1">이전 문항</span>');
    parts.push('</div>');

    if (v2) {
      parts.push('<div class="sv-scores">'
        + '<span><i>관리</i>' + L.esc(L.scoreText(s.satisfaction)) + '</span>'
        + '<span><i>스킬</i>' + L.esc(L.scoreText(s.skill)) + '</span>'
        + '<span><i>재방문</i>' + L.esc(L.revisitText(s.revisit)) + '</span>'
        + '</div>');
    } else {
      parts.push('<div class="sv-scores"><span><i>이전 응답</i>문항이 달라 평균에 넣지 않습니다</span></div>');
    }

    if (s.comment) {
      parts.push('<div class="sv-comment">' + L.esc(String(s.comment).slice(0, 400)) + '</div>');
    }
    if (link && (link.name || link.chartNo || link.memo)) {
      parts.push('<div class="sv-link">'
        + (link.name ? '<span>👤 <b>' + L.esc(link.name) + '</b></span>' : '')
        + (link.chartNo ? '<span>차트 <b>' + L.esc(link.chartNo) + '</b></span>' : '')
        + (link.chartNo ? '<button type="button" class="sv-mini" data-same-chart="' + L.esc(link.chartNo) + '">같은 차트번호 모아보기</button>' : '')
        + '</div>');
      if (link.memo) parts.push('<div class="sv-comment" style="background:#f7f4ef">📝 ' + L.esc(String(link.memo).slice(0, 400)) + '</div>');
    }
    parts.push('<button type="button" class="sv-edit' + (link ? ' done' : '') + '" data-edit="' + L.esc(s.id) + '">'
      + (link ? '매칭 수정' : '이름 · 차트번호 매칭하기') + '</button>');
    parts.push('</div>');
    return parts.join('');
  }

  function render() {
    if (!body()) return;
    injectStyle();
    mountShell();

    var err = $('svErr');
    if (err) {
      err.style.display = S.error ? '' : 'none';
      err.textContent = S.error || '';
    }

    var stats = $('svStats');
    if (stats) stats.innerHTML = statHtml();

    var sum = L.summarize(S.surveys, { days: SUMMARY_DAYS, links: S.links });
    var sub = $('svSub');
    if (sub) {
      if (sum.v1) {
        sub.style.display = '';
        sub.textContent = '이전 문항(3문항 이전) 응답 ' + sum.v1 + '건은 평균에서 제외했습니다.';
      } else {
        sub.style.display = 'none';
      }
    }
    var note = $('svNote');
    if (note) {
      if (sum.unmatched) {
        note.style.display = '';
        note.innerHTML = '아직 이름·차트번호를 붙이지 않은 응답이 <b>' + sum.unmatched + '건</b> 있습니다. 상담할 때 매칭해 주세요.';
      } else {
        note.style.display = 'none';
      }
    }

    var c = counts();
    document.querySelectorAll('#surveyBody .sv-mode').forEach(function (b) {
      var m = b.getAttribute('data-mode');
      b.classList.toggle('active', m === S.mode);
      var cnt = b.querySelector('[data-cnt]');
      if (cnt) cnt.textContent = String(c[m]);
    });

    var list = L.sortNewest(L.filterSurveys(S.surveys, S.links, {
      mode: S.mode, from: S.from, to: S.to, search: S.search
    }));

    var listEl = $('svList');
    if (!listEl) return;
    if (!S.loaded) {
      listEl.innerHTML = '<div class="sv-empty">불러오는 중…</div>';
    } else if (!S.surveys.length) {
      listEl.innerHTML = '<div class="sv-empty">아직 도착한 설문이 없습니다.<br>환자가 QR로 응답하면 여기로 들어옵니다.</div>';
    } else if (!list.length) {
      listEl.innerHTML = '<div class="sv-empty">조건에 맞는 응답이 없습니다.</div>';
    } else {
      listEl.innerHTML = list.map(rowHtml).join('');
    }
  }

  // ── 매칭 저장 모달 ────────────────────────────────────────────
  function openEditor(id) {
    var s = S.surveys.filter(function (x) { return x.id === id; })[0];
    if (!s) return;
    var link = S.links[id] || {};
    S.editing = id;

    var back = document.createElement('div');
    back.className = 'sv-modal-back';
    back.id = 'svModalBack';
    back.innerHTML = ''
      + '<div class="sv-modal" role="dialog" aria-modal="true" aria-labelledby="svModalTitle">'
      + '  <h3 id="svModalTitle">이름 · 차트번호 매칭</h3>'
      + '  <div class="sv-sub">원본 설문은 익명 그대로 두고, 매칭 정보만 따로 저장합니다.</div>'
      + '  <div class="sv-q">'
      + L.esc(L.stamp(s.createdAt)) + ' · '
      + (L.isVersion2(s)
        ? '관리 ' + L.esc(L.scoreText(s.satisfaction)) + ' · 스킬 ' + L.esc(L.scoreText(s.skill)) + ' · ' + L.esc(L.revisitText(s.revisit))
        : '이전 문항 응답')
      + (s.comment ? '\n“' + L.esc(String(s.comment).slice(0, 200)) + '”' : '')
      + '  </div>'
      + '  <label>환자 이름<input type="text" id="svName" value="' + L.esc(link.name || '') + '" placeholder="상담 환자 이름" autocomplete="off"></label>'
      + '  <label>차트번호<input type="text" id="svChart" value="' + L.esc(link.chartNo || '') + '" placeholder="예: 12345" inputmode="numeric" autocomplete="off"></label>'
      + '  <label>상담 메모<textarea id="svMemo" rows="3" placeholder="상담 내용·특이사항 (선택)">' + L.esc(link.memo || '') + '</textarea></label>'
      + '  <div class="sv-actions">'
      + '    <button type="button" id="svCancel">닫기</button>'
      + '    <button type="button" class="primary" id="svSave">저장</button>'
      + '  </div>'
      + '</div>';
    document.body.appendChild(back);

    $('svCancel').onclick = closeEditor;
    back.addEventListener('click', function (ev) { if (ev.target === back) closeEditor(); });
    $('svSave').onclick = saveEditor;
    setTimeout(function () { var n = $('svName'); if (n) n.focus(); }, 50);
  }

  function closeEditor() {
    var back = $('svModalBack');
    if (back) back.remove();
    S.editing = null;
  }

  async function saveEditor() {
    var id = S.editing;
    if (!id) return;
    var name = ($('svName').value || '').trim();
    var chartNo = ($('svChart').value || '').trim();
    var memo = ($('svMemo').value || '').trim();
    if (!name && !chartNo) {
      alert('이름이나 차트번호 중 하나는 적어 주세요.');
      return;
    }
    var btn = $('svSave');
    btn.disabled = true;
    btn.textContent = '저장 중…';
    try {
      var s = S.surveys.filter(function (x) { return x.id === id; })[0] || {};
      await db.collection('surveyLinks').doc(id).set({
        name: name,
        chartNo: chartNo,
        memo: memo,
        surveyCreatedAt: s.createdAt || null,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: (currentUser && (currentUser.email || currentUser.name || currentUser.id)) || ''
      }, { merge: true });
      closeEditor();
    } catch (e) {
      console.error('[설문] 매칭 저장 실패', e);
      btn.disabled = false;
      btn.textContent = '저장';
      alert('저장하지 못했습니다. ' + (e && e.code ? '(' + e.code + ')' : '잠시 후 다시 시도해 주세요.'));
    }
  }

  // ── 진입 ─────────────────────────────────────────────────────
  window.surveyInit = function () {
    injectStyle();
    mountShell();
    render();
    if (!S.unsub.length) subscribe();
  };

  window.surveyOpenMatched = function (chartNo) {
    S.search = chartNo || '';
    S.mode = 'matched';
    showTop('survey');
  };
})();
