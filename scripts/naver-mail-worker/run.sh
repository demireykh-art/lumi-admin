#!/bin/bash
# 📧 네이버 예약 메일 워커 — launchd(kr.co.lumiclinic.naver-mail-sync) 가 5분마다 부른다. docs/naver-mail-sync.md
#   설정은 ~/lumi/secrets/naver-mail-sync.env (git 밖, chmod 600):
#     GMAIL_AUTH=keychain            # keychain(B) | sa(A)
#     GMAIL_SA=~/lumi/secrets/gmail-staff-sa.json   # A 일 때만
#     FIREBASE_SA=~/lumi-svc.json    # 비우면 Firestore 없이 파싱 미리보기만
#     MODE=dry-run                   # dry-run(기본) | apply  ← apply 는 원장님 확인 + naverMailSync/state.allowApply=true 둘 다 필요
#     DAYS=3
set -euo pipefail
ENV_FILE="${NAVER_MAIL_ENV:-$HOME/lumi/secrets/naver-mail-sync.env}"
[ -f "$ENV_FILE" ] && source "$ENV_FILE"
cd "$(dirname "$0")"
ARGS=("--days=${DAYS:-3}")
if [ "${GMAIL_AUTH:-keychain}" = "sa" ]; then ARGS+=("--gmail-sa=${GMAIL_SA:?GMAIL_SA 필요}"); else ARGS+=("--gmail-keychain"); fi
[ -n "${FIREBASE_SA:-}" ] && ARGS+=("--service-account=${FIREBASE_SA}")
[ "${MODE:-dry-run}" = "apply" ] && ARGS+=("--apply")
echo "=== $(date '+%Y-%m-%d %H:%M:%S') naver-mail-sync ${MODE:-dry-run} ==="
exec /usr/local/bin/node worker.mjs "${ARGS[@]}"
