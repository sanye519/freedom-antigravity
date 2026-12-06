#!/usr/bin/env bash
set -u

# Freedom Antigravity — macOS / Linux 轻量自守护启动脚本
# 用法:
#   ./run.sh            前台守护运行（端口掉线自动拉起）
#   ./run.sh --daemon   后台常驻运行，日志写入 logs/
#   ./run.sh --stop     停止后台守护与当前服务实例

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

LOG_DIR="$ROOT_DIR/logs"
mkdir -p "$LOG_DIR"
PID_FILE="$LOG_DIR/supervisor.pid"

MODE="foreground"
case "${1:-}" in
  --daemon|-d) MODE="daemon" ;;
  --stop) MODE="stop" ;;
  --child) MODE="foreground" ;;
  -h|--help)
    cat <<'EOF'
用法: ./run.sh [--daemon | --stop]
  (默认)       前台守护运行，自动拉起异常退出的 server.mjs
  --daemon/-d  后台守护运行，日志保存至 logs/
  --stop       停止正在运行的守护进程与服务
EOF
    exit 0
    ;;
esac

if [[ "$MODE" == "stop" ]]; then
  if [[ -f "$PID_FILE" ]]; then
    SUP_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [[ -n "$SUP_PID" ]] && kill -0 "$SUP_PID" 2>/dev/null; then
      kill "$SUP_PID" 2>/dev/null || true
      echo "已停止守护进程 (PID $SUP_PID)"
    fi
    rm -f "$PID_FILE"
  fi
  PORT_CFG="$(grep -E '^AGY_ACP_PORT=' .env 2>/dev/null | head -n1 | cut -d= -f2- | tr -d '[:space:]' || true)"
  PORT="${AGY_ACP_PORT:-${PORT_CFG:-7791}}"
  if command -v lsof >/dev/null 2>&1; then
    PIDS="$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
    for p in $PIDS; do
      kill "$p" 2>/dev/null || true
    done
  fi
  echo "服务已停止。"
  exit 0
fi

if [[ "$MODE" == "daemon" ]]; then
  if [[ -f "$PID_FILE" ]]; then
    OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [[ -n "$OLD_PID" ]] && kill -0 "$OLD_PID" 2>/dev/null; then
      echo "Freedom Antigravity 守护进程已在运行 (PID $OLD_PID)。"
      exit 0
    fi
  fi
  STAMP="$(date +%F)"
  nohup "$0" --child >>"$LOG_DIR/supervisor-$STAMP.log" 2>&1 &
  NEW_PID=$!
  echo "$NEW_PID" > "$PID_FILE"
  echo "Freedom Antigravity 已在后台启动 (PID $NEW_PID)，日志位于 logs/。"
  exit 0
fi

# 防止受环境里的全局 HTTP_PROXY 干扰回环健康检查；代理走 AGY_PROXY 配置
unset http_proxy https_proxy no_proxy HTTP_PROXY HTTPS_PROXY NO_PROXY || true

if [[ -f "$PID_FILE" ]]; then
  EXISTING_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [[ -n "$EXISTING_PID" && "$EXISTING_PID" != "$$" ]] && kill -0 "$EXISTING_PID" 2>/dev/null; then
    echo "已有守护进程在运行 (PID $EXISTING_PID)，退出。"
    exit 0
  fi
fi
echo "$$" > "$PID_FILE"

PORT_CFG="$(grep -E '^AGY_ACP_PORT=' .env 2>/dev/null | head -n1 | cut -d= -f2- | tr -d '[:space:]' || true)"
PORT="${AGY_ACP_PORT:-${PORT_CFG:-7791}}"

CHILD_PID=""
cleanup() {
  if [[ -n "$CHILD_PID" ]] && kill -0 "$CHILD_PID" 2>/dev/null; then
    kill "$CHILD_PID" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
  exit 0
}
trap cleanup INT TERM

# 清理占用目标端口的陈旧监听进程
if command -v lsof >/dev/null 2>&1; then
  for p in $(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true); do
    kill "$p" 2>/dev/null || true
  done
fi

FAIL=0
while true; do
  STAMP="$(date +%F)"
  OUT_LOG="$LOG_DIR/stdout-$STAMP.log"
  ERR_LOG="$LOG_DIR/stderr-$STAMP.log"
  SUP_LOG="$LOG_DIR/supervisor-$STAMP.log"

  START_TS="$(date +%s)"
  echo "$(date '+%Y-%m-%dT%H:%M:%S') starting node server.mjs (fail=$FAIL)" >>"$SUP_LOG"

  if [[ -f .env ]]; then
    node --env-file=.env server.mjs >>"$OUT_LOG" 2>>"$ERR_LOG" &
  else
    node server.mjs >>"$OUT_LOG" 2>>"$ERR_LOG" &
  fi
  CHILD_PID=$!

  wait "$CHILD_PID"
  EXIT_CODE=$?
  CHILD_PID=""
  RAN=$(( $(date +%s) - START_TS ))
  echo "$(date '+%Y-%m-%dT%H:%M:%S') node exited code=$EXIT_CODE after=${RAN}s" >>"$SUP_LOG"

  if (( RAN >= 60 )); then
    FAIL=0
  else
    FAIL=$((FAIL + 1))
  fi
  BACKOFF=$(( FAIL * 5 ))
  if (( BACKOFF < 5 )); then BACKOFF=5; fi
  if (( BACKOFF > 60 )); then BACKOFF=60; fi
  sleep "$BACKOFF"
done
