/**
 * 맥 스튜디오 Chrome 제어 — 2026-12-22 스파이크(~/lumi/naver-booking-spike/2026-12-22/tools/run.py) 패턴 그대로:
 *   osascript -e 'tell application "Google Chrome" to execute (tab 1 of window 1) javascript (item 1 of argv)'
 *
 * ⚠️ 1단계 = 읽기 전용. 클릭·입력·저장 JS 는 넣지 않는다.
 *    다음 단계(실연동 1건 검증)에서 스파이크 add.py · fill.js · setall.js · save.js · edit3.py 를 옮겨 오고,
 *    반드시 Sync.canApply(...).ok 를 다시 확인한 뒤에만 부른다.
 */
import { execFile } from 'node:child_process';

export const PARTNER_SCHEDULES = (itemId) => `https://partner.booking.naver.com/bizes/597156/biz-items/${itemId}/schedules`;
const READ_ONLY_ITEMS = ['4466706', '7381072', '7033917'];

export function js(code) {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-e', 'on run argv', '-e', 'tell application "Google Chrome" to execute (tab 1 of window 1) javascript (item 1 of argv)', '-e', 'end run', code],
      { timeout: 30000 }, (err, stdout, stderr) => err ? reject(new Error((stderr || err.message).trim())) : resolve(String(stdout).trim()));
  });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** 파트너센터 상품 스케줄 화면의 '임시 운영' 목록 글자(스파이크 list.js) — 페이지 이동 + 읽기만 */
export async function readTempList(itemId) {
  if (!READ_ONLY_ITEMS.includes(String(itemId))) throw new Error('허용 상품 아님: ' + itemId);
  const url = PARTNER_SCHEDULES(itemId);
  const cur = await js('location.href');
  if (!cur.startsWith(url)) { await js(`location.href=${JSON.stringify(url)};1`); await sleep(6000); }
  const text = await js("(function(){var t=document.body.innerText;var i=t.indexOf('임시 운영');var j=t.indexOf('휴무일',i);return i<0?'':t.slice(i,j<0?undefined:j)})()");
  if (!text) throw new Error('임시 운영 목록을 못 읽음(로그인·화면 구조 확인)');
  return text;
}
