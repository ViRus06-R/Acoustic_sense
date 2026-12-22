#!/bin/sh
# Creates the self-signed demo certificate once, in the `certs` volume. Run by the one-shot `certs`
# service (python:3.12-slim already ships openssl), so start-up needs no network and no package install.
set -e
CERT_DIR=${CERT_DIR:-/etc/nginx/certs}
mkdir -p "$CERT_DIR"
if [ -f "$CERT_DIR/server.crt" ] && [ -f "$CERT_DIR/server.key" ]; then
  echo "[gen-cert] certificate already present"
  exit 0
fi
command -v openssl >/dev/null || { echo "[gen-cert] openssl not found in this image" >&2; exit 1; }
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout "$CERT_DIR/server.key" -out "$CERT_DIR/server.crt" \
  -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,DNS:nginx,IP:127.0.0.1" 2>/dev/null
chmod 644 "$CERT_DIR/server.crt"
chmod 640 "$CERT_DIR/server.key"
echo "[gen-cert] self-signed certificate created"
