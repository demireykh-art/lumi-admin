/* 📲 통합앱 백그라운드 푸시 서비스워커
   · 🌙 퇴근 마감 미완료(관리자, Phase 2) — data.type 'closing' | 'missedCheckout' | 없음 → 예전 그대로
   · 💬 상담 CRM 새 문의(lumi-crm 2/2) — data.type 'crm_inquiry', data.badgeCount(절대값 문자열) → 알림 + 아이콘 배지
   staff.lumiclinic.co.kr / lumi-staff.vercel.app 루트에서 서빙됨 (scope: '/'). */
importScripts('https://www.gstatic.com/firebasejs/10.7.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.7.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyDnkKNXNnDVlcPd5Y1fl59YysdeEZi7uJU',
  authDomain: 'lumiclinic-c1a95.firebaseapp.com',
  projectId: 'lumiclinic-c1a95',
  storageBucket: 'lumiclinic-c1a95.firebasestorage.app',
  messagingSenderId: '901456209944',
  appId: '1:901456209944:web:f287418cd0541f324d3b6d',
});

const messaging = firebase.messaging();

const CRM_LINK = 'https://staff.lumiclinic.co.kr/staff.html?open=crm';

// 아이콘 배지 (iOS 16.4+ 홈 화면 웹앱 · 알림 권한 허용 시). 실패해도 알림 표시는 막지 않는다.
function _applyBadge(raw) {
  try {
    var c = Math.max(0, Math.floor(Number(raw) || 0));
    var t = (typeof self.registration.setAppBadge === 'function') ? self.registration
          : (self.navigator && typeof self.navigator.setAppBadge === 'function') ? self.navigator : null;
    if (!t) return Promise.resolve();
    if (c > 0) return Promise.resolve(t.setAppBadge(c)).catch(function () {});
    var clr = t.clearAppBadge ? t.clearAppBadge.bind(t) : null;
    return (clr ? Promise.resolve(clr()) : Promise.resolve(t.setAppBadge(0))).catch(function () {});
  } catch (e) { return Promise.resolve(); }
}

messaging.onBackgroundMessage((payload) => {
  const d = (payload && payload.data) || {};
  const n = (payload && payload.notification) || {};
  if (d.type === 'crm_inquiry') {
    // ⚠️ payload.notification 이 있으면 Firebase SDK 가 이 핸들러 호출 전에 이미 알림을 띄운다
    //    (클릭 시 webpush.fcmOptions.link 로 이동). 여기서 또 띄우면 같은 문의가 두 번 뜬다.
    //    → notification 없는 data 전용 메시지일 때만 직접 띄운다. 어느 경우든 알림은 반드시 1건 표시된다
    //      (iOS 는 알림 없는 푸시를 silent push 로 보고 구독을 지운다).
    const jobs = [];
    if (!payload || !payload.notification) {
      jobs.push(self.registration.showNotification(d.title || '💬 새 문의', {
        body: d.body || '',
        icon: '/favicon.png',
        badge: '/favicon.png',
        tag: 'lumi-crm-inquiry',
        data: {type: 'crm_inquiry', link: d.link || CRM_LINK},
      }));
    }
    jobs.push(_applyBadge(d.badgeCount));
    return Promise.allSettled(jobs);
  }
  // 🌙 기존 마감 푸시 — 예전과 똑같이 (배지 건드리지 않음)
  self.registration.showNotification(n.title || '🌙 마감 미완료', {
    body: n.body || '',
    icon: '/favicon.png',
    badge: '/favicon.png',
    data: {link: 'https://staff.lumiclinic.co.kr/staff.html'},
  });
});

// 알림 클릭 시 통합앱 열기 (문의 알림은 ?open=crm → 통합앱이 로그인 후 CRM 탭을 연다)
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) ||
    'https://staff.lumiclinic.co.kr/staff.html';
  event.waitUntil(clients.openWindow(link));
});
