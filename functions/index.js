/**
 * Cloud Functions for lumiclinic-c1a95
 *
 * resetUserPassword (HTTPS Callable):
 *   - 호출자가 settings/bizAdmins.emails 화이트리스트의 비즈관리자인지 검증
 *   - 대상 이메일의 Firebase Auth 비밀번호를 새 값으로 설정
 *   - employees doc(같은 이메일)에 mustChangePassword:true 플래그 설정 →
 *     직원이 임시 비번으로 첫 로그인 시 본인이 직접 새 비번 설정 강제
 */
const {onCall, onRequest, HttpsError} = require('firebase-functions/v2/https');
const {onSchedule} = require('firebase-functions/v2/scheduler');
const {onDocumentWritten} = require('firebase-functions/v2/firestore');
const {logger} = require('firebase-functions');
const admin = require('firebase-admin');

admin.initializeApp();

exports.resetUserPassword = onCall(
  {region: 'asia-northeast3', cors: true},
  async (request) => {
    // 1) 인증 체크
    if (!request.auth) {
      throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
    }
    const callerEmail = String(request.auth.token.email || '').toLowerCase();
    if (!callerEmail) {
      throw new HttpsError('permission-denied', '이메일이 확인되지 않습니다.');
    }

    // 2) 비즈관리자 화이트리스트 확인
    const adminsDoc = await admin.firestore().collection('settings').doc('bizAdmins').get();
    const allowed = (adminsDoc.exists && Array.isArray(adminsDoc.data().emails))
      ? adminsDoc.data().emails.map((e) => String(e).toLowerCase())
      : [];
    if (!allowed.includes(callerEmail)) {
      logger.warn(`Unauthorized password reset attempt by ${callerEmail}`);
      throw new HttpsError('permission-denied', '경영관리자 권한이 없습니다.');
    }

    // 3) 입력 검증
    const targetEmail = String((request.data && request.data.email) || '').trim().toLowerCase();
    const newPassword = String((request.data && request.data.newPassword) || '');
    if (!targetEmail) {
      throw new HttpsError('invalid-argument', '대상 이메일이 필요합니다.');
    }
    if (newPassword.length < 6) {
      throw new HttpsError('invalid-argument', '비밀번호는 6자 이상이어야 합니다.');
    }

    // 4) 자기 자신은 거부 (본인 비번은 staff 앱/Firebase Auth로 직접 변경)
    if (targetEmail === callerEmail) {
      throw new HttpsError('failed-precondition', '본인 비밀번호는 이 기능으로 변경할 수 없습니다.');
    }

    // 5) 사용자 조회 + 비밀번호 갱신 (없으면 옵션에 따라 생성)
    const createIfMissing = !!(request.data && request.data.createIfMissing);
    const addToStaffWhitelist = !!(request.data && request.data.addToStaffWhitelist);
    let user;
    let created = false;
    try {
      user = await admin.auth().getUserByEmail(targetEmail);
    } catch (e) {
      if (createIfMissing) {
        try {
          user = await admin.auth().createUser({email: targetEmail, password: newPassword});
          created = true;
          logger.info(`New user created by ${callerEmail}: ${targetEmail} (uid=${user.uid})`);
        } catch (ce) {
          logger.error('createUser failed:', ce);
          throw new HttpsError('internal', '계정 생성 실패: ' + (ce.message || ce.code || String(ce)));
        }
      } else {
        logger.warn(`User not found for password reset: ${targetEmail}`, e);
        throw new HttpsError('not-found', `Firebase Auth에 ${targetEmail} 사용자가 없습니다.`);
      }
    }
    if (!created) {
      await admin.auth().updateUser(user.uid, {password: newPassword});
    }

    // 5-1) 공용 staff 화이트리스트에 추가 (신규 계정 등록 시)
    let whitelistAdded = false;
    if (addToStaffWhitelist) {
      try {
        const staffDoc = await admin.firestore().collection('settings').doc('staff').get();
        const cur = (staffDoc.exists && Array.isArray(staffDoc.data().emails))
          ? staffDoc.data().emails.slice() : [];
        const lower = cur.map((e) => String(e).toLowerCase());
        if (!lower.includes(targetEmail)) {
          cur.push(targetEmail);
          await admin.firestore().collection('settings').doc('staff')
            .set({emails: cur}, {merge: true});
          whitelistAdded = true;
        }
      } catch (we) {
        logger.warn('whitelist add failed:', we);
      }
    }

    // 6) employees doc에 mustChangePassword:true 플래그 설정
    let flagSet = false;
    try {
      const empSnap = await admin.firestore()
        .collection('employees')
        .where('email', '==', targetEmail)
        .limit(1)
        .get();
      if (!empSnap.empty) {
        await empSnap.docs[0].ref.update({mustChangePassword: true});
        flagSet = true;
      }
    } catch (e) {
      logger.warn(`mustChangePassword flag set failed for ${targetEmail}`, e);
    }

    logger.info(`Password reset by ${callerEmail} for ${targetEmail} (uid=${user.uid}, created=${created}, whitelistAdded=${whitelistAdded})`);
    return {success: true, email: targetEmail, uid: user.uid, mustChangePasswordSet: flagSet, created, whitelistAdded};
  }
);

/**
 * updateUserEmail (HTTPS Callable):
 *   직원의 로그인 이메일(Firebase Auth email)을 변경한다.
 *   예) lee@lumi.local → kilno2@naver.com (본인 실제 이메일로 로그인)
 *   - 호출자가 settings/bizAdmins 화이트리스트의 관리자인지 검증
 *   - Auth 사용자 email 변경 (비밀번호는 그대로 유지)
 *   - settings/employees(개인) · settings/staff(공용) 화이트리스트 갱신
 *   - employees 문서(email==old)의 email 필드 갱신
 *   - payslips 문서(authEmail==old)의 authEmail 갱신 → 본인 급여명세서 조회 유지
 */
exports.updateUserEmail = onCall(
  {region: 'asia-northeast3', cors: true},
  async (request) => {
    if (!request.auth) {
      throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
    }
    const callerEmail = String(request.auth.token.email || '').toLowerCase();
    if (!callerEmail) {
      throw new HttpsError('permission-denied', '이메일이 확인되지 않습니다.');
    }
    const adminsDoc = await admin.firestore().collection('settings').doc('bizAdmins').get();
    const allowed = (adminsDoc.exists && Array.isArray(adminsDoc.data().emails))
      ? adminsDoc.data().emails.map((e) => String(e).toLowerCase())
      : [];
    if (!allowed.includes(callerEmail)) {
      logger.warn(`Unauthorized email change attempt by ${callerEmail}`);
      throw new HttpsError('permission-denied', '경영관리자 권한이 없습니다.');
    }

    const oldEmail = String((request.data && request.data.oldEmail) || '').trim().toLowerCase();
    const newEmail = String((request.data && request.data.newEmail) || '').trim().toLowerCase();
    if (!oldEmail || !newEmail) {
      throw new HttpsError('invalid-argument', '기존/신규 이메일이 모두 필요합니다.');
    }
    if (oldEmail === newEmail) {
      throw new HttpsError('failed-precondition', '기존 이메일과 신규 이메일이 동일합니다.');
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(newEmail)) {
      throw new HttpsError('invalid-argument', '신규 이메일 형식이 올바르지 않습니다.');
    }

    // 신규 이메일이 이미 다른 Auth 계정에서 사용 중이면 거부
    try {
      const existing = await admin.auth().getUserByEmail(newEmail);
      if (existing) {
        throw new HttpsError('already-exists', `${newEmail} 은 이미 사용 중인 계정입니다.`);
      }
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      // auth/user-not-found → 사용 가능. 그 외는 통과시키되 아래 update에서 처리.
    }

    // 대상 Auth 계정 조회 + 이메일 변경
    let user;
    try {
      user = await admin.auth().getUserByEmail(oldEmail);
    } catch (e) {
      throw new HttpsError('not-found', `Firebase Auth에 ${oldEmail} 계정이 없습니다.`);
    }
    try {
      await admin.auth().updateUser(user.uid, {email: newEmail});
    } catch (e) {
      logger.error('updateUser email failed:', e);
      throw new HttpsError('internal', '이메일 변경 실패: ' + (e.message || e.code || String(e)));
    }

    const dbx = admin.firestore();
    const FieldValue = admin.firestore.FieldValue;

    // 화이트리스트 갱신 (개인/공용 모두: old 제거, new 추가)
    for (const docId of ['employees', 'staff']) {
      try {
        await dbx.collection('settings').doc(docId).set(
          {emails: FieldValue.arrayRemove(oldEmail)}, {merge: true});
        // 기존에 old가 있었던 화이트리스트에만 new 추가 (개인계정이면 employees에)
      } catch (we) {
        logger.warn(`whitelist ${docId} arrayRemove failed:`, we);
      }
    }
    // 개인계정 화이트리스트에 new 추가
    try {
      await dbx.collection('settings').doc('employees').set(
        {emails: FieldValue.arrayUnion(newEmail)}, {merge: true});
    } catch (we) {
      logger.warn('whitelist employees arrayUnion failed:', we);
    }

    // employees 문서 email 필드 갱신 (old로 등록된 모든 문서)
    let empUpdated = 0;
    try {
      const empSnap = await dbx.collection('employees').where('email', '==', oldEmail).get();
      const batch = dbx.batch();
      empSnap.forEach((d) => {
        batch.update(d.ref, {email: newEmail});
        empUpdated++;
      });
      if (empUpdated > 0) await batch.commit();
    } catch (e) {
      logger.warn('employees email update failed:', e);
    }

    // payslips 문서 authEmail 갱신 (본인 급여명세서 조회 규칙 유지)
    let payslipUpdated = 0;
    try {
      const psSnap = await dbx.collection('payslips').where('authEmail', '==', oldEmail).get();
      const batch = dbx.batch();
      psSnap.forEach((d) => {
        batch.update(d.ref, {authEmail: newEmail});
        payslipUpdated++;
      });
      if (payslipUpdated > 0) await batch.commit();
    } catch (e) {
      logger.warn('payslips authEmail update failed:', e);
    }

    logger.info(`Email changed by ${callerEmail}: ${oldEmail} → ${newEmail} (uid=${user.uid}, emp=${empUpdated}, payslip=${payslipUpdated})`);
    return {success: true, oldEmail, newEmail, uid: user.uid, empUpdated, payslipUpdated};
  }
);

// ================================================================
//  💬 고객 채팅 웹훅 (카카오 상담톡 · 네이버 톡톡)
//   · 실제 페이로드 구조는 심사 통과 후 각 플랫폼 문서로 확정
//   · 아래는 예상 필드 기준 스텁 — 심사 통과 시 필드 매핑만 조정
// ================================================================

// 스레드 찾거나 생성
async function _findOrCreateThread(provider, externalId, displayName, text) {
  const q = await admin.firestore().collection('chatThreads')
    .where('provider', '==', provider)
    .where('externalThreadId', '==', externalId).limit(1).get();
  const now = new Date().toISOString();
  if (!q.empty) {
    const ref = q.docs[0].ref;
    await ref.update({
      unreadCount: admin.firestore.FieldValue.increment(1),
      lastMessageAt: now,
      lastMessagePreview: String(text || '').slice(0, 60),
      updatedAt: now,
    });
    return ref;
  }
  const ref = admin.firestore().collection('chatThreads').doc();
  await ref.set({
    provider,
    externalThreadId: externalId,
    displayName: displayName || externalId,
    status: 'active',
    unreadCount: 1,
    lastMessageAt: now,
    lastMessagePreview: String(text || '').slice(0, 60),
    createdAt: now,
  });
  return ref;
}

// 카카오 상담톡 웹훅
// 실제 payload 예시(심사 통과 시 확정): { user_key, content, message_id, user_name, ... }
exports.webhookKakao = onRequest(
  {region: 'asia-northeast3', cors: false},
  async (req, res) => {
    try {
      // TODO: 서명 검증 — 심사 통과 후 카카오 시크릿으로 HMAC 확인
      // const signature = req.headers['x-kakao-signature'];
      // if (!_verifyKakaoSig(req.rawBody, signature)) return res.status(401).send('bad sig');

      const body = req.body || {};
      const externalId = body.user_key || body.userId || body.senderId;
      const text = body.content || body.text || body.message;
      if (!externalId || !text) {
        logger.warn('Kakao webhook missing fields', body);
        return res.status(400).send('missing fields');
      }
      const ref = await _findOrCreateThread('kakao', externalId, body.user_name || body.senderName, text);
      await ref.collection('messages').add({
        direction: 'in',
        text: String(text),
        externalMsgId: body.message_id || null,
        createdAt: new Date().toISOString(),
      });
      // TODO: 자동응답 (오프타임) — settings/chatConfig 참고
      res.status(200).send('ok');
    } catch (e) {
      logger.error('webhookKakao error', e);
      res.status(500).send('error');
    }
  }
);

// 네이버 톡톡 웹훅
// 실제 payload 예시(심사 통과 시 확정): { event, user, textContent, ... }
exports.webhookNaver = onRequest(
  {region: 'asia-northeast3', cors: false},
  async (req, res) => {
    try {
      const body = req.body || {};
      // 네이버는 event 종류가 여러가지 — send 만 처리
      if (body.event && body.event !== 'send') {
        return res.status(200).send('ignored');
      }
      const externalId = body.user || body.userId;
      const text = (body.textContent && body.textContent.text) || body.text || body.message;
      if (!externalId || !text) {
        logger.warn('Naver webhook missing fields', body);
        return res.status(400).send('missing fields');
      }
      const ref = await _findOrCreateThread('naver', externalId, body.userName || externalId, text);
      await ref.collection('messages').add({
        direction: 'in',
        text: String(text),
        externalMsgId: body.messageId || null,
        createdAt: new Date().toISOString(),
      });
      res.status(200).send('ok');
    } catch (e) {
      logger.error('webhookNaver error', e);
      res.status(500).send('error');
    }
  }
);

// 스태프 답변 전송 (통합앱 → 카카오/네이버)
exports.sendChatReply = onCall(
  {region: 'asia-northeast3', cors: true},
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', '로그인 필요');
    const {threadId, text} = request.data || {};
    if (!threadId || !text) throw new HttpsError('invalid-argument', 'threadId·text 필요');

    const doc = await admin.firestore().collection('chatThreads').doc(threadId).get();
    if (!doc.exists) throw new HttpsError('not-found', '스레드 없음');
    const thread = doc.data();

    // TODO: 심사 통과 후 실제 API 호출로 대체
    // if (thread.provider === 'kakao') { await _kakaoSendReply(thread.externalThreadId, text); }
    // else if (thread.provider === 'naver') { await _naverSendReply(thread.externalThreadId, text); }
    // else { logger.info('mock provider — skip real send'); }

    logger.info(`sendChatReply stub: provider=${thread.provider} thread=${threadId} text.len=${text.length}`);
    return {ok: true, provider: thread.provider, sent: false, stub: true};
  }
);

// ================================================================
//  📊 Google Drive 매출 파일 자동 파싱
//   · Service Account (secrets: DRIVE_SERVICE_KEY) 로 인증
//   · 폴더 내 '오더판매내역및환자내역_YYYYMM.xlsx' 파일 목록/파싱
//   · 파싱 결과 → Firestore revenue/{YYYY-MM} 저장
// ================================================================
const {defineSecret} = require('firebase-functions/params');
const DRIVE_SERVICE_KEY = defineSecret('DRIVE_SERVICE_KEY');
const REVENUE_FOLDER_ID = '1BLzrDhy8mvWUa27RsKlwhYV9sOYhG5iI';

async function _getDriveClient() {
  const {google} = require('googleapis');
  const raw = process.env.DRIVE_SERVICE_KEY;
  if (!raw) throw new HttpsError('failed-precondition', 'DRIVE_SERVICE_KEY 시크릿 미설정');
  let key;
  try { key = JSON.parse(raw); }
  catch (e) { throw new HttpsError('failed-precondition', 'DRIVE_SERVICE_KEY JSON 파싱 실패'); }
  const auth = new google.auth.JWT({
    email: key.client_email,
    key: key.private_key,
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  });
  await auth.authorize();
  return google.drive({version: 'v3', auth});
}

async function _checkAdminHigh(email) {
  const e = String(email || '').toLowerCase();
  if (!e) return false;
  try {
    const doc = await admin.firestore().collection('settings').doc('adminHigh').get();
    const list = (doc.exists && Array.isArray(doc.data().emails))
      ? doc.data().emails.map(x => String(x).toLowerCase()) : [];
    return list.includes(e);
  } catch (_) { return false; }
}

// 폴더 파일 목록 (오더판매내역및환자내역_YYYYMM.xlsx)
exports.listRevenueFiles = onCall(
  {region: 'asia-northeast3', cors: true, secrets: [DRIVE_SERVICE_KEY]},
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', '로그인 필요');
    const email = String(request.auth.token.email || '').toLowerCase();
    if (!(await _checkAdminHigh(email))) {
      throw new HttpsError('permission-denied', '대표원장 권한 필요');
    }
    const drive = await _getDriveClient();
    const res = await drive.files.list({
      q: `'${REVENUE_FOLDER_ID}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`,
      fields: 'files(id,name,modifiedTime,size,mimeType)',
      pageSize: 100,
      orderBy: 'name desc',
    });
    const files = (res.data.files || []).map(f => {
      const m = String(f.name || '').match(/오더판매내역및환자내역_(\d{6})\.xlsx/);
      return {
        id: f.id,
        name: f.name,
        modifiedTime: f.modifiedTime,
        size: Number(f.size || 0),
        ym: m ? `${m[1].slice(0,4)}-${m[1].slice(4,6)}` : null,
      };
    }).filter(f => f.ym);
    return {files};
  }
);

// 특정 파일 다운로드 + 파싱 + Firestore 저장
exports.parseRevenueFile = onCall(
  {region: 'asia-northeast3', cors: true, timeoutSeconds: 300, memory: '1GiB', secrets: [DRIVE_SERVICE_KEY]},
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', '로그인 필요');
    const email = String(request.auth.token.email || '').toLowerCase();
    if (!(await _checkAdminHigh(email))) {
      throw new HttpsError('permission-denied', '대표원장 권한 필요');
    }
    const {fileId, ym} = request.data || {};
    if (!fileId || !ym) throw new HttpsError('invalid-argument', 'fileId·ym 필요');

    // Drive 파일 다운로드 (버퍼)
    const drive = await _getDriveClient();
    const fileRes = await drive.files.get(
      {fileId, alt: 'media'},
      {responseType: 'arraybuffer'}
    );
    const buffer = Buffer.from(fileRes.data);

    // xlsx 파싱
    const XLSX = require('xlsx');
    const wb = XLSX.read(buffer, {type: 'buffer'});
    const sheetName = wb.SheetNames.find(n => n.includes('오더별환자')) || wb.SheetNames[1] || wb.SheetNames[0];
    const sheet = wb.Sheets[sheetName];
    // 2행이 헤더, 3행부터 데이터
    const rows = XLSX.utils.sheet_to_json(sheet, {header: 1, range: 1, defval: ''});
    if (!rows || rows.length < 2) {
      throw new HttpsError('failed-precondition', '시트에서 데이터를 찾지 못했습니다.');
    }
    const header = rows[0];
    const colIdx = (label) => header.findIndex(h => String(h || '').trim() === label);
    const COL = {
      chartNo: colIdx('차트번호'),
      name: colIdx('이름'),
      doctor: colIdx('진료의명'),
      staff: colIdx('담당직원'),
      code: colIdx('코드'),
      orderName: colIdx('오더명'),
      amount: colIdx('금액'),
      nationality: colIdx('국적'),
      vat: colIdx('부가세'),
      division: colIdx('구분'),
    };
    if (COL.amount < 0) throw new HttpsError('failed-precondition', "'금액' 컬럼 미발견");

    // 데이터 행 (마지막 '합계' 행 제외)
    const dataRows = [];
    let totalFromSum = 0;
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const chartVal = String(r[COL.chartNo] || '').trim();
      const first = String(r[0] || '').trim();
      if (String(r[COL.name] || '').includes('합') || first === '합계') {
        totalFromSum = Number(r[COL.amount]) || 0;
        continue;
      }
      if (!chartVal && !r[COL.name]) continue;
      dataRows.push(r);
    }

    // 집계 — admin(revenue.js) 스키마 그대로
    let totalRevenue = 0;
    let totalJapan = 0;
    let totalNonInsurance = 0;
    let transactions = 0;
    const patientsSet = new Set();
    const nonInsurancePatientsSet = new Set();
    const japanPatientsSet = new Set();
    const doctorSales = {};       // {name: {count, amount, patients:Set}}
    const staffSales = {};        // {name: {count, amount, patients:Set, niAmount, niPatients:Set}}
    const japanStaffSales = {};   // {name: {amount}} — patients 는 나중에 총 일본인 방문객으로 채움
    const treatmentCounts = {};   // {orderName: count}
    const codeSales = {};         // {code: {amount, count}} — 대분류 매핑 원천 (통합앱 신규)

    for (const r of dataRows) {
      const amt = Number(r[COL.amount]) || 0;
      // 0 이하 스킵 (admin 과 동일). 여기서 걸리는 건 거의 전부 0원 행이다 —
      // 2026-09 파일 기준 데이터 2,460행 중 금액 0 이 1,278행(0원 투약 항목 등),
      // 음수는 0행이었다.
      // ⚠️ 이 엑셀에는 환불이 들어 있지 않다. 음수 행도, 구분 칸의 취소·반품 표시도,
      //    오더명의 '환불' 문구도 없다(2026-09 전수 확인). 그래서 여기서 나오는
      //    총매출은 늘 "환불 전 발생매출" 이다. 환불을 반영한 숫자가 필요하면
      //    💵 매출 결산(dailySales)의 수납 합계를 써야 한다 — 이 파서를 고쳐서
      //    얻을 수 있는 값이 아니다.
      if (amt <= 0) continue;

      totalRevenue += amt;
      transactions++;

      const staff = String(r[COL.staff] || '').trim();
      const doctor = String(r[COL.doctor] || '').trim();
      const nation = String(r[COL.nationality] || '').trim();
      const chart = String(r[COL.chartNo] || '').trim();
      const code = String(r[COL.code] || '').trim();
      const vat = COL.vat >= 0 ? String(r[COL.vat] || '').trim() : '';
      const isNonInsurance = (vat === 'O');
      const orderName = COL.orderName >= 0 ? String(r[COL.orderName] || '').trim() : '';

      if (chart) patientsSet.add(chart);
      if (isNonInsurance) {
        totalNonInsurance += amt;
        if (chart) nonInsurancePatientsSet.add(chart);
      }

      // 진료의별
      if (doctor && doctor !== '빠른예약') {
        doctorSales[doctor] = doctorSales[doctor] || {count: 0, amount: 0, patients: new Set()};
        doctorSales[doctor].count++;
        doctorSales[doctor].amount += amt;
        if (chart) doctorSales[doctor].patients.add(chart);
      }

      // 담당직원별
      if (staff) {
        staffSales[staff] = staffSales[staff] || {count: 0, amount: 0, patients: new Set(), niAmount: 0, niPatients: new Set()};
        staffSales[staff].count++;
        staffSales[staff].amount += amt;
        if (chart) staffSales[staff].patients.add(chart);
        if (isNonInsurance) {
          staffSales[staff].niAmount += amt;
          if (chart) staffSales[staff].niPatients.add(chart);
        }
      }

      // 일본인 매출 (admin 과 동일 로직)
      if (nation.includes('일본')) {
        totalJapan += amt;
        if (chart) japanPatientsSet.add(chart);
        const staffKey = staff || '미지정';
        japanStaffSales[staffKey] = japanStaffSales[staffKey] || {amount: 0};
        japanStaffSales[staffKey].amount += amt;
      }

      // 오더명별 카운트 (재고 차감·손익 계산용)
      if (orderName) {
        treatmentCounts[orderName] = (treatmentCounts[orderName] || 0) + 1;
      }

      // 코드별 (대분류 매핑용 - 통합앱 신규)
      if (code) {
        codeSales[code] = codeSales[code] || {amount: 0, count: 0};
        codeSales[code].amount += amt;
        codeSales[code].count += 1;
      }
    }

    // 오더 대분류 매핑 (초기 룰) — settings/orderCategoryMap 문서에서 오버라이드 가능
    const defaultMap = {
      '색소': ['색소', '흑자', '검버섯', '기미', '잡티', '오타모반'],
      '톤':   ['톤', 'BB토닝', 'BBL', '라라BBL', '피코토닝', '라비앙', '라라필'],
      '주름': ['주름', '보톡스', '리투오PN'],
      '리프팅': ['리프팅', '실리프팅', '쥬브젠', '리투오볼륨'],
      '스킨부스터': ['리쥬란', '리투오물광', '엑소좀', '스킨부스터'],
      '모공': ['모공', '실펌'],
      '여드름': ['여드름', '클리어밸런스'],
      '돌출': ['돌출', '편평사마귀', '피지선증식증', '한관종', '모낭상피종'],
      '흉터': ['흉터', '흉터01'],
      '리팟': ['리팟'],
      '제모': ['제모'],
      '진료': ['진료', '보험진료'],
      '약품': ['670', '657'],
    };
    let mapDoc;
    try { mapDoc = await admin.firestore().collection('settings').doc('orderCategoryMap').get(); } catch (_) {}
    const catMap = (mapDoc && mapDoc.exists && mapDoc.data() && mapDoc.data().map) || defaultMap;

    const categorySales = {};
    for (const [code, val] of Object.entries(codeSales)) {
      let matched = null;
      for (const [cat, keywords] of Object.entries(catMap)) {
        if (keywords.some(k => code.includes(k))) { matched = cat; break; }
      }
      const cat = matched || '기타';
      categorySales[cat] = categorySales[cat] || {amount: 0, count: 0};
      categorySales[cat].amount += val.amount;
      categorySales[cat].count += val.count;
    }

    // Set → size 변환 (Firestore 저장용)
    const doctorSalesForDB = {};
    for (const [d, v] of Object.entries(doctorSales)) {
      doctorSalesForDB[d] = {count: v.count, amount: v.amount, patients: v.patients.size};
    }
    const staffSalesForDB = {};
    for (const [s, v] of Object.entries(staffSales)) {
      staffSalesForDB[s] = {
        count: v.count, amount: v.amount, patients: v.patients.size,
        niAmount: v.niAmount || 0, niPatients: v.niPatients ? v.niPatients.size : 0
      };
    }
    // japanStaffSales: 모든 staff 에 총 일본인 방문객 수 저장 (admin 동일)
    const japanVisitors = japanPatientsSet.size;
    const japanStaffSalesForDB = {};
    for (const [s, v] of Object.entries(japanStaffSales)) {
      japanStaffSalesForDB[s] = {patients: japanVisitors, amount: v.amount};
    }

    // ─── revenue/{ym} : 요약 ─── (admin 스키마와 동일)
    const revenueDoc = {
      total: totalRevenue,
      japan: totalJapan,
      nonInsurance: totalNonInsurance,
      nonInsurancePatients: nonInsurancePatientsSet.size,
      japanVisitors,
      transactions,
      patients: patientsSet.size,
      // 통합앱 전용 추가 필드
      totalRevenue: totalFromSum || totalRevenue,
      totalRevenueByRows: totalRevenue,
      sourceFile: {fileId, ym},
      parsedAt: new Date().toISOString(),
      parsedBy: email,
    };
    await admin.firestore().collection('revenue').doc(ym).set(revenueDoc, {merge: true});

    // ─── salesDetail/{ym} : 상세 ─── (admin 스키마와 동일 + 통합앱 신규 필드)
    const salesDetailDoc = {
      doctorSales: doctorSalesForDB,
      staffSales: staffSalesForDB,
      japanStaffSales: japanStaffSalesForDB,
      treatmentCounts,
      totalTreatments: transactions,
      // 통합앱 신규
      codeSales,
      categorySales,
      updatedAt: new Date().toISOString(),
    };
    await admin.firestore().collection('salesDetail').doc(ym).set(salesDetailDoc, {merge: true});

    logger.info(`parseRevenueFile ${ym}: total=${totalRevenue} japan=${totalJapan} japanVisitors=${japanVisitors} staff=${Object.keys(staffSales).length}`);
    return {
      ok: true,
      totalRevenue: revenueDoc.totalRevenue,
      total: totalRevenue,
      japan: totalJapan,
      japanVisitors,
      nonInsurance: totalNonInsurance,
      patients: patientsSet.size,
      transactions,
      doctorSales: doctorSalesForDB,
      staffSales: staffSalesForDB,
      japanStaffSales: japanStaffSalesForDB,
      categorySales,
      parsedAt: revenueDoc.parsedAt,
      parsedBy: email,
      sourceFile: revenueDoc.sourceFile,
    };
  }
);

/* ═══════════════════════════════════════════════════════════════════
 * ocrReceipt (HTTPS Callable)
 *   배달앱(배민 등) 주문상세 스크린샷에서 결제 금액을 읽어 식대 입력을 자동화.
 *   - 로그인한 직원이면 호출 가능
 *   - Google Cloud Vision DOCUMENT_TEXT_DETECTION 으로 텍스트 추출
 *     ※ 사전 준비(1회): GCP 콘솔에서 lumiclinic-c1a95 프로젝트에
 *       Cloud Vision API 활성화 필요 (월 1,000건 무료)
 *   - 이미지 자체는 저장하지 않고 인식 후 버린다
 *
 *   [배포 권한 메모]
 *   GitHub Actions(deploy-functions.yml)로 배포하려면 FIREBASE_SERVICE_ACCOUNT
 *   서비스 계정에 아래 역할이 모두 필요하다. 하나씩 빠질 때마다 배포가
 *   다른 지점에서 멈추므로, 신규 환경을 셋업할 땐 한 번에 부여할 것.
 *
 *     · 서비스 계정 사용자      roles/iam.serviceAccountUser
 *         없으면: "Missing permissions required for functions deploy.
 *                 You must have permission iam.serviceAccounts.ActAs on
 *                 service account lumiclinic-c1a95@appspot.gserviceaccount.com"
 *         ※ 편집자(Editor)에 actAs 가 포함되지 않으므로 반드시 별도 부여.
 *
 *     · Secret Manager 관리자   roles/secretmanager.admin
 *         없으면: "Permission 'secretmanager.secrets.get' denied on
 *                 .../secrets/DRIVE_SERVICE_KEY"
 *         ※ 배포 시 코드베이스 전체의 시크릿을 검사하므로, ocrReceipt 처럼
 *           시크릿을 안 쓰는 함수만 올릴 때도 필요하다.
 *
 *     · 편집자                  roles/editor
 *         없으면: "Permissions denied enabling cloudbilling.googleapis.com"
 *         (API 활성화 · Cloud Build · Artifact Registry · Cloud Run 용)
 *
 *   [서비스 에이전트 바인딩 — 스케줄러·Eventarc 함수를 추가한 뒤부터 필요]
 *   마감 체크리스트(closingNightlyCheck·onClosingDelegated)처럼 Cloud Scheduler
 *   나 Firestore 트리거를 쓰는 함수가 하나라도 있으면, 배포 전에 Firebase CLI 가
 *   프로젝트 IAM 정책을 고쳐 서비스 에이전트에 권한을 준다. 그 권한이 없으면
 *   "We failed to modify the IAM policy for the project." 로 전체 배포가 멈춘다.
 *   (2026-08-27 ~ 08-29 배포 4연속 실패의 원인. 함수 코드와 무관하게 막히므로
 *    OCR 수정 같은 다른 작업까지 같이 묶여 못 나간다.)
 *
 *   프로젝트 소유자가 Cloud Shell 에서 1회 실행:
 *     gcloud projects add-iam-policy-binding lumiclinic-c1a95 \
 *       --member=serviceAccount:service-901456209944@gcp-sa-pubsub.iam.gserviceaccount.com \
 *       --role=roles/iam.serviceAccountTokenCreator
 *     gcloud projects add-iam-policy-binding lumiclinic-c1a95 \
 *       --member=serviceAccount:901456209944-compute@developer.gserviceaccount.com \
 *       --role=roles/run.invoker
 *     gcloud projects add-iam-policy-binding lumiclinic-c1a95 \
 *       --member=serviceAccount:901456209944-compute@developer.gserviceaccount.com \
 *       --role=roles/eventarc.eventReceiver
 *
 *   급할 땐 Actions > Deploy Cloud Functions > Run workflow 의 only 칸에
 *   함수 이름을 넣어 그것만 먼저 올릴 수 있다(스케줄러를 안 쓰는 함수 한정).
 *
 *   Firestore 규칙 배포(deploy-firestore-rules.yml)는 위 권한이 하나도
 *   필요 없어서, 규칙 배포가 잘 된다고 해서 함수 배포도 되는 건 아니다.
 * ═══════════════════════════════════════════════════════════════════ */

// 영수증 파서(순수 함수)는 receipt-parser.js 로 분리했다 — 테스트에서 그대로 불러 쓰기 위해.
const {tokenToWon, layoutWordRows, layoutLines, parseReceiptText} = require('./receipt-parser');

exports.ocrReceipt = onCall(
  // 메모리 1GiB: base64 문자열(최대 11MB)과 JSON.stringify 사본, Vision 응답이
  // 동시에 올라간다. 512MiB 에서는 큰 사진이 OOM 으로 죽을 수 있는데,
  // OOM 은 메시지 없는 'internal' 로만 보여서 원인을 못 찾는다.
  {region: 'asia-northeast3', cors: true, memory: '1GiB', timeoutSeconds: 60},
  async (request) => {
   try {
    if (!request.auth) {
      throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
    }
    const b64 = String((request.data && request.data.imageBase64) || '')
      .replace(/^data:image\/\w+;base64,/, '');
    if (!b64) {
      throw new HttpsError('invalid-argument', '이미지가 없습니다.');
    }
    // 대략 8MB 원본까지 (base64 는 약 4/3 배)
    if (b64.length > 11 * 1024 * 1024) {
      throw new HttpsError('invalid-argument', '이미지가 너무 큽니다. 더 작게 잘라서 올려주세요.');
    }

    let token;
    try {
      const {GoogleAuth} = require('google-auth-library');
      const auth = new GoogleAuth({scopes: ['https://www.googleapis.com/auth/cloud-platform']});
      token = await auth.getAccessToken();
    } catch (e) {
      logger.error('ocrReceipt auth 실패', e);
      throw new HttpsError('internal', 'OCR 인증에 실패했습니다.');
    }

    let visionJson;
    try {
      const res = await fetch('https://vision.googleapis.com/v1/images:annotate', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
        body: JSON.stringify({
          requests: [{
            image: {content: b64},
            features: [{type: 'DOCUMENT_TEXT_DETECTION'}],
            imageContext: {languageHints: ['ko', 'en']},
          }],
        }),
      });
      visionJson = await res.json();
      if (!res.ok) {
        const msg = (visionJson && visionJson.error && visionJson.error.message) || `HTTP ${res.status}`;
        logger.error('Vision API 오류', msg);
        if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) {
          throw new HttpsError('failed-precondition',
            'Cloud Vision API 가 아직 활성화되지 않았습니다. GCP 콘솔에서 lumiclinic-c1a95 프로젝트에 Vision API 를 켜주세요.');
        }
        throw new HttpsError('internal', 'OCR 실패: ' + msg);
      }
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      logger.error('ocrReceipt 호출 실패', e);
      throw new HttpsError('internal', 'OCR 호출에 실패했습니다: ' + e.message);
    }

    const r = (visionJson.responses && visionJson.responses[0]) || {};
    if (r.error && r.error.message) {
      throw new HttpsError('internal', 'OCR 실패: ' + r.error.message);
    }
    const text = (r.fullTextAnnotation && r.fullTextAnnotation.text) || '';
    if (!text.trim()) {
      return {ok: false, reason: '이미지에서 글자를 찾지 못했습니다.', text: '', parsed: null};
    }

    // 좌표로 줄을 복원해서 넘긴다. 실패하면 Vision 의 기본 줄바꿈을 쓴다.
    let rows = null;
    try {
      rows = layoutLines(r.fullTextAnnotation);
    } catch (e) {
      logger.warn('layoutLines 실패, 기본 줄바꿈 사용', e);
    }
    const parsed = parseReceiptText(text, rows);
    logger.info(`ocrReceipt by ${request.auth.token.email || request.auth.uid}: ` +
      `total=${parsed.totalAmount} food=${parsed.foodAmount} delivery=${parsed.deliveryFee}`);
    return {
      ok: parsed.ok,
      reason: parsed.ok ? null : '결제 금액을 찾지 못했습니다. 직접 입력해주세요.',
      text,
      parsed: {
        confidence: parsed.confidence,
        matchedLabel: parsed.matchedLabel,
        items: parsed.items || [],
        foodAmount: parsed.foodAmount,
        deliveryFee: parsed.deliveryFee,
        totalAmount: parsed.totalAmount,
        menuAmount: parsed.menuAmount,
        deliveryTip: parsed.deliveryTip,
        discount: parsed.discount,
        warnings: parsed.warnings || [],   // 교차검증 경고 — 있으면 화면이 "확인 필요"로 막는다
      },
    };
   } catch (e) {
    // HttpsError 는 사유가 이미 담겨 있으니 그대로 올린다.
    if (e instanceof HttpsError) throw e;
    // 그 밖의 예외를 그냥 두면 클라이언트에는 사유 없는 'internal' 만 뜬다.
    // 무엇이 터졌는지 화면에서 바로 보이게 사유를 붙여 올린다.
    logger.error('ocrReceipt 예기치 못한 오류', {
      message: e && e.message,
      stack: e && e.stack,
      bytes: String((request.data && request.data.imageBase64) || '').length,
    });
    throw new HttpsError('internal', 'OCR 처리 중 오류: ' + ((e && e.message) || e));
   }
  }
);

// ═══════════════════════════════════════════════════════════
// 🌙 퇴근 마감 체크리스트 — 관리자 FCM 푸시 (Phase 2)
//   - 즉시 알림: 마지막 퇴근자가 위임(closingStatus.adminAlert) 시 바로 푸시
//   - 야간 백스톱: 매일 22:30 KST 마감 미완료면 관리자에게 푸시
//   ⚠️ 배포: cd functions && firebase deploy --only functions
//      (스케줄러=Cloud Scheduler, 트리거=Eventarc 사용 · Blaze 요금제 필요)
// ═══════════════════════════════════════════════════════════
function _kstToday() {
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  return kst.toISOString().slice(0, 10); // YYYY-MM-DD (KST)
}

async function _computeClosingRemaining(dateStr) {
  const db = admin.firestore();
  const itemsSnap = await db.collection('closingItems').get();
  const items = itemsSnap.docs
    .map((d) => ({id: d.id, ...d.data()}))
    .filter((it) => it.active !== false && it.label);
  const statusDoc = await db.collection('closingStatus').doc(dateStr).get();
  const checks = (statusDoc.exists && statusDoc.data().checks) || {};
  const remaining = items.filter((it) => !(checks[it.id] && checks[it.id].done));
  return {items, remaining, statusDoc};
}

async function _sendClosingPush(dateStr, remaining, delegated) {
  const db = admin.firestore();
  const tokSnap = await db.collection('fcmTokens').where('adminHigh', '==', true).get();
  const tokens = tokSnap.docs.map((d) => d.id);
  if (!tokens.length) {
    logger.info('closing push: 등록된 관리자 토큰 없음');
    return 0;
  }
  const asgNames = (i) => {
    if (Array.isArray(i.assignees)) return i.assignees.map((a) => a.name || a.id).filter(Boolean).join(', ');
    return i.assigneeName || '';
  };
  const joined = remaining.map((i) => i.label).join('/');
  const title = '🚨 ' + joined + ' 마감해야지!!';
  const body = remaining.map((i) => { const n = asgNames(i); return '· ' + i.label + (n ? (' (' + n + ')') : ''); }).join('\n') +
    (delegated ? ('\n\n위임: ' + (delegated.byName || '') + ' ' + (delegated.reason || '')) : '');
  const message = {
    tokens,
    notification: {title, body},
    data: {type: 'closing', date: dateStr},
    webpush: {fcmOptions: {link: 'https://staff.lumiclinic.co.kr/staff.html'}},
  };
  const resp = await admin.messaging().sendEachForMulticast(message);
  // 무효 토큰 정리
  const dels = [];
  resp.responses.forEach((r, i) => {
    if (!r.success) {
      const code = r.error && r.error.code;
      if (code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-argument') {
        dels.push(db.collection('fcmTokens').doc(tokens[i]).delete());
      }
    }
  });
  await Promise.allSettled(dels);
  await db.collection('closingStatus').doc(dateStr).set(
    {pushedAt: new Date().toISOString(), pushCount: resp.successCount}, {merge: true});
  logger.info('closing push 발송', {date: dateStr, success: resp.successCount});
  return resp.successCount;
}

// 야간 백스톱 (매일 22:30 KST)
exports.closingNightlyCheck = onSchedule(
  {schedule: '30 22 * * *', timeZone: 'Asia/Seoul', region: 'asia-northeast3'},
  async () => {
    const dateStr = _kstToday();
    const {remaining, statusDoc} = await _computeClosingRemaining(dateStr);
    if (!remaining.length) {
      logger.info('마감 완료됨', dateStr);
      return;
    }
    if (statusDoc.exists && statusDoc.data().pushedAt) {
      logger.info('이미 발송됨', dateStr);
      return;
    }
    const delegated = (statusDoc.exists && statusDoc.data().delegated) || null;
    await _sendClosingPush(dateStr, remaining, delegated);
  }
);

// ⏰ 미퇴근(퇴근 미기록) 리마인드 — 매일 22:45 KST
//   · 퇴근 기록(checkOut)이 없으면 OT=0 으로 계산되므로, 기본값을 넣지 않고
//     실제 퇴근시간을 받아 '승인'해야 OT가 정확해진다(끌어쓰기 방지).
//   · 현재 직원 개인 FCM 토큰은 미등록(adminHigh 관리자만 등록)이라, 관리자에게
//     '오늘 미퇴근 명단'을 보내 확인·승인·독려하도록 한다.
//     (직원 개인에게 직접 보내려면 직원 토큰 등록 플로우가 선행되어야 함 — 추후 확장)
exports.missedCheckoutReminder = onSchedule(
  {schedule: '45 22 * * *', timeZone: 'Asia/Seoul', region: 'asia-northeast3'},
  async () => {
    const db = admin.firestore();
    const dateStr = _kstToday();
    const markRef = db.collection('attendanceReminder').doc(dateStr);
    const mark = await markRef.get();
    if (mark.exists && mark.data().pushedAt) {
      logger.info('미퇴근 리마인드 이미 발송', dateStr);
      return;
    }
    // 오늘 출근O·퇴근X (승인완료 제외)
    const snap = await db.collection('attendance').where('date', '==', dateStr).get();
    const open = snap.docs.map((d) => ({id: d.id, ...d.data()}))
      .filter((a) => a.checkIn && !a.checkOut && a.checkoutStatus !== 'approved');
    if (!open.length) {
      logger.info('오늘 미퇴근 없음', dateStr);
      return;
    }
    const empSnap = await db.collection('employees').get();
    const nameOf = {};
    empSnap.docs.forEach((d) => { nameOf[d.id] = (d.data().name) || d.id; });
    const tokSnap = await db.collection('fcmTokens').where('adminHigh', '==', true).get();
    const tokens = tokSnap.docs.map((d) => d.id);
    if (!tokens.length) {
      logger.info('미퇴근 리마인드: 관리자 토큰 없음', dateStr);
      await markRef.set({pushedAt: new Date().toISOString(), count: open.length, pushCount: 0}, {merge: true});
      return;
    }
    const pending = open.filter((a) => a.checkoutStatus === 'pending').length;
    const title = '⏰ 오늘 미퇴근 ' + open.length + '명';
    const body = open.slice(0, 20).map((a) => {
      const nm = nameOf[a.employeeId] || a.employeeId || '?';
      const tag = a.checkoutStatus === 'pending' ? ' (정정 승인대기)' : '';
      return '· ' + nm + ' (출근 ' + (a.checkIn || '-') + ')' + tag;
    }).join('\n') + (pending ?
      ('\n\n정정 승인대기 ' + pending + '건 — 근태에서 승인해주세요.') :
      '\n\n직원에게 퇴근시간 입력(승인요청)을 안내해주세요.');
    const message = {
      tokens,
      notification: {title, body},
      data: {type: 'missedCheckout', date: dateStr},
      webpush: {fcmOptions: {link: 'https://staff.lumiclinic.co.kr/staff.html'}},
    };
    const resp = await admin.messaging().sendEachForMulticast(message);
    const dels = [];
    resp.responses.forEach((r, i) => {
      if (!r.success) {
        const code = r.error && r.error.code;
        if (code === 'messaging/registration-token-not-registered' ||
            code === 'messaging/invalid-argument') {
          dels.push(db.collection('fcmTokens').doc(tokens[i]).delete());
        }
      }
    });
    await Promise.allSettled(dels);
    await markRef.set(
      {pushedAt: new Date().toISOString(), count: open.length, pushCount: resp.successCount},
      {merge: true});
    logger.info('미퇴근 리마인드 발송', {date: dateStr, open: open.length, success: resp.successCount});
  }
);

// 즉시 알림: 마지막 퇴근자 위임(adminAlert) 시
exports.onClosingDelegated = onDocumentWritten(
  {document: 'closingStatus/{date}', region: 'asia-northeast3'},
  async (event) => {
    const after = event.data && event.data.after && event.data.after.data();
    if (!after || !after.adminAlert || after.pushedAt) return; // 미위임/이미발송 → skip (루프 방지)
    const dateStr = event.params.date;
    const {remaining} = await _computeClosingRemaining(dateStr);
    if (!remaining.length) return;
    await _sendClosingPush(dateStr, remaining, after.delegated || null);
  }
);

/* ═══════════════════════════════════════════════════════════════════
 *  📷 일일 마감결산표 OCR — ocrDailySales
 *
 *  통합앱 [💵 매출 결산] 에서 하루치 마감 화면을 찍어 올리면 표를 읽어
 *  숫자로 돌려준다. 매일 올리는 사진은 세 종류다.
 *    ① payment : 수납 구분표 (현금·통장·카드·간편결제 … + 부가세/합계)
 *    ② staff   : 담당직원별 매출집계
 *    ③ doctor  : 담당의별 매출집계
 *
 *  OCR 은 반드시 틀린다는 전제로 만들었다. 그래서
 *   · 열은 글자 x좌표로 맞춘다 (0 한 칸을 놓쳐도 뒤 숫자가 밀리지 않게)
 *   · 표가 원래 갖는 산식(합계=열의 합, 과세총액=과세+부가세 …)으로 검산해
 *     어긋난 행을 warnings 로 같이 돌려준다 → 앱에서 빨갛게 띄우고 손으로 고친다
 *  즉 이 함수는 "자동 입력"이 아니라 "받아쓰기 + 검산"이다. 저장 전 사람이 본다.
 * ═══════════════════════════════════════════════════════════════════ */

// 수납 구분표 — 구분(라벨) 다음에 오는 금액 열 순서
const DS_PAY_COLS = [
  'copay',        // 보험본인부담금
  'prepaidTax',   // 선수납(과세)
  'prepaidFree',  // 선수납(비과세)
  'nonTaxAmt',    // 비과세 수납금액
  'taxGross',     // 과세 총수납금액
  'taxAmt',       // 과세 수납금액
  'vat',          // 부가세
  'sum',          // 합계
];

// 수납 구분표 — 행 라벨. dsNorm() 으로 정규화한 형태로 적는다.
const DS_PAY_ROWS = [
  ['cash', '현금'],
  ['cashReceipt', '현금현금영수증'],
  ['bank', '통장'],
  ['bankReceipt', '통장현금영수증'],
  ['cashSum', '현금합계'],
  ['etc', '기타'],
  ['card', '카드'],
  ['easy', '간편결제'],
  ['easyReceipt', '간편결제현금영수증'],
  ['easySum', '간편결제합계'],
  ['unclassified', '미분류환불금미수처리'],
  ['total', '수납금액합계'],
  // ※ 로 시작하는 아래 줄들은 셀이 합쳐져 있어 값이 합계 열에만 찍힌다.
  ['noteTaxPlusNonTax', '과세+비과세수납금액'],
  ['notePrepaidUsed', '선수납사용금액'],
  ['notePointUsed', '포인트사용내역'],
  ['noteRefund', '환불금액'],
  ['noteUnpaid', '남은미수액'],
  ['noteHealthFee', '건강생활유지비'],
];
// 담당직원별·담당의별 매출집계 — 이름(건수) 다음에 오는 금액 열 순서
const DS_SALES_COLS = [
  'nonTaxFree',    // 비과세비급여
  'taxFreeGross',  // 과세비급여 총금액
  'taxFree',       // 과세비급여
  'vat',           // 부가세
  'copay',         // 급여본부금
  'claim',         // 급여청구액
  'copaySum',      // 본부금합(수납할금액)
  'support',       // 지원금
  'discount',      // 할인금액
  'totalSales',    // 총매출액(환불오더미포함)
  'refundOrder',   // 환불오더
];

// 시술별 매출집계 — 담당직원/담당의별과 열 개수(11)는 같지만 구성이 다르다.
// 할인금액이 없고 대신 '수납'(그 분류에서 실제로 걷힌 돈) 열이 있다.
const DS_PROC_COLS = [
  'nonTaxFree',    // 비과세비급여
  'taxFreeGross',  // 과세비급여 총금액
  'taxFree',       // 과세비급여
  'vat',           // 부가세
  'copay',         // 급여본부금
  'claim',         // 급여청구액
  'copaySum',      // 본부금합(수납할금액)
  'support',       // 지원금
  'totalSales',    // 총매출액(환불오더미포함)
  'refundOrder',   // 환불오더
  'received',      // 수납
];

// 표 라벨 비교용 정규화 — 한글·숫자·+ 만 남긴다.
// "※ 과세 + 비과세 수납금액" → "과세+비과세수납금액"
function dsNorm(s) {
  return String(s || '').replace(/[^가-힣0-9+]/g, '');
}

// 편집거리 기반 유사도 0~1 (OCR 이 "간편결제"를 "간편결재"로 읽는 정도는 잡는다)
function dsSim(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || !b) return 0;
  if (a === b) return 1;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(
        prev[j] + 1, curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

/**
 * 한 줄(단어 배열)에서 금액 토큰을 x좌표와 함께 뽑는다.
 *  · 비율(%) 열은 금액이 아니므로 미리 지운다.
 *  · skipChars 만큼 앞부분(이름 셀 등)은 건너뛴다.
 * 좌표는 토큰이 끝나는 단어의 오른쪽 끝을 쓴다 — 금액 열은 오른쪽 정렬이라
 * 자릿수가 달라도 오른쪽 끝은 열마다 거의 같은 자리에 온다.
 */
function dsRowNumbers(words, skipChars) {
  let joined = '';
  const map = [];
  for (const w of words) {
    if (joined) joined += ' ';
    const s = joined.length;
    joined += w.text;
    map.push({s, e: joined.length, x1: w.x1 != null ? w.x1 : w.x});
  }
  // 오프셋을 유지한 채로 지운다 (같은 길이의 공백으로 치환)
  const blank = (m) => ' '.repeat(m.length);
  let work = joined.replace(/-?[\d.,]+\s*%/g, blank);
  if (skipChars > 0) work = blank({length: skipChars}) + work.slice(skipChars);

  const re = /-?\d{1,3}(?:[,.'，·]\s?\d{3})+|-?\d+/g;
  const out = [];
  let m;
  while ((m = re.exec(work)) !== null) {
    const endIdx = m.index + m[0].length - 1;
    const hit = map.find((k) => endIdx >= k.s && endIdx < k.e) || map[map.length - 1];
    const v = tokenToWon(m[0]);
    if (v === null) continue;
    out.push({v, x: hit ? hit.x1 : 0});
  }
  return {tokens: out, text: joined};
}

/**
 * 토큰을 열 기준선(anchors)에 맞춰 배치한다.
 * 순서를 유지한 채 |x - anchor| 합이 최소가 되도록 DP 로 고른다.
 * 빈 칸(OCR 이 놓친 0)은 0 으로 남고, 남는 토큰(%처럼 열 밖 숫자)은 버린다.
 */
function dsAlign(tokens, anchors) {
  const n = tokens.length;
  const m = anchors.length;
  const values = new Array(m).fill(0);
  const filled = new Array(m).fill(false);
  if (!n || !m) return {values, filled, dropped: n};

  const DROP = Math.max(1, anchors[m - 1] - anchors[0]);
  const INF = Infinity;
  const dp = Array.from({length: n + 1}, () => new Array(m + 1).fill(INF));
  const bk = Array.from({length: n + 1}, () => new Array(m + 1).fill(0));
  for (let j = 0; j <= m; j++) dp[0][j] = 0;
  for (let i = 1; i <= n; i++) dp[i][0] = i * DROP;   // 열이 없으면 전부 버림
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      let best = dp[i][j - 1]; let b = 0;              // 이 열은 비움
      const put = dp[i - 1][j - 1] + Math.abs(tokens[i - 1].x - anchors[j - 1]);
      if (put < best) { best = put; b = 1; }           // 토큰을 이 열에
      const drop = dp[i - 1][j] + DROP;
      if (drop < best) { best = drop; b = 2; }         // 토큰 버림
      dp[i][j] = best; bk[i][j] = b;
    }
  }
  let i = n; let j = m; let dropped = 0;
  while (i > 0 || j > 0) {
    if (j === 0) { dropped += i; break; }
    const b = i > 0 ? bk[i][j] : 0;
    if (i > 0 && b === 1) { values[j - 1] = tokens[i - 1].v; filled[j - 1] = true; i--; j--; }
    else if (i > 0 && b === 2) { dropped++; i--; }
    else j--;
  }
  return {values, filled, dropped};
}

// 여러 행의 토큰 x좌표에서 열 기준선을 뽑는다.
// 완전한 행(토큰 수 == 열 수)들의 열별 중앙값을 쓴다.
function dsAnchors(rowTokens, expected) {
  const full = rowTokens.filter((t) => t.length === expected);
  if (full.length >= 2) {
    return Array.from({length: expected}, (_, c) => {
      const xs = full.map((t) => t[c].x).sort((a, b) => a - b);
      return xs[Math.floor(xs.length / 2)];
    });
  }
  // 완전한 행이 거의 없으면 가장 토큰이 많은 행을 기준으로 삼는다.
  const best = rowTokens.slice().sort((a, b) => b.length - a.length)[0];
  if (!best || !best.length) return null;
  if (best.length === expected) return best.map((t) => t.x);
  // 열 수를 못 맞추면 오른쪽 끝을 맞춰 등간격으로 깐다 (금액 열은 우측 정렬)
  const first = best[0].x; const last = best[best.length - 1].x;
  const gap = best.length > 1 ? (last - first) / (best.length - 1) : 40;
  return Array.from({length: expected}, (_, c) => last - gap * (expected - 1 - c));
}

// 수납 구분표 파싱
function dsParsePayment(wordRows) {
  const cand = [];
  for (const words of wordRows) {
    const text = words.map((w) => w.text).join(' ');
    // 라벨(첫 숫자 앞)과 금액 부분을 나눈다. 수납 구분표 라벨엔 숫자가 없다.
    const firstDigit = text.search(/\d/);
    const label = firstDigit < 0 ? text : text.slice(0, firstDigit);
    const norm = dsNorm(label);
    if (!norm) continue;
    if (/보험본인부담금|구분|부가세/.test(norm) && firstDigit < 0) continue;  // 머리글
    let key = null;
    for (const [k, lab] of DS_PAY_ROWS) if (norm === lab) { key = k; break; }
    if (!key) {
      const hits = DS_PAY_ROWS.filter(([, lab]) => norm.includes(lab) || lab.includes(norm));
      if (hits.length === 1) key = hits[0][0];
    }
    if (!key) {
      let bestScore = 0;
      for (const [k, lab] of DS_PAY_ROWS) {
        const s = dsSim(norm, lab);
        if (s > bestScore) { bestScore = s; key = k; }
      }
      if (bestScore < 0.7) key = null;
    }
    if (!key) continue;
    cand.push({key, words, skip: Math.max(0, firstDigit)});
  }

  // 같은 라벨이 두 번 잡히면 먼저 나온 줄만 쓴다.
  const seen = new Set();
  const rows = cand.filter((c) => (seen.has(c.key) ? false : (seen.add(c.key), true)));
  const nums = rows.map((r) => dsRowNumbers(r.words, r.skip));
  // 기준선은 금액 열이 다 있는 본문 행(※ 줄 제외)으로만 잡는다.
  const bodyIdx = rows.map((r, i) => (r.key.startsWith('note') ? -1 : i)).filter((i) => i >= 0);
  const anchors = dsAnchors(bodyIdx.map((i) => nums[i].tokens), DS_PAY_COLS.length);

  const out = {};
  const notes = {};
  rows.forEach((r, i) => {
    const a = dsAlign(nums[i].tokens, anchors || []);
    if (r.key.startsWith('note')) {
      // 셀이 합쳐진 줄 — 값은 합계 열 하나뿐이다. 정렬 결과가 비면 마지막 토큰을 쓴다.
      const sumIdx = DS_PAY_COLS.indexOf('sum');
      const t = nums[i].tokens;
      notes[r.key] = a.filled[sumIdx] ? a.values[sumIdx] : (t.length ? t[t.length - 1].v : 0);
      return;
    }
    const row = {};
    DS_PAY_COLS.forEach((c, ci) => { row[c] = a.values[ci]; });
    out[r.key] = row;
  });
  return {rows: out, notes, anchors, matched: rows.length};
}

// 담당직원별 / 담당의별 매출집계 파싱
/**
 * "이름 (건수)" 로 시작하는 행에서 이름·건수·이후 숫자 시작 위치를 찾는다.
 *
 * 라벨 자체에 괄호가 들어가는 행이 있다 — "단순(10분미만) (0)", "위너,포다이스 (2)".
 * 그래서 첫 괄호가 아니라 "뒤쪽에 한글이 더 없는" 마지막 (숫자) 묶음을 건수로 본다.
 * 그 지점 이후는 금액 열뿐이다.
 */
function dsRowLabel(text) {
  const re = /\(\s*(\d{1,5})\s*\)/g;
  let m; let best = null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > 40) break;                       // 라벨 구역을 벗어남
    const rest = text.slice(m.index + m[0].length);
    if (/[가-힣]/.test(rest)) continue;             // 뒤에 아직 글자가 남았으면 라벨의 일부
    best = m;
  }
  if (!best) return null;
  const name = text.slice(0, best.index).trim();
  if (!name || !/[가-힣A-Za-z]/.test(name)) return null;
  return {name, count: parseInt(best[1], 10), skip: best.index + best[0].length};
}

/**
 * 담당직원별·담당의별·시술별 매출집계 — 구조가 같아서 열 정의만 갈아끼운다.
 * @param {string[]} cols DS_SALES_COLS 또는 DS_PROC_COLS
 */
function dsParseSales(wordRows, cols) {
  const columns = cols || DS_SALES_COLS;
  const cand = [];
  for (const words of wordRows) {
    const text = words.map((w) => w.text).join(' ');
    const lab = dsRowLabel(text);
    if (!lab) continue;
    // 머리글이 걸리지 않게. ('시술' 은 시술별 표의 실제 데이터 행이라 빼면 안 된다 —
    //  머리글 줄은 어차피 "(건수)" 가 없어서 dsRowLabel 에서 걸러진다)
    if (/^(담당의|담당직원|매출비율|비율|구분)$/.test(dsNorm(lab.name))) continue;
    cand.push({name: lab.name, count: lab.count, words, skip: lab.skip});
  }
  if (!cand.length) return {staff: {}, total: null, matched: 0};

  const nums = cand.map((c) => dsRowNumbers(c.words, c.skip));
  const anchors = dsAnchors(nums.map((n) => n.tokens), columns.length);

  const staff = {};
  let total = null;
  cand.forEach((c, i) => {
    const a = dsAlign(nums[i].tokens, anchors || []);
    const row = {count: c.count};
    columns.forEach((col, ci) => { row[col] = a.values[ci]; });
    if (dsNorm(c.name) === '합계') total = row;
    else staff[c.name] = row;
  });
  return {staff, total, anchors, matched: cand.length};
}

// 표가 원래 갖는 산식으로 검산한다. 어긋난 곳을 사람이 볼 문장으로 돌려준다.
/**
 * 수납 구분표 검산.
 *
 * ⚠️ 수납금액 합계 행은 각 줄의 단순 합이 아니다 — 환불금액을 뺀 순액이다.
 * 실제 마감표에서 확인: 합계 열 각 줄의 합 1,757,100 − ※환불금액 910,000
 * = 표의 수납금액 합계 847,100. 과세 총수납금액·과세 수납금액·부가세 열도
 * 같은 만큼 줄어 있었다.
 * 환불이 어느 열에서 빠졌는지(과세인지 비과세인지)는 표가 알려주지 않으므로,
 * 환불이 있으면 합계 열만 "각 줄의 합 − 환불금액" 으로 검산하고 나머지 열은
 * 건너뛴다. 환불이 없으면 예전처럼 전 열을 검산한다.
 */
function dsVerifyPayment(rows, notes) {
  const w = [];
  const g = (k) => rows[k] || {};
  const n = (v) => Math.round(Number(v) || 0);
  const refund = n((notes || {}).noteRefund);
  for (const [k, r] of Object.entries(rows)) {
    const line = n(r.copay) + n(r.prepaidTax) + n(r.prepaidFree) + n(r.nonTaxAmt) + n(r.taxGross);
    if (line !== n(r.sum)) w.push(`${k}: 가로합 ${line.toLocaleString()} ≠ 합계 ${n(r.sum).toLocaleString()}`);
    if (n(r.taxAmt) + n(r.vat) !== n(r.taxGross)) {
      w.push(`${k}: 과세 수납금액+부가세 ≠ 과세 총수납금액`);
    }
  }
  const colSum = (keys, col) => keys.reduce((s, k) => s + n(g(k)[col]), 0);
  for (const col of DS_PAY_COLS) {
    if (rows.cashSum && colSum(['cash', 'cashReceipt', 'bank', 'bankReceipt'], col) !== n(g('cashSum')[col])) {
      w.push(`현금 합계(${col})가 현금·통장 네 줄의 합과 다릅니다`);
    }
    if (rows.easySum && colSum(['easy', 'easyReceipt'], col) !== n(g('easySum')[col])) {
      w.push(`간편결제 합계(${col})가 두 줄의 합과 다릅니다`);
    }
    if (rows.total) {
      const sum = colSum(['cashSum', 'etc', 'card', 'easySum', 'unclassified'], col);
      if (col === 'sum') {
        if (sum - refund !== n(g('total').sum)) {
          w.push('수납금액 합계(합계)가 각 줄의 합 − 환불금액과 다릅니다 ' +
            `(${sum.toLocaleString()} − ${refund.toLocaleString()} ≠ ${n(g('total').sum).toLocaleString()})`);
        }
      } else if (!refund && sum !== n(g('total')[col])) {
        w.push(`수납금액 합계(${col})가 각 줄의 합과 다릅니다`);
      }
    }
  }
  return w;
}

function dsVerifySales(staff, total, label) {
  const w = [];
  const n = (v) => Math.round(Number(v) || 0);
  const all = Object.entries(staff);
  for (const [name, r] of all) {
    if (n(r.taxFree) + n(r.vat) !== n(r.taxFreeGross)) {
      w.push(`${label} ${name}: 과세비급여+부가세 ≠ 과세비급여 총금액`);
    }
    if (n(r.nonTaxFree) + n(r.taxFreeGross) + n(r.copay) !== n(r.copaySum)) {
      w.push(`${label} ${name}: 비과세+과세총액+급여본부금 ≠ 본부금합`);
    }
    if (n(r.copaySum) + n(r.claim) - n(r.support) - n(r.discount) !== n(r.totalSales)) {
      w.push(`${label} ${name}: 본부금합+급여청구액−지원금−할인 ≠ 총매출액`);
    }
  }
  if (total) {
    for (const col of ['count'].concat(DS_SALES_COLS)) {
      const s = all.reduce((acc, [, r]) => acc + n(r[col]), 0);
      if (s !== n(total[col])) w.push(`${label} 합계(${col})가 각 행의 합과 다릅니다`);
    }
  }
  return w;
}

/**
 * 보험유형별 환자 수 막대그래프 파싱.
 *
 * 표가 아니라 그래프라서 셀이 없다. 대신 두 가지 단서를 쓴다.
 *  · 값 — 막대 위에 "45명" 처럼 명이 붙어 찍힌다. y축 눈금(0·20·40·60)에는
 *    명이 없으므로 이것만으로 눈금과 값이 갈린다.
 *  · 라벨 — 맨 아래 줄의 한글 단어들. 값과는 x좌표로 짝지운다.
 * 이 그래프는 "명(환자 수)" 이고 담당의별 집계는 "건(오더 수)" 이라 둘은
 * 원래 다른 수다. 여기서 대조하지 않는다. (호출부 주석 참고)
 */
function dsParsePatients(wordRows) {
  // ① 값 — "45명" / "45" + "명"
  const values = [];
  for (const row of wordRows) {
    row.forEach((w, i) => {
      const m = String(w.text).match(/^(-?[\d,]+)\s*명$/);
      if (m) {
        const v = tokenToWon(m[1]);
        if (v !== null) values.push({v, x: w.x, y: w.y});
        return;
      }
      if (/^-?[\d,]+$/.test(w.text) && row[i + 1] && /^명$/.test(row[i + 1].text)) {
        const v = tokenToWon(w.text);
        if (v !== null) values.push({v, x: w.x, y: w.y});
      }
    });
  }

  // ② 라벨 줄 찾기
  //    "한글이 둘 이상인 가장 아래 줄" 로 잡으면 화면을 통째로 캡처했을 때
  //    표 머리글이나 메뉴 줄을 물어온다. 그래서 두 가지로 점수를 매긴다.
  //     · 아는 보험유형 이름이 몇 개 들어 있나 (제일 강한 신호)
  //     · 그 줄 위쪽의 "N명" 값들과 x 가 몇 개나 맞나 (막대 아래 라벨이라는 증거)
  const KNOWN = ['건강보험', '의료급여', '자동차보험', '일반보험', '산재보험', '보훈'];
  let labelRow = null; let bestScore = 0;
  for (const row of wordRows) {
    const ko = row.filter((w) => /^[가-힣]{2,10}$/.test(w.text));
    if (ko.length < 2) continue;
    const y = Math.max(...ko.map((w) => w.y || 0));
    const above = values.filter((v) => (v.y || 0) < y);
    const xs = ko.map((w) => w.x);
    const gap = ko.length > 1
      ? (Math.max(...xs) - Math.min(...xs)) / (ko.length - 1) : 60;
    const tol = Math.max(40, gap * 0.6);
    let aligned = 0;
    for (const w of ko) if (above.some((v) => Math.abs(v.x - w.x) <= tol)) aligned++;
    const known = ko.filter((w) => KNOWN.includes(w.text)).length;
    const score = known * 1000 + aligned * 100 + (y || 0) * 0.001;
    if ((known >= 1 || aligned >= 2) && score > bestScore) {
      bestScore = score; labelRow = {y, words: ko};
    }
  }
  if (!labelRow) return {types: {}, total: 0, matched: 0};

  // 붙어 있는 한글 단어는 한 라벨로 ("자동차 보험" → "자동차보험")
  const labels = [];
  labelRow.words.slice().sort((a, b) => a.x - b.x).forEach((w) => {
    const left = w.x - w.w / 2;
    const right = w.x + w.w / 2;
    const charW = w.w / Math.max(1, w.text.length);
    const last = labels[labels.length - 1];
    if (last && left - last.right < charW * 1.2) {
      last.text += w.text; last.right = right;
    } else {
      labels.push({text: w.text, left, right});
    }
  });
  labels.forEach((l) => { l.x = (l.left + l.right) / 2; });

  // ③ 값이 하나도 없으면 — 막대에 "명" 없이 숫자만 찍힌 경우.
  //    라벨 줄 위, 그리고 첫 라벨 왼쪽 끝보다 오른쪽인 숫자만 후보로 본다(y축 눈금 제외).
  let pool = values.filter((v) => v.y < labelRow.y);
  if (!pool.length) {
    const minX = labels[0].left - (labels[0].right - labels[0].left);
    for (const row of wordRows) {
      for (const w of row) {
        if (w.y >= labelRow.y || w.x < minX) continue;
        if (!/^-?[\d,]+$/.test(w.text)) continue;
        const v = tokenToWon(w.text);
        if (v !== null) pool.push({v, x: w.x, y: w.y});
      }
    }
  }

  // ④ 라벨 ↔ 값 짝짓기 — x 가 가까운 것부터 하나씩
  const pairs = [];
  labels.forEach((l, li) => {
    pool.forEach((v, vi) => pairs.push({d: Math.abs(v.x - l.x), li, vi}));
  });
  pairs.sort((a, b) => a.d - b.d);
  const usedL = new Set(); const usedV = new Set();
  const types = {};
  for (const pr of pairs) {
    if (usedL.has(pr.li) || usedV.has(pr.vi)) continue;
    usedL.add(pr.li); usedV.add(pr.vi);
    types[labels[pr.li].text] = pool[pr.vi].v;
  }
  // 값을 못 찾은 라벨은 0 (막대가 없는 항목)
  labels.forEach((l, li) => { if (!usedL.has(li)) types[l.text] = 0; });

  const total = Object.values(types).reduce((a, b) => a + b, 0);
  return {types, total, matched: labels.length};
}

// 시술별 매출집계 검산 — 담당직원별과 달리 할인금액이 없다.
function dsVerifyProcedure(rows, total) {
  const w = [];
  const n = (v) => Math.round(Number(v) || 0);
  const all = Object.entries(rows);
  for (const [name, r] of all) {
    if (n(r.taxFree) + n(r.vat) !== n(r.taxFreeGross)) {
      w.push(`시술 ${name}: 과세비급여+부가세 ≠ 과세비급여 총금액`);
    }
    if (n(r.nonTaxFree) + n(r.taxFreeGross) + n(r.copay) !== n(r.copaySum)) {
      w.push(`시술 ${name}: 비과세+과세총액+급여본부금 ≠ 본부금합`);
    }
    if (n(r.copaySum) + n(r.claim) - n(r.support) !== n(r.totalSales)) {
      w.push(`시술 ${name}: 본부금합+급여청구액−지원금 ≠ 총매출액`);
    }
  }
  if (total) {
    for (const col of ['count'].concat(DS_PROC_COLS)) {
      const sum = all.reduce((acc, [, r]) => acc + n(r[col]), 0);
      if (sum !== n(total[col])) w.push(`시술 합계(${col})가 각 행의 합과 다릅니다`);
    }
  }
  return w;
}

/**
 * 어떤 화면을 찍었는지 판별한다.
 *
 * 화면 전체를 찍으면 위쪽 탭(일일결산·환자별·시술별·담당의별·담당직원별)과
 * 라디오 버튼(성별·진료구분별·담당의별…)에 온갖 이름이 다 들어온다. 그래서
 * 키워드만 세면 전부 뒤섞인다. 표 제목 "○○별 매출집계" 한 줄만 본다.
 * 제목을 못 찾으면 null 을 돌려 경고를 띄우지 않는다 (슬롯은 사용자가 고른다).
 */
// 표 한 종류를 읽어 "블록" 하나로 만든다. 못 읽으면 null.
function dsBlock(kind, wordRows) {
  if (kind === 'payment') {
    const p = dsParsePayment(wordRows);
    if (!(p.matched >= 6 && Object.keys(p.rows).length >= 4)) return null;
    return {kind, payment: {rows: p.rows, notes: p.notes},
      warnings: dsVerifyPayment(p.rows, p.notes)};
  }
  if (kind === 'patients') {
    const pt = dsParsePatients(wordRows);
    if (!Object.keys(pt.types).length) return null;
    return {kind, patients: {types: pt.types, total: pt.total}, warnings: []};
  }
  if (kind === 'procedure') {
    const pc = dsParseSales(wordRows, DS_PROC_COLS);
    if (!Object.keys(pc.staff).length) return null;
    return {kind, procedure: {rows: pc.staff, total: pc.total},
      warnings: dsVerifyProcedure(pc.staff, pc.total)};
  }
  const sa = dsParseSales(wordRows, DS_SALES_COLS);
  if (!Object.keys(sa.staff).length) return null;
  return {kind, sales: {rows: sa.staff, total: sa.total},
    warnings: dsVerifySales(sa.staff, sa.total, kind === 'doctor' ? '담당의' : '담당직원')};
}

/**
 * 사진 한 장에서 읽을 수 있는 표를 전부 뽑는다.
 *
 * 화면을 통째로 캡처하면 한 장에 표가 둘 이상 들어올 수 있다(일일결산 화면에
 * 수납 구분표와 보험유형별 그래프가 같이 뜨는 식). 각 파서는 자기 표의 행만
 * 골라내므로 같은 wordRows 위에 그냥 다 돌려도 서로 섞이지 않는다.
 *  · 수납 구분표 — 정해진 행 라벨(현금·카드…)이 있어야 매칭
 *  · 매출집계    — "이름 (건수)" 행. 수납 구분표 행에는 (건수)가 없어 안 걸린다
 *  · 환자 수 그래프 — 보험유형 이름이 둘 이상 있을 때만 (담당의별 교차표의
 *    "15건/15명" 에 오작동하지 않도록 하는 안전장치)
 * 매출집계는 제목이 정확히 하나일 때만 읽는다 — 두 표가 한 화면에 있으면
 * 행이 섞이므로 아예 건드리지 않는다.
 */
function dsExtractAll(wordRows, lines) {
  const out = [];
  const all = lines.join(' ').replace(/\s/g, '');

  if (/보험본인부담금|수납금액합계/.test(all)) {
    const b = dsBlock('payment', wordRows);
    if (b) out.push(b);
  }

  const titles = new Set();
  for (const line of lines) {
    const m = String(line).match(/([가-힣]{1,6})별\s*매출집계/);
    if (m) titles.add(m[1]);
  }
  if (titles.size === 1) {
    const kind = {시술: 'procedure', 담당의: 'doctor', 담당직원: 'staff'}[[...titles][0]];
    if (kind) {
      const b = dsBlock(kind, wordRows);
      if (b) out.push(b);
    }
  }

  const ptHits = ['건강보험', '의료급여', '자동차보험', '일반보험', '산재보험']
    .filter((t) => all.includes(t)).length;
  if (ptHits >= 2) {
    const b = dsBlock('patients', wordRows);
    if (b) out.push(b);
  }
  return out;
}

function dsDetectKind(lines) {
  for (const line of lines) {
    const m = String(line).match(/([가-힣]{1,6})별\s*매출집계/);
    if (!m) continue;
    if (m[1] === '시술') return 'procedure';
    if (m[1] === '담당의') return 'doctor';
    if (m[1] === '담당직원') return 'staff';
  }
  const all = lines.join(' ').replace(/\s/g, '');
  if (/보험본인부담금|수납금액합계/.test(all)) return 'payment';
  // 보험유형별 환자 수 그래프 — 유형 이름이 둘 이상 + 표가 아닌 것
  const ptHits = ['건강보험', '의료급여', '자동차보험', '일반보험', '산재보험']
    .filter((t) => all.includes(t)).length;
  if (ptHits >= 2 && !/매출집계|본부금합/.test(all)) return 'patients';
  return null;
}

exports.ocrDailySales = onCall(
  // 메모리 1GiB: ocrReceipt 와 같은 이유(#170). base64 문자열(최대 11MB)과
  // JSON.stringify 사본, Vision 응답이 동시에 올라간다. 이쪽은 한 장에서
  // 파서를 최대 넷까지 돌려 더 무거우니 같은 여유를 준다.
  {region: 'asia-northeast3', cors: true, memory: '1GiB', timeoutSeconds: 120},
  async (request) => {
   try {
    if (!request.auth) {
      throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
    }
    const b64 = String((request.data && request.data.imageBase64) || '')
      .replace(/^data:image\/\w+;base64,/, '');
    if (!b64) throw new HttpsError('invalid-argument', '이미지가 없습니다.');
    if (b64.length > 11 * 1024 * 1024) {
      throw new HttpsError('invalid-argument', '이미지가 너무 큽니다. 더 작게 잘라서 올려주세요.');
    }
    const wantKind = String((request.data && request.data.kind) || '') || null;

    let token;
    try {
      const {GoogleAuth} = require('google-auth-library');
      const auth = new GoogleAuth({scopes: ['https://www.googleapis.com/auth/cloud-platform']});
      token = await auth.getAccessToken();
    } catch (e) {
      logger.error('ocrDailySales auth 실패', e);
      throw new HttpsError('internal', 'OCR 인증에 실패했습니다.');
    }

    let visionJson;
    try {
      const res = await fetch('https://vision.googleapis.com/v1/images:annotate', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
        body: JSON.stringify({
          requests: [{
            image: {content: b64},
            features: [{type: 'DOCUMENT_TEXT_DETECTION'}],
            imageContext: {languageHints: ['ko', 'en']},
          }],
        }),
      });
      visionJson = await res.json();
      if (!res.ok) {
        const msg = (visionJson && visionJson.error && visionJson.error.message) || `HTTP ${res.status}`;
        logger.error('Vision API 오류', msg);
        if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) {
          throw new HttpsError('failed-precondition',
            'Cloud Vision API 가 아직 활성화되지 않았습니다. GCP 콘솔에서 lumiclinic-c1a95 프로젝트에 Vision API 를 켜주세요.');
        }
        throw new HttpsError('internal', 'OCR 실패: ' + msg);
      }
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      logger.error('ocrDailySales 호출 실패', e);
      throw new HttpsError('internal', 'OCR 호출에 실패했습니다: ' + e.message);
    }

    const r = (visionJson.responses && visionJson.responses[0]) || {};
    if (r.error && r.error.message) throw new HttpsError('internal', 'OCR 실패: ' + r.error.message);
    if (!r.fullTextAnnotation) {
      return {ok: false, reason: '이미지에서 글자를 찾지 못했습니다.', kind: wantKind, lines: []};
    }

    let wordRows = null;
    try {
      wordRows = layoutWordRows(r.fullTextAnnotation);
    } catch (e) {
      logger.warn('layoutWordRows 실패', e);
    }
    if (!wordRows || !wordRows.length) {
      return {ok: false, reason: '표를 읽지 못했습니다. 표 전체가 나오게 다시 찍어주세요.',
        kind: wantKind, lines: []};
    }
    const lines = wordRows.map((row) => row.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    // 표 종류를 지정해 부르면 그것만, 아니면 한 장에서 읽히는 걸 전부 돌려준다.
    let blocks;
    if (wantKind) {
      const b = dsBlock(wantKind, wordRows);
      blocks = b ? [b] : [];
    } else {
      blocks = dsExtractAll(wordRows, lines);
    }

    const warnings = blocks.reduce((acc, b) => acc.concat(b.warnings || []), []);
    const who = request.auth.token.email || request.auth.uid;
    logger.info(`ocrDailySales by ${who}: blocks=[${blocks.map((b) => b.kind).join(',')}] ` +
      `warn=${warnings.length}`);

    if (!blocks.length) {
      return {
        ok: false, kind: null, blocks: [], warnings: [], lines,
        reason: wantKind
          ? '표를 읽지 못했습니다. 표 전체가 화면에 나오게 다시 캡처해주세요.'
          : '아는 표를 찾지 못했습니다. 마감결산 화면 전체가 나오게 다시 캡처해주세요.',
      };
    }

    // 예전 호출부 호환 — 첫 블록의 내용을 최상위에도 실어 준다
    const first = blocks[0];
    return {
      ok: true, kind: first.kind, blocks, warnings, lines, reason: null,
      payment: first.payment || null,
      sales: first.sales || null,
      procedure: first.procedure || null,
      patients: first.patients || null,
    };
   } catch (e) {
    // HttpsError 는 사유가 이미 담겨 있으니 그대로 올린다.
    if (e instanceof HttpsError) throw e;
    // 그 밖의 예외를 그냥 두면 클라이언트에는 사유 없는 'internal' 만 뜬다.
    // 표 파서는 정규식·DP 정렬이 많아 예상 못 한 입력에서 터질 여지가 있으니
    // 무엇이 터졌는지 화면에서 바로 보이게 사유를 붙여 올린다.
    logger.error('ocrDailySales 예기치 못한 오류', {
      message: e && e.message,
      stack: e && e.stack,
      kind: (request.data && request.data.kind) || null,
      bytes: String((request.data && request.data.imageBase64) || '').length,
    });
    throw new HttpsError('internal', 'OCR 처리 중 오류: ' + ((e && e.message) || e));
   }
  }
);

// ══════════════════════════════════════════════════════════════════
//  🩺 홈페이지 진료 캘린더용 — 원장 휴진(승인 연차) 읽기 전용 피드 (.ics / JSON)
//  목적: 홈페이지(정적 HTML·Vercel)가 매일 새벽 GitHub Actions 로 pull →
//        "○○ 원장 휴진" 표시. 단방향·읽기 전용(쓰기·새 컬렉션 없음).
//  원천: leaveRequests(승인된 건) + employees. admin SDK 로 읽기만 함.
//  대상: config/publicFeed.doctors(직원ID 배열) 지정 시 그 원장만,
//        없으면 employees.role === 'doctor' 전원.
//  보안(선택): config/publicFeed.token 이 설정돼 있으면 ?key=<token> 필요
//             (미설정 시 공개 — 데이터는 '이름+휴진날짜'뿐).
//  유형: 전일 부재(연차·병가·경조사·오프 등)만 '휴진'. 반차는 기본 제외
//        (half=1 또는 config.includeHalf=true 로 포함). 오프 제외는
//        config.excludeOff=true.
//  형식: ?format=json → JSON, 그 외 → text/calendar(.ics)
//  URL:  https://asia-northeast3-lumiclinic-c1a95.cloudfunctions.net/doctorClosures
// ══════════════════════════════════════════════════════════════════
function _shiftYmd(ymd, days) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}
function _icsEsc(s) {
  return String(s).replace(/([\;,])/g, '\\$1').replace(/\n/g, '\\n');
}
function _serveClosures(req, res, items) {
  const fmt = String((req.query && req.query.format) || '').toLowerCase();
  res.set('Cache-Control', 'public, max-age=1800');
  if (fmt === 'json') {
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.status(200).send(JSON.stringify({
      updatedAt: new Date().toISOString(),
      closures: items.map((it) => ({
        date: it.date,
        doctor: it.name,
        label: it.name + ' 원장 휴진' + (it.half ? ' (반차)' : ''),
        half: it.half,
      })),
    }));
    return;
  }
  const dtstamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//LUMI Clinic//Doctor Closures//KO',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:루미의원 원장 휴진',
    'X-WR-TIMEZONE:Asia/Seoul',
  ];
  items.forEach((it) => {
    const start = it.date.replace(/-/g, '');
    const end = _shiftYmd(it.date, 1).replace(/-/g, ''); // all-day DTEND is exclusive
    const uid = 'lumi-' + it.date + '-' + Buffer.from(it.name).toString('hex') + '@lumiclinic.co.kr';
    const summary = it.name + ' 원장 휴진' + (it.half ? ' (반차)' : '');
    lines.push('BEGIN:VEVENT', 'UID:' + uid, 'DTSTAMP:' + dtstamp,
      'DTSTART;VALUE=DATE:' + start, 'DTEND;VALUE=DATE:' + end,
      'SUMMARY:' + _icsEsc(summary), 'TRANSP:TRANSPARENT', 'END:VEVENT');
  });
  lines.push('END:VCALENDAR');
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  res.status(200).send(lines.join('\r\n'));
}
exports.doctorClosures = onRequest(
  {region: 'asia-northeast3', cors: true},
  async (req, res) => {
    try {
      const db = admin.firestore();
      const cfgSnap = await db.collection('config').doc('publicFeed').get();
      const cfg = (cfgSnap.exists && cfgSnap.data()) || {};
      // 토큰 보호(설정된 경우에만)
      if (cfg.token) {
        const key = String((req.query && req.query.key) || req.get('x-feed-key') || '');
        if (key !== String(cfg.token)) { res.status(401).send('unauthorized'); return; }
      }
      // 대상 원장 ID + 이름
      const nameOf = {};
      let doctorIds = Array.isArray(cfg.doctors) ? cfg.doctors.filter(Boolean) : [];
      if (doctorIds.length) {
        const snaps = await Promise.all(doctorIds.map((id) => db.collection('employees').doc(id).get()));
        snaps.forEach((d) => { if (d.exists) nameOf[d.id] = (d.data().name) || d.id; });
      } else {
        const empSnap = await db.collection('employees').where('role', '==', 'doctor').get();
        empSnap.forEach((d) => { doctorIds.push(d.id); nameOf[d.id] = (d.data().name) || d.id; });
      }
      if (!doctorIds.length) { _serveClosures(req, res, []); return; }

      const includeHalf = String((req.query && req.query.half) || '') === '1' || cfg.includeHalf === true;
      const excludeOff = cfg.excludeOff === true;
      const today = _kstToday();
      const lo = _shiftYmd(today, -30);
      const hi = _shiftYmd(today, 400);

      const items = [];
      for (let i = 0; i < doctorIds.length; i += 10) {
        const chunk = doctorIds.slice(i, i + 10);
        const snap = await db.collection('leaveRequests').where('employeeId', 'in', chunk).get();
        snap.forEach((doc) => {
          const r = doc.data();
          if (!r || !Array.isArray(r.dates)) return;
          const type = String(r.type || '');
          const half = type.includes('반차');
          if (half && !includeHalf) return;
          if (type === '오프' && excludeOff) return;
          const name = nameOf[r.employeeId] || r.employeeName || r.employeeId;
          r.dates.forEach((d) => {
            const dateStr = String(d);
            const st = (r.dateStatuses && r.dateStatuses[dateStr] && r.dateStatuses[dateStr].status) || r.status || 'pending';
            if (st !== 'approved') return;
            if (dateStr < lo || dateStr > hi) return;
            items.push({date: dateStr, name, half});
          });
        });
      }
      items.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
      const seen = new Set();
      const dedup = [];
      items.forEach((it) => {
        const k = it.name + '|' + it.date;
        if (seen.has(k)) return;
        seen.add(k);
        dedup.push(it);
      });
      _serveClosures(req, res, dedup);
    } catch (e) {
      logger.error('doctorClosures error', e);
      res.status(500).send('error');
    }
  }
);
