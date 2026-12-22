// 📢 공지 직원 @멘션 — 순수 로직 (화면·DB 없음) · window.NoticeLib (2026-12-22)
//  · 디렉터리: employees 재직자(+ bizAdmins/adminHigh 이메일 → employees 에서 이름 보완) → [{key, name, role}]
//    key = 소문자 이메일, 이메일이 없으면 employees 문서 id. notices.mentions[] 에 이 key 만 저장한다.
//  · 토큰: '@' 앞이 문자열 시작·공백·문장부호일 때만, 뒤에 아는 직원 이름이 그대로 이어질 때만(가장 긴 이름 우선).
//    a@b.com · x@y · 모르는 이름(@아야노 — 디렉터리에 없을 때)은 일반 텍스트.
//  · 12/22 공백 이름 지원(KIMURA AYANO): 이름 안 연속 공백은 1칸으로 정리해 그대로 쓴다. '@KIMURA AYANO' = 토큰 1개.
//    자동완성은 디렉터리를 넘겨 주면 공백을 이어 친 검색어(@KIMURA A)도 어떤 이름의 앞부분일 때만 유지한다.
(function (root) {
  'use strict';

  const WORD_RE = /[0-9A-Za-z_\u00C0-\u024F\u1100-\u11FF\u3130-\u318F\uAC00-\uD7A3\u3040-\u30FF\u4E00-\u9FFF]/;
  const AC_MAX_QUERY = 8;        // 공백 없는 검색어 최대 길이(예전과 같음)
  const AC_MAX_SPACED = 40;      // 공백 포함 이름 검색어 최대 길이

  function isBoundary(text, i) {
    if (i <= 0) return true;
    return !WORD_RE.test(text[i - 1]) && text[i - 1] !== '@';
  }

  function cleanName(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }

  function buildDirectory(employees, adminEmails) {
    const list = Array.isArray(employees) ? employees : [];
    const out = [];
    const seen = new Set();
    const push = (e) => {
      const name = cleanName(e && e.name);
      if (!name) return;
      const email = String((e && e.email) || '').trim().toLowerCase();
      const key = email || String((e && e.id) || '');
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push({ key, name, role: String((e && e.role) || ''), email, id: String((e && e.id) || '') });
    };
    list.forEach((e) => {
      if (!e || e.isTestAccount) return;
      if (e.status && e.status !== 'active') return;
      push(e);
    });
    (Array.isArray(adminEmails) ? adminEmails : []).forEach((m) => {
      const em = String(m || '').trim().toLowerCase();
      if (!em || seen.has(em)) return;
      const emp = list.find((e) => e && !e.isTestAccount && String(e.email || '').trim().toLowerCase() === em);
      if (emp) push(emp);   // 이메일만 있고 이름을 모르는 관리자는 칩으로 만들 수 없다
    });
    out.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    return out;
  }

  function namesOf(directory) {
    const s = new Set();
    (Array.isArray(directory) ? directory : []).forEach((d) => { const n = cleanName(d && (d.name != null ? d.name : d)); if (n) s.add(n); });
    return Array.from(s).sort((a, b) => b.length - a.length);
  }

  // text → [{t:'text', s} | {t:'mention', s:'@이름', name}]
  function tokenize(text, names) {
    const str = String(text == null ? '' : text);
    const ns = (Array.isArray(names) ? names : []).map(cleanName).filter(Boolean).sort((a, b) => b.length - a.length);
    const segs = [];
    let buf = '';
    let i = 0;
    while (i < str.length) {
      if (str[i] === '@' && ns.length && isBoundary(str, i)) {
        const hit = ns.find((n) => str.startsWith(n, i + 1));
        if (hit) {
          if (buf) { segs.push({ t: 'text', s: buf }); buf = ''; }
          segs.push({ t: 'mention', s: '@' + hit, name: hit });
          i += 1 + hit.length;
          continue;
        }
      }
      buf += str[i];
      i += 1;
    }
    if (buf) segs.push({ t: 'text', s: buf });
    return segs;
  }

  function defaultEsc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // 본문 HTML — 텍스트 조각은 전부 esc, 배지 안 이름도 esc. 원문을 그대로 붙이는 경로 없음.
  function bodyHtml(text, names, esc, opts) {
    const e = typeof esc === 'function' ? esc : defaultEsc;
    const cls = 'notice-mention' + (opts && opts.done ? ' is-done' : '');
    return tokenize(text, names).map((sg) => (sg.t === 'mention'
      ? '<span class="' + cls + '">@' + e(sg.name) + '</span>'
      : e(sg.s))).join('');
  }

  function mentionedNames(text, names) {
    const out = [];
    tokenize(text, names).forEach((sg) => { if (sg.t === 'mention' && !out.includes(sg.name)) out.push(sg.name); });
    return out;
  }

  // 저장용 mentions — 본문에 실제로 남은 @이름 기준으로 다시 계산 (중복 제거)
  function computeMentions(text, directory) {
    const dir = Array.isArray(directory) ? directory : [];
    const hit = mentionedNames(text, namesOf(dir));
    const keys = [];
    hit.forEach((nm) => { dir.filter((d) => d.name === nm).forEach((d) => { if (!keys.includes(d.key)) keys.push(d.key); }); });
    return keys;
  }

  function mentionsOf(n) { return (n && Array.isArray(n.mentions)) ? n.mentions.map((x) => String(x)) : []; }

  // me = {email, id, name, shared}
  function isMentionedTo(n, me) {
    if (!n || !me || me.shared) return false;
    const email = String(me.email || '').trim().toLowerCase();
    const id = String(me.id || '');
    const ms = mentionsOf(n);
    if (email && ms.some((m) => m.toLowerCase() === email)) return true;
    if (id && ms.includes(id)) return true;
    const name = cleanName(me.name);
    if (name) return mentionedNames(n.text, [name]).length > 0;
    return false;
  }

  function countMyOpenMentions(notices, me) {
    return (Array.isArray(notices) ? notices : []).filter((n) => n && !n.done && isMentionedTo(n, me)).length;
  }

  // 커서 위치에 '@이름 ' 삽입 (앞 글자가 붙어 있으면 공백 하나 먼저)
  function insertMention(text, cursor, name) {
    const str = String(text == null ? '' : text);
    const c = (typeof cursor === 'number' && cursor >= 0 && cursor <= str.length) ? cursor : str.length;
    const before = str.slice(0, c);
    const after = str.slice(c);
    const lead = (before && !/\s$/.test(before)) ? ' ' : '';
    const ins = lead + '@' + cleanName(name) + ' ';
    const tail = after.replace(/^ /, '');
    return { text: before + ins + tail, cursor: before.length + ins.length };
  }

  // 본문에서 '@이름' 토큰(경계 규칙 동일) + 뒤 공백 1칸 제거
  function removeMention(text, name, names) {
    const nm = cleanName(name);
    const all = namesOf((Array.isArray(names) ? names : []).concat([nm]));
    let out = '';
    tokenize(text, all).forEach((sg, idx, arr) => {
      if (sg.t === 'mention' && sg.name === nm) {
        const next = arr[idx + 1];
        if (next && next.t === 'text') next.s = next.s.replace(/^ /, '');
        return;
      }
      out += sg.s;
    });
    return out;
  }

  // 자동완성: 커서 앞의 '@검색어' (경계 규칙 동일) → {start, query} | null
  //  · 공백 없는 검색어 0~8자(예전과 같음)
  //  · 공백이 낀 검색어(@KIMURA A)는 directory(또는 이름 배열)를 넘겼을 때만, 어떤 이름의 앞부분과 같을 때(대소문자 무시)만 유지
  function autocompleteQuery(text, cursor, directory) {
    const str = String(text == null ? '' : text);
    const c = (typeof cursor === 'number') ? cursor : str.length;
    const before = str.slice(0, c);
    const at = before.lastIndexOf('@');
    if (at < 0 || !isBoundary(str, at)) return null;
    const q = before.slice(at + 1);
    if (/[@\n\r\t]/.test(q)) return null;
    if (!/\s/.test(q)) return q.length > AC_MAX_QUERY ? null : { start: at, query: q };
    if (!Array.isArray(directory) || q.length > AC_MAX_SPACED || /^\s/.test(q)) return null;
    const ql = q.replace(/\s+/g, ' ').toLowerCase();
    const ok = namesOf(directory).some((n) => n.indexOf(' ') >= 0 && n.toLowerCase().startsWith(ql));
    return ok ? { start: at, query: q } : null;
  }

  function filterCandidates(directory, query, limit) {
    const q = cleanName(query).toLowerCase();
    const max = limit || 8;
    const dir = Array.isArray(directory) ? directory : [];
    const hits = dir.filter((d) => !q || d.name.toLowerCase().includes(q));
    hits.sort((a, b) => (a.name.toLowerCase().startsWith(q) ? 0 : 1) - (b.name.toLowerCase().startsWith(q) ? 0 : 1));
    return hits.slice(0, max);
  }

  function applyCandidate(text, start, cursor, name) {
    const str = String(text == null ? '' : text);
    const before = str.slice(0, start);
    const after = str.slice(cursor).replace(/^ /, '');
    const ins = '@' + cleanName(name) + ' ';
    return { text: before + ins + after, cursor: before.length + ins.length };
  }

  const api = {
    buildDirectory, namesOf, tokenize, bodyHtml, mentionedNames, computeMentions, mentionsOf,
    isMentionedTo, countMyOpenMentions, insertMention, removeMention, autocompleteQuery,
    filterCandidates, applyCandidate, isBoundary,
  };
  root.NoticeLib = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
