#!/usr/bin/env bash
# E2E stack controller: fake model + Inngest dev server + real worker.
#   stack.sh up <repo_dir> <db_name> [extra env assignments...]
#   stack.sh worker-start <repo_dir> <db_name> [extra env...]
#   stack.sh worker-kill            (SIGKILL: simulates a crashed container)
#   stack.sh down
set -u
H="${HARNESS_DIR:-$(cd "$(dirname "$0")" && pwd)}"
RUN=$H/run
mkdir -p "$RUN"

env_for() {
  local db=$1
  cat <<EOF
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/$db
export SKIP_ENV_VALIDATION=1
export NODE_ENV=development
export CHAT_BASE_URL=http://127.0.0.1:8091/v1
export CHAT_API_KEY=fake-chat-key
export AI_BASE_URL=http://127.0.0.1:8091/v1
export AI_API_KEY=fake-ai-key
export OPENAI_API_KEY=fake-openai-key
export EMBEDDING_API_BASE_URL=http://127.0.0.1:8091/v1
export EMBEDDING_API_KEY=fake-embed-key
export BETTER_AUTH_SECRET=e2e-better-auth-secret-placeholder-xxxxxxxx
export INNGEST_DEV=http://127.0.0.1:8288
export INNGEST_BASE_URL=http://127.0.0.1:8288
export INNGEST_EVENT_KEY=e2e
export WORKER_PORT=8020
export SCHEDULER_TICK_MS=1000
export SCHEDULER_RECONCILE_INTERVAL_MS=5000
export LOG_LEVEL=info
export NEXT_PUBLIC_STORAGE_PROVIDER=database
export DEPLOYMENT_MODE=cloud
export DO_NOT_TRACK=1
EOF
}

case "${1:-}" in
  up)
    repo=$2; db=$3; shift 3
    if ! curl -fsS http://127.0.0.1:8091/v1/models >/dev/null 2>&1; then
      nohup node $H/fake-llm.mjs 8091 > $RUN/fake-llm.log 2>&1 < /dev/null &
      echo $! > $RUN/fake-llm.pid
    fi
    if ! curl -fsS http://127.0.0.1:8288/ >/dev/null 2>&1; then
      ( cd $H/../inngest && DO_NOT_TRACK=1 exec nohup ./node_modules/.bin/inngest dev --no-discovery \
          -u http://127.0.0.1:8020/api/inngest --port 8288 ) > $RUN/inngest.log 2>&1 < /dev/null &
      echo $! > $RUN/inngest.pid
    fi
    "$0" worker-start "$repo" "$db" "$@"
    ;;
  worker-start)
    repo=$2; db=$3; shift 3
    env_for "$db" > $RUN/worker.env
    for kv in "$@"; do echo "export $kv" >> $RUN/worker.env; done
    # Redirect the whole subshell, not just the last command: otherwise the
    # backgrounded subshell keeps the caller's stdout open and a caller that
    # waits for output (execSync, $(...)) hangs until the worker exits.
    ( cd "$repo/apps/worker" && source $RUN/worker.env && exec nohup npx tsx src/main.ts ) \
        >> $RUN/worker.log 2>&1 < /dev/null &
    echo $! > $RUN/worker.pid
    for i in $(seq 1 60); do
      if curl -fsS http://127.0.0.1:8020/healthz >/dev/null 2>&1; then echo "worker up"; break; fi
      sleep 1
    done
    # Register the app's functions with the dev server.
    curl -fsS -X PUT http://127.0.0.1:8020/api/inngest >/dev/null 2>&1 && echo "functions synced"
    ;;
  worker-kill)
    pid=$(cat $RUN/worker.pid 2>/dev/null)
    # npm exec -> tsx cli -> node (--require tsx preflight) src/main.ts: kill every
    # process in that chain hard, or the real worker survives and keeps serving.
    pkill -9 -f "tsx.*src/main\.ts" ; [ -n "$pid" ] && kill -9 $pid 2>/dev/null
    sleep 1; echo "worker killed"
    ;;
  down)
    "$0" worker-kill
    for p in fake-llm inngest; do [ -f $RUN/$p.pid ] && kill $(cat $RUN/$p.pid) 2>/dev/null; done
    pkill -f "inngest dev" 2>/dev/null; pkill -f fake-llm.mjs 2>/dev/null
    echo down
    ;;
  *) echo "usage: $0 up|worker-start|worker-kill|down"; exit 2;;
esac
