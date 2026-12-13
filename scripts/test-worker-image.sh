#!/usr/bin/env bash
# Prueba la imagen del worker como la corre Vercel: el segundo espera a que termine el primero y toma su lugar.
# La red es interna (sin internet): no se conecta a WhatsApp ni a ningún servicio. Necesita Docker y npm ci.
set -euo pipefail

docker build -q -f Dockerfile.worker -t megafono-worker .
docker network create --internal worker-test >/dev/null
trap 'docker rm -f db uno dos >/dev/null 2>&1; docker network rm worker-test >/dev/null' EXIT

url=postgres://postgres:test@db:5432/postgres
docker run -d --name db --network worker-test -e POSTGRES_PASSWORD=test postgres:17 >/dev/null
for _ in $(seq 30); do docker exec db pg_isready -q -h 127.0.0.1 -U postgres && break; sleep 1; done
docker run --rm --network worker-test -v "$PWD:/app" -w /app -e DATABASE_URL="$url" node:24-slim \
  node node_modules/drizzle-kit/bin.cjs migrate

vars=(-e DATABASE_URL="$url" -e PUBLIC_BASE_URL=https://megafono.example)
for k in META_APP_SECRET WA_VERIFY_TOKEN WA_PHONE_NUMBER_ID WA_ACCESS_TOKEN GEMINI_API_KEY GOOGLE_MAPS_KEY \
  VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT BETTER_AUTH_SECRET; do vars+=(-e "$k=prueba"); done
start() { docker run -d --name "$1" --network worker-test --memory 1g "${vars[@]}" megafono-worker >/dev/null; }
espera() { # contenedor, texto
  for _ in $(seq 60); do docker logs "$1" 2>&1 | grep -q "$2" && return; sleep 1; done
  echo "$1 nunca mostró: $2"; docker logs "$1"; exit 1
}

start uno
espera uno 'escuchando colas'
start dos
espera dos 'espero a que termine'
if docker logs dos 2>&1 | grep -q 'escuchando colas'; then echo 'dos workers a la vez'; exit 1; fi
docker stop -t 60 uno >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' uno)" = 0 ] || { echo 'uno no cerró bien'; docker logs uno; exit 1; }
espera dos 'escuchando colas'
echo "Relevo correcto. Memoria: $(docker stats --no-stream --format '{{.MemUsage}}' dos)"
if [ -n "${MEDIR_SEGUNDOS:-}" ]; then
  cpu() { docker exec dos awk '/usage_usec/ {print $2}' /sys/fs/cgroup/cpu.stat; }
  a=$(cpu); sleep "$MEDIR_SEGUNDOS"; b=$(cpu)
  echo "CPU sin trabajo: $(( (b - a) / 1000 )) ms en $MEDIR_SEGUNDOS s. Memoria: $(docker stats --no-stream --format '{{.MemUsage}}' dos)"
fi
