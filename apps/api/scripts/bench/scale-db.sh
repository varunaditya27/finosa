#!/usr/bin/env bash
# A throwaway PostgreSQL for the scale benchmark, kept apart from the dev and test databases.
# Usage (from apps/api): scripts/bench/scale-db.sh start | stop | destroy
# destroy deletes the container and its data volume. It never touches finosa-db-1 or its volume.
# The memory settings are production-like starting values for a 6 GB container, not tuned ones.
set -euo pipefail
NAME=finosa-scale-db
VOLUME=finosa-scale-data
SCALE_PORT=5461

case "${1:-}" in
  start)
    set -a; . ./.env; set +a
    if docker ps -a --format '{{.Names}}' | grep -qx "$NAME"; then
      docker start "$NAME" >/dev/null
    else
      docker run -d --name "$NAME" \
        --memory 6g --cpus 8 --shm-size 1g \
        -p "127.0.0.1:${SCALE_PORT}:5432" \
        -e POSTGRES_USER -e POSTGRES_PASSWORD -e POSTGRES_DB=finosa_scale \
        -v "${VOLUME}:/var/lib/postgresql" \
        postgres:18 \
        -c shared_buffers=2GB -c effective_cache_size=4GB -c work_mem=16MB -c maintenance_work_mem=1GB \
        -c max_wal_size=8GB -c checkpoint_timeout=15min -c wal_compression=on \
        -c random_page_cost=1.1 -c max_connections=200 >/dev/null
    fi
    until docker exec "$NAME" pg_isready -U "$POSTGRES_USER" -d finosa_scale >/dev/null 2>&1; do sleep 1; done
    echo "ready on 127.0.0.1:${SCALE_PORT}, database finosa_scale"
    ;;
  stop) docker stop "$NAME" ;;
  destroy) docker rm -f "$NAME" && docker volume rm "$VOLUME" ;;
  *) echo "usage: $0 start|stop|destroy" >&2; exit 2 ;;
esac
