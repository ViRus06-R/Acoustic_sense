#!/bin/sh
# Builds the Mosquitto password file and ACL from the environment, then hands over to the image's own
# entrypoint. Runs on every container start, so rotating a password = change .env + restart the service.
set -eu

: "${MQTT_USERNAME:?MQTT_USERNAME is required}"
: "${MQTT_PASSWORD:?MQTT_PASSWORD is required}"
: "${SIM_MQTT_USERNAME:?SIM_MQTT_USERNAME is required}"
: "${SIM_MQTT_PASSWORD:?SIM_MQTT_PASSWORD is required}"
PREFIX="${TOPIC_PREFIX:-acousticsense}"

AUTH=/mosquitto/auth
mkdir -p "$AUTH"
umask 077
rm -f "$AUTH/passwd"
touch "$AUTH/passwd"
mosquitto_passwd -b "$AUTH/passwd" "$MQTT_USERNAME" "$MQTT_PASSWORD"
mosquitto_passwd -b "$AUTH/passwd" "$SIM_MQTT_USERNAME" "$SIM_MQTT_PASSWORD"

cat > "$AUTH/acl" <<ACL
# Generated at container start by docker-entrypoint.sh - do not edit
# Backend: reads every node topic (and broker stats for the healthcheck)
user $MQTT_USERNAME
topic read $PREFIX/#
topic read \$SYS/#

# Development simulator: publishes on behalf of all nodes
user $SIM_MQTT_USERNAME
topic write $PREFIX/#

# Per-node rule for real ESP32-S3 nodes (username = node id): own telemetry/alert topics only
pattern write $PREFIX/+/%u/telemetry
pattern write $PREFIX/+/%u/alert
ACL

chown -R mosquitto:mosquitto "$AUTH"
chmod 0700 "$AUTH"
chmod 0600 "$AUTH/passwd" "$AUTH/acl"
echo "[mosquitto] auth enabled: 2 service accounts, ACL for prefix '$PREFIX'"
exec /docker-entrypoint.sh "$@"
