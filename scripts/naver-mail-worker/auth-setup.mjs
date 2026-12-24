#!/usr/bin/env node
/**
 * 자격 B 1회 설정 — staff@lumiclinic.co.kr 로 Gmail 읽기(gmail.readonly) 동의 → refresh token 을 macOS 키체인에 저장.
 *   node auth-setup.mjs --client=~/lumi/secrets/gmail-oauth-client.json
 *   (client JSON = Google Cloud 콘솔 › API 및 서비스 › 사용자 인증 정보 › OAuth 클라이언트 ID '데스크톱 앱' 다운로드 파일)
 *
 *  · 브라우저에서 반드시 staff@ 로 로그인한다. 다른 계정으로 동의하면 저장하지 않고 중단한다.
 *  · 토큰은 키체인(서비스 lumi-gmail-staff · 계정 staff@lumiclinic.co.kr)에만 둔다. 파일·git·로그에 남기지 않는다.
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { SCOPE, KEYCHAIN_SERVICE, assertMailbox } from './gmail.mjs';
import { ALLOWED_MAILBOX } from './naver-mail-lib.mjs';

const execFileP = promisify(execFile);
const arg = process.argv.find(s => s.startsWith('--client='));
if (!arg) { console.log('사용법: node auth-setup.mjs --client=<OAuth 데스크톱 클라이언트 JSON>'); process.exit(1); }
const raw = JSON.parse(await readFile(arg.slice(9).replace(/^~(?=\/)/, os.homedir()), 'utf8'));
const c = raw.installed || raw.web || raw;
const state = randomBytes(16).toString('hex');

const server = http.createServer();
await new Promise(r => server.listen(0, '127.0.0.1', r));
const redirect = `http://127.0.0.1:${server.address().port}/cb`;
const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: c.client_id, redirect_uri: redirect, response_type: 'code', scope: SCOPE,
  access_type: 'offline', prompt: 'consent', login_hint: ALLOWED_MAILBOX, state
});
console.log('\n브라우저에서 staff@lumiclinic.co.kr 로 로그인해 동의하세요:\n' + url + '\n');
execFile('open', [url], () => {});

const code = await new Promise((resolve, reject) => {
  server.on('request', (req, res) => {
    const u = new URL(req.url, redirect);
    if (u.pathname !== '/cb') { res.end(); return; }
    res.end('완료 — 이 창을 닫고 터미널을 확인하세요.');
    server.close();
    if (u.searchParams.get('state') !== state) reject(new Error('state 불일치'));
    else if (!u.searchParams.get('code')) reject(new Error(u.searchParams.get('error') || '코드 없음'));
    else resolve(u.searchParams.get('code'));
  });
});

const r = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ code, client_id: c.client_id, client_secret: c.client_secret, redirect_uri: redirect, grant_type: 'authorization_code' })
});
const j = await r.json();
if (!j.refresh_token) throw new Error('refresh token 없음: ' + (j.error || r.status));
await assertMailbox(j.access_token);   // staff@ 가 아니면 여기서 중단(저장 안 함)
await execFileP('security', ['add-generic-password', '-U', '-a', ALLOWED_MAILBOX, '-s', KEYCHAIN_SERVICE,
  '-w', JSON.stringify({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: j.refresh_token })]);
console.log('✅ 키체인 저장 완료 (서비스 ' + KEYCHAIN_SERVICE + ' · 계정 ' + ALLOWED_MAILBOX + '). 확인: node worker.mjs --gmail-keychain --show-parse');
