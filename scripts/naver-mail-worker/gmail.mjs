/**
 * Gmail 읽기 전용 클라이언트 — staff@lumiclinic.co.kr 전용 (2026-12-24 · docs/naver-mail-sync.md)
 *
 *  자격(택 1)
 *   A. 서비스 계정 + 도메인 전체 위임: --gmail-sa=~/lumi/secrets/gmail-staff-sa.json
 *      → JWT(sub = staff@ 고정) · scope gmail.readonly
 *   B. OAuth refresh token: macOS 키체인 항목(서비스 lumi-gmail-staff, 계정 staff@lumiclinic.co.kr)에
 *      {"client_id","client_secret","refresh_token"} JSON 을 넣어 둔다 → --gmail-keychain
 *
 *  ⛔ 다른 메일함은 읽지 않는다: 위임 대상(sub)은 코드 상수, 토큰을 받은 뒤 users/me/profile 의
 *     emailAddress 가 staff@ 가 아니면 즉시 중단. 쓰기 scope 는 요청하지 않는다(라벨·읽음 표시도 안 함).
 */
import { readFile } from 'node:fs/promises';
import { createSign } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ALLOWED_MAILBOX, SENDER } from './naver-mail-lib.mjs';

const execFileP = promisify(execFile);
export const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const KEYCHAIN_SERVICE = 'lumi-gmail-staff';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

export function buildJwt(key, now = Math.floor(Date.now() / 1000)) {
  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = { iss: key.client_email, scope: SCOPE, aud: key.token_uri || 'https://oauth2.googleapis.com/token', sub: ALLOWED_MAILBOX, iat: now, exp: now + 3600 };
  const unsigned = b64url(JSON.stringify(header)) + '.' + b64url(JSON.stringify(claim));
  const sig = createSign('RSA-SHA256').update(unsigned).sign(key.private_key);
  return unsigned + '.' + b64url(sig);
}

async function postToken(body) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('Gmail 토큰 발급 실패: ' + (j.error || r.status) + (j.error_description ? ' — ' + j.error_description : ''));
  return j.access_token;
}

export async function tokenFromServiceAccount(path) {
  const key = JSON.parse(await readFile(path, 'utf8'));
  return postToken({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: buildJwt(key) });
}

export async function tokenFromKeychain() {
  const { stdout } = await execFileP('security', ['find-generic-password', '-a', ALLOWED_MAILBOX, '-s', KEYCHAIN_SERVICE, '-w']);
  const c = JSON.parse(stdout.trim());
  if (!c.client_id || !c.client_secret || !c.refresh_token) throw new Error('키체인 항목에 client_id·client_secret·refresh_token 이 필요합니다');
  return postToken({ grant_type: 'refresh_token', client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token });
}

async function api(token, path) {
  const r = await fetch(API + path, { headers: { authorization: 'Bearer ' + token } });
  if (!r.ok) throw new Error('Gmail API ' + r.status + ' ' + path.split('?')[0]);
  return r.json();
}

/** 토큰이 staff@ 메일함인지 확인 — 아니면 예외 */
export async function assertMailbox(token) {
  const p = await api(token, '/profile');
  const addr = String(p.emailAddress || '').toLowerCase();
  if (addr !== ALLOWED_MAILBOX) throw new Error('허용되지 않은 메일함(' + (addr ? addr.replace(/^(.).*@/, '$1***@') : '?') + ') — staff@ 만 읽습니다. 중단');
  return addr;
}

export function buildQuery(days) {
  return `from:${SENDER} newer_than:${Math.max(1, Math.floor(days) || 7)}d`;
}

export async function listMessageIds(token, q, max = 100) {
  const ids = []; let pageToken = '';
  do {
    const j = await api(token, `/messages?q=${encodeURIComponent(q)}&maxResults=${Math.min(100, max)}` + (pageToken ? '&pageToken=' + pageToken : ''));
    (j.messages || []).forEach(m => ids.push({ id: m.id, threadId: m.threadId }));
    pageToken = j.nextPageToken || '';
  } while (pageToken && ids.length < max);
  return ids.slice(0, max);
}

function header(headers, name) {
  const h = (headers || []).find(x => String(x.name).toLowerCase() === name);
  return h ? h.value : '';
}
function charsetOf(part) {
  const m = /charset="?([^";]+)"?/i.exec(header(part.headers, 'content-type'));
  return m ? m[1].trim().toLowerCase() : 'utf-8';
}
function decodePart(part) {
  const data = part && part.body && part.body.data;
  if (!data) return '';
  const buf = Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  try { return new TextDecoder(charsetOf(part)).decode(buf); } catch { return buf.toString('utf8'); }
}
/** Gmail format=full 메시지 → {messageId, threadId, internalDate, date, subject, from, to, text, html} */
export function flattenMessage(msg) {
  const out = { text: '', html: '' };
  (function walk(p) {
    if (!p) return;
    const mt = String(p.mimeType || '').toLowerCase();
    if (mt === 'text/plain' && !out.text) out.text = decodePart(p);
    else if (mt === 'text/html' && !out.html) out.html = decodePart(p);
    (p.parts || []).forEach(walk);
  })(msg.payload);
  const hs = msg.payload && msg.payload.headers;
  const internal = Number(msg.internalDate) || 0;
  return {
    messageId: msg.id, threadId: msg.threadId, internalDate: internal,
    date: internal ? new Date(internal).toISOString() : '',
    subject: header(hs, 'subject'), from: header(hs, 'from'), to: header(hs, 'to'),
    labelIds: msg.labelIds || [], text: out.text, html: out.html
  };
}

export async function getMessage(token, id) {
  return flattenMessage(await api(token, `/messages/${encodeURIComponent(id)}?format=full`));
}

/** 스팸함에 같은 발신자 메일이 있는지(개수만) — 필터 점검용 */
export async function countSpam(token, days) {
  const j = await api(token, `/messages?q=${encodeURIComponent('in:spam ' + buildQuery(days))}&maxResults=10`);
  return (j.messages || []).length;
}
