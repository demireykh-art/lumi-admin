/**
 * 자원 기반 동적 예약판 — 확정 레시피 상수 (섀도우 모드, 2026-12-24)
 *   원천: 구글시트 「루미의원 수가표 (원본)」 › 예약자원_설계 탭 (원장님 2026-12-23 23:00 ~ 2026-12-24 00:12 확정).
 *   코드는 시트를 실시간으로 읽지 않는다. 수치를 바꾸면 이 파일만 고치고 node --test test/booking 으로 확인.
 *
 *   phases = { prep 간호 준비, consult 원장 상담, anesthesia 마취/대기(인력 FREE · 공간만), procedure 시술/관리, after 후처치/안내 }
 *   occ    = 실점유(분) { doctor, nurse, skin } — 시트 값 그대로. 엔진은 lead 별 구간 배치로 같은 값을 만든다(테스트가 비교).
 *   lead   = 'doctor'(원장 진료) | 'skin'(피부팀) | 'iv'(간호팀 항노화) | 'aux'(공통 보조 · 남는 인력)
 *   rooms  = 가능 공간 id 배열 | 'ALL'(보톡스 단독 — 공간 제약 없음)
 *   draft  = 원장님 미확정(초안) — 계산에는 쓰고 결과에 「초안」 표기
 */
(function (root) {
  'use strict';
  var ROOMS = [
    { id: 'clinic_yoo', name: '진료실(유경훈)', count: 1, doctor: '유경훈' },
    { id: 'clinic_kim', name: '진료실(김민정)', count: 1, doctor: '김민정' },
    { id: 'proc', name: '시술실', count: 1 },
    { id: 'surgery', name: '수술실', count: 1 },
    { id: 'erbium', name: '어븀실', count: 1 },
    { id: 'laser', name: '레이저실', count: 1 },
    { id: 'repot', name: '리팟실', count: 1 },
    { id: 'skinroom', name: '피부관리실', count: 4 },   // 4인실 = 베드 4
    { id: 'vip', name: 'VIP실', count: 1 },
    { id: 'ivroom', name: '수액실', count: 1 },
    { id: 'inject', name: '주사실', count: 1 }
    // 5층 회복 공간: 없음(확정) — 회복·후관리는 리팟실·피부관리실·VIP실·수액실
  ];
  function P(prep, consult, anesthesia, procedure, after) {
    return { prep: prep, consult: consult, anesthesia: anesthesia, procedure: procedure, after: after };
  }
  function O(doctor, nurse, skin) { return { doctor: doctor, nurse: nurse, skin: skin }; }
  var R = [
    { id: 'filler', no: 1, name: '필러', aliases: ['필러', '지셀르', '아말리안', '벨로테로'], lead: 'doctor', rooms: ['proc'], phases: P(10, 10, 20, 20, 5), total: 65, occ: O(30, 15, 0) },
    { id: 'pointcollagen', no: 2, name: '포인트콜라겐', aliases: ['포인트콜라겐', '매쿰', 'plla'], lead: 'doctor', rooms: ['proc'], phases: P(10, 10, 20, 20, 5), total: 65, occ: O(30, 15, 0) },
    { id: 'threadlift', no: 3, name: '실리프팅', aliases: ['실리프팅', '이마실', '팔자실', '마리오넷', '미니실', '풀페이스'], lead: 'doctor', rooms: ['proc'], phases: P(10, 10, 0, 30, 5), total: 55, occ: O(40, 15, 0) },
    { id: 'botox', no: 4, name: '보톡스', aliases: ['보톡스', '코어톡스', '제오민', '플래닝톡스', '톡신'], lead: 'doctor', rooms: 'ALL', phases: P(5, 5, 0, 5, 5), total: 20, occ: O(10, 10, 0), note: '단독 시 공간 제약 없음(모든 공간)' },
    { id: 'sebaceous', no: 5, name: '피지선증식증', aliases: ['피지선증식증', '피지선'], lead: 'doctor', rooms: ['proc', 'erbium'], doctorOnly: '유경훈', deposit: true, phases: P(5, 5, 20, 30, 5), total: 65, occ: O(35, 10, 0) },
    { id: 'flatwart', no: 6, name: '편평사마귀', aliases: ['편평사마귀', '편평'], lead: 'doctor', rooms: ['proc', 'erbium'], phases: P(5, 5, 20, 30, 5), total: 65, occ: O(35, 10, 0) },
    { id: 'microincision', no: 7, name: '미세절개술', aliases: ['미세절개술', '미세절개'], lead: 'doctor', rooms: ['surgery'], phases: P(5, 5, 0, 20, 5), total: 35, occ: O(25, 10, 0) },
    { id: 'winer', no: 8, name: '위너확장구멍(미세절개술)', aliases: ['위너확장구멍', '위너'], lead: 'doctor', rooms: ['surgery'], phases: P(5, 5, 0, 20, 5), total: 35, occ: O(25, 10, 0), note: '진단명 → 시술명 미세절개술, 같은 레시피' },
    { id: 'melasma', no: 9, name: '기미', aliases: ['기미', '난치성기미', '듀얼토닝', '토닝'], lead: 'doctor', rooms: ['laser'], phases: P(5, 10, 0, 15, 5), total: 35, occ: O(25, 10, 0) },
    { id: 'spots', no: 10, name: '잡티', aliases: ['잡티', '딱지레이저', '카본', '모공토닝'], lead: 'doctor', rooms: ['laser'], phases: P(5, 5, 0, 15, 5), total: 30, occ: O(20, 10, 0) },
    { id: 'pico', no: 11, name: '피코', aliases: ['피코', 'bbl피코'], lead: 'doctor', rooms: ['laser'], phases: P(5, 5, 0, 15, 5), total: 30, occ: O(20, 10, 0) },
    { id: 'repot', no: 14, name: '리팟', aliases: ['리팟', 'bbl리팟'], lead: 'doctor', rooms: ['repot'], phases: P(5, 5, 0, 10, 5), total: 25, occ: O(15, 10, 0) },
    { id: 'bbl', no: 12, name: 'BBL', aliases: ['bbl', 'bblhero', '비비엘'], lead: 'doctor', rooms: ['laser', 'repot', 'vip', 'ivroom'], phases: P(5, 5, 0, 15, 5), total: 30, occ: O(20, 10, 0) },
    { id: 'sylfirm', no: 13, name: '실펌', aliases: ['실펌', '엑소펌'], lead: 'doctor', rooms: ['laser', 'repot'], phases: P(10, 5, 20, 20, 5), total: 60, occ: O(25, 15, 0) },
    { id: 'fineshot', no: 15, name: '파인샷', aliases: ['파인샷'], lead: 'doctor', rooms: ['vip', 'ivroom'], deposit: true, phases: P(5, 10, 0, 30, 5), total: 50, occ: O(40, 10, 0) },
    { id: 'density', no: 16, name: '덴서티', aliases: ['덴서티'], lead: 'doctor', rooms: ['vip', 'ivroom'], phases: P(10, 10, 0, 30, 5), total: 55, occ: O(40, 15, 0) },
    { id: 'cb1', no: 17, session: '1', name: '클리어밸런스 1회차', aliases: [], lead: 'doctor', rooms: ['skinroom', 'vip', 'ivroom'], phases: P(5, 5, 20, 15, 5), total: 50, occ: O(20, 10, 0) },
    { id: 'cb3', no: 17, session: '3', name: '클리어밸런스 3회차', aliases: [], lead: 'doctor', rooms: ['skinroom', 'vip', 'ivroom'], phases: P(5, 5, 0, 10, 5), total: 25, occ: O(15, 10, 0) },
    { id: 'cb24', no: 17, session: '2·4', name: '클리어밸런스 2·4회차(압출관리)', aliases: [], lead: 'skin', rooms: ['vip', 'skinroom', 'ivroom'], phases: P(0, 0, 0, 40, 5), total: 45, occ: O(0, 0, 45), note: '27번과 같은 행 · 원장 0 · 피부팀 근무일이면 가능' },
    { id: 'skinbooster', no: 18, name: '스킨부스터', aliases: ['스킨부스터', '리쥬란', '리투오', 'sbc', 'pn'], lead: 'doctor', rooms: ['laser', 'repot', 'erbium', 'proc', 'ivroom', 'vip'], phases: P(5, 5, 20, 15, 5), total: 50, occ: O(20, 10, 0) },
    { id: 'juvegen', no: 19, name: '쥬브젠', aliases: ['쥬브젠', '자가진피'], lead: 'doctor', rooms: ['proc'], phases: P(5, 5, 20, 15, 5), total: 50, occ: O(20, 10, 0) },
    { id: 'tattoo', no: 20, name: '문신제거', aliases: ['문신제거', '문신', '눈썹문신', '레터링'], lead: 'doctor', rooms: ['laser'], phases: P(5, 5, 20, 10, 5), total: 45, occ: O(15, 10, 0) },
    { id: 'hair', no: 21, name: '제모', aliases: ['제모', '노블'], lead: 'doctor', rooms: ['laser'], phases: P(5, 5, 20, 10, 5), total: 45, occ: O(15, 10, 0) },
    { id: 'scar', no: 22, name: '흉터', aliases: ['흉터', '튼살', '여드름흉터'], lead: 'doctor', rooms: ['laser', 'erbium', 'proc'], phases: P(5, 10, 20, 15, 5), total: 55, occ: O(25, 10, 0) },
    { id: 'hydra', no: 23, name: '하이드라페이셜', aliases: ['하이드라페이셜', '하이드라'], lead: 'skin', rooms: ['vip'], phases: P(0, 0, 0, 50, 5), total: 55, occ: O(0, 0, 55) },
    { id: 'ldm', no: 24, name: 'LDM 트리플 · 라라필 관리', aliases: ['ldm', '라라필', '케어관리'], lead: 'skin', rooms: ['vip', 'skinroom', 'ivroom'], phases: P(0, 0, 0, 30, 5), total: 35, occ: O(0, 0, 35) },
    { id: 'iv', no: 25, name: '수액', aliases: ['수액', 'iv', '테라피'], lead: 'iv', rooms: ['ivroom', 'vip'], phases: P(5, 0, 0, 30, 5), total: 40, occ: O(0, 40, 0) },
    { id: 'inject', no: 26, name: '항노화 주사', aliases: ['항노화주사', '백옥', '아르기닌', '간호주사'], lead: 'iv', rooms: ['inject', 'ivroom', 'vip'], phases: P(5, 0, 0, 5, 5), total: 15, occ: O(0, 15, 0) },
    { id: 'fordyce', no: null, name: '포다이스반', aliases: ['포다이스반', '포다이스', '입술포다이스', '씨크릿포다이스'], lead: 'doctor', rooms: ['proc'], doctorOnly: '유경훈', phases: P(5, 15, 20, 25, 5), total: 70, occ: O(40, 10, 0), note: '실측 · 마취 20분 베드만 점유' },
    { id: 'numbing', no: null, name: '연고마취', aliases: ['연고마취'], lead: 'aux', rooms: ['skinroom', 'vip', 'ivroom'], draft: true, phases: P(5, 0, 20, 0, 5), total: 30, occ: O(0, 10, 0) },
    { id: 'recovery', no: null, name: '회복 및 후관리', aliases: ['회복', '후관리'], lead: 'aux', rooms: ['repot', 'skinroom', 'vip', 'ivroom'], draft: true, staffless: true, phases: P(0, 0, 0, 20, 5), total: 25, occ: O(0, 0, 0) },
    { id: 'protrusion', no: null, name: '돌출 질환', aliases: ['돌출', '일반사마귀', '비립종', '쥐젖', '한관종', '사마귀'], lead: 'doctor', rooms: ['erbium', 'proc'], draft: true, phases: P(5, 5, 20, 10, 5), total: 45, occ: O(15, 10, 0), note: '공간 확인필요(어븀실/시술실 추정)' }
  ];
  // 27번 = 17번 클리어밸런스 2·4회차와 같은 행 → 별도 레시피 없이 cb24 로 연결(번호만 남김)
  var ALIAS_NO = { 27: 'cb24', 8: 'winer' };
  // 트랙별 대체 레시피 — 예약 시술명을 레시피에 못 붙일 때(기존 예약 점유 추정용, 결과에 '추정' 표시)
  var FALLBACK = {
    yoo: { id: 'fb_doctor', name: '진료(시술 미상)', lead: 'doctor', rooms: [], phases: P(0, 0, 0, 30, 0), total: 30, occ: O(30, 0, 0), fallback: true },
    kim: { id: 'fb_doctor', name: '진료(시술 미상)', lead: 'doctor', rooms: [], phases: P(0, 0, 0, 30, 0), total: 30, occ: O(30, 0, 0), fallback: true },
    care: { id: 'fb_iv', name: '관리·수액(미상)', lead: 'iv', rooms: [], phases: P(0, 0, 0, 30, 0), total: 30, occ: O(0, 30, 0), fallback: true },
    skin: { id: 'fb_skin', name: '피부관리(미상)', lead: 'skin', rooms: [], phases: P(0, 0, 0, 30, 0), total: 30, occ: O(0, 0, 30), fallback: true },
    iv: { id: 'fb_iv', name: '항노화(미상)', lead: 'iv', rooms: [], phases: P(0, 0, 0, 30, 0), total: 30, occ: O(0, 30, 0), fallback: true }
  };
  var api = { VERSION: '2026-12-24', SOURCE: '예약자원_설계 (18IfeXLaZ3iDUQ6uv3axjWPzqzj4wZCS6T9Shq8-mvok · gid 2008212913)', ROOMS: ROOMS, RECIPES: R, ALIAS_NO: ALIAS_NO, FALLBACK: FALLBACK };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ResourceRecipes = api;
})(typeof window !== 'undefined' ? window : this);
