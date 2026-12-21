/**
 * 통합앱(staff.html) 화면 안 입력창 키보드 종류 — 실제 인라인 소스를 잘라 vm 에서 실행.
 *   _uiPrompt 기본은 숫자(inputmode=decimal, 단가 보정), 수정요청 완료 처리 메모는 글자(text).
 *   허용 목록 밖의 inputMode 는 기본값으로 바뀐다(HTML 주입 방지).
 *   실행: node --test test/ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = readFileSync(path.join(ROOT, 'staff.html'), 'utf8');

function extractFunction(src, name) {
  const m = new RegExp('\\n(\\s*)((?:async\\s+)?function\\s+' + name + '\\s*\\()').exec(src);
  if (!m) throw new Error('함수를 찾지 못함: ' + name);
  const start = m.index + 1 + m[1].length;
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}
function extractConst(src, name) {
  const m = new RegExp('\\n\\s*(const\\s+' + name + '\\s*=[\\s\\S]*?;)').exec(src);
  if (!m) throw new Error('상수를 찾지 못함: ' + name);
  return m[1];
}

// 아주 작은 가짜 DOM — innerHTML 문자열을 보관하고 input/버튼만 흉내 낸다.
function makeCtx(extra = {}) {
  const dialogs = [];
  const document = {
    createElement() {
      const btn = {};
      const ov = {
        style: {}, html: '', input: null,
        set innerHTML(h) { this.html = h; this.input = /<input /.test(h) ? { value: '', focus() {}, select() {} } : null; },
        get innerHTML() { return this.html; },
        querySelector(sel) {
          if (sel === 'input') return this.input;
          const m = /data-a="(\w+)"/.exec(sel);
          if (m) return (btn[m[1]] ||= { textContent: '' });
          return null;
        },
        remove() {},
        btn,
      };
      return ov;
    },
    body: { appendChild(ov) { dialogs.push(ov); } },
  };
  const ctx = vm.createContext({ document, setTimeout: () => {}, ...extra });
  vm.runInContext([
    extractConst(SRC, '_UI_INPUT_MODES'),
    ...['_uiDialog', '_uiConfirm', '_uiPrompt'].map((n) => extractFunction(SRC, n)),
  ].join('\n'), ctx);
  return { ctx, dialogs };
}
const inputModeOf = (ov) => (/<input [^>]*inputmode="([^"]*)"/.exec(ov.html) || [])[1];

test('_uiPrompt 기본은 숫자 키패드(decimal) — 단가 보정 그대로', () => {
  const { ctx, dialogs } = makeCtx();
  ctx._uiPrompt('단가', '100');
  assert.equal(inputModeOf(dialogs[0]), 'decimal');
});

test("_uiPrompt(..., 'text') 는 글자 키보드", () => {
  const { ctx, dialogs } = makeCtx();
  ctx._uiPrompt('메모', '', 'text');
  assert.equal(inputModeOf(dialogs[0]), 'text');
});

test('허용 목록 밖 inputMode 는 decimal 로 대체(주입 방지)', () => {
  const { ctx, dialogs } = makeCtx();
  ctx._uiPrompt('x', '', '"><img src=x onerror=alert(1)>');
  assert.equal(inputModeOf(dialogs[0]), 'decimal');
  assert.ok(!/onerror/.test(dialogs[0].html));
});

test('_uiConfirm 은 입력칸 없음', () => {
  const { ctx, dialogs } = makeCtx();
  ctx._uiConfirm('확인?');
  assert.ok(!/<input/.test(dialogs[0].html));
});

test('toggleRequestDone — 처리 메모 입력칸이 inputmode=text 로 뜨고 메모가 저장된다', async () => {
  const updates = [];
  const { ctx, dialogs } = makeCtx({
    _requests: [{ id: 'r1', done: false }],
    _reqIsAdmin: () => true,
    _renderRequestViews: () => {},
    currentUser: { name: '원장' },
    db: { collection: () => ({ doc: () => ({ update: async (p) => { updates.push(p); } }) }) },
    alert: () => {},
  });
  vm.runInContext(extractFunction(SRC, 'toggleRequestDone'), ctx);
  const p = ctx.toggleRequestDone('r1');
  await new Promise((r) => setImmediate(r));
  assert.equal(dialogs.length, 1);
  assert.equal(inputModeOf(dialogs[0]), 'text');
  dialogs[0].input.value = '  처리했습니다 ';
  dialogs[0].btn.ok.onclick();
  await p;
  assert.equal(updates.length, 1);
  assert.equal(updates[0].done, true);
  assert.equal(updates[0].note, '처리했습니다');
});

test('깨진 style 셀렉터 우회 코드가 남아 있지 않다', () => {
  assert.ok(!SRC.includes('div[style*="z-index:100000"]'));
});
