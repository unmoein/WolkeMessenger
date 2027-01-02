#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# wolke(Abri) — One-command Ubuntu Server Installer (Node 22 + systemd + Nginx + Certbot)
#
# Usage:
#   sudo bash install-ubuntu.sh
#
# Idempotent and safe to re-run for updates: preserves your SQLite database
# (/opt/wolke-abri/data/messenger.db), existing .env (unless reconfigured),
# and existing Certbot HTTPS Nginx configuration.
# ==============================================================================

INSTALL_DIR="/opt/wolke-abri"
APP_USER="wolke"
SERVICE_NAME="wolke-abri"
NGINX_SITE="/etc/nginx/sites-available/${SERVICE_NAME}"
NGINX_LINK="/etc/nginx/sites-enabled/${SERVICE_NAME}"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Colors for readable output
BLUE='\033[1;34m'
GREEN='\033[1;32m'
YELLOW='\033[1;33m'
RED='\033[1;31m'
NC='\033[0m'

info()  { echo -e "${BLUE}[wolke(Abri)]${NC} $*"; }
ok()    { echo -e "${GREEN}[OK]${NC} $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*" >&2; }

if [[ "${EUID}" -ne 0 ]]; then
  error "Please run this installer with sudo:"
  echo "  sudo bash $0"
  exit 1
fi

if [[ ! -f "${SRC_DIR}/server.js" ]]; then
  error "Could not find server.js in ${SRC_DIR}. Run this script from inside the WolkeMessenger repo folder."
  exit 1
fi

echo ""
echo -e "${BLUE}=================================================${NC}"
echo -e "${BLUE}   wolke(Abri) — Ubuntu Server Installer${NC}"
echo -e "${BLUE}=================================================${NC}"
echo ""

# ------------------------------------------------------------------------------
# 1. Gather settings interactively
# ------------------------------------------------------------------------------
REWRITE_ENV=true
if [[ -f "${INSTALL_DIR}/.env" ]]; then
  read -rp "Existing config found at ${INSTALL_DIR}/.env. Keep it? [Y/n]: " KEEP_ENV
  KEEP_ENV="${KEEP_ENV:-Y}"
  if [[ "${KEEP_ENV}" =~ ^[Yy]$ ]]; then
    REWRITE_ENV=false
  fi
fi

EXISTING_DOMAIN=""
if [[ -f "${NGINX_SITE}" ]]; then
  EXISTING_DOMAIN="$(grep -E '^[[:space:]]*server_name[[:space:]]+' "${NGINX_SITE}" | head -n1 | sed -E 's/^[[:space:]]*server_name[[:space:]]+([^;[:space:]]+).*/\1/' || true)"
fi

DOMAIN=""
SSL_EMAIL=""
ADMIN_USERNAME="owner"
ADMIN_PASSWORD=""
CHANNEL_NAME="wolke(Abri) Channel"
CHANNEL_DESC="Announcements and updates from the owner."
INTERNAL_PORT="3000"
GENERATED_PASSWORD=false

if [[ -n "${EXISTING_DOMAIN}" ]]; then
  read -rp "Your domain name [${EXISTING_DOMAIN}] (type 'none' to skip Nginx): " INPUT_DOMAIN
  INPUT_DOMAIN="$(echo "${INPUT_DOMAIN}" | xargs)"
  if [[ "${INPUT_DOMAIN}" == "none" ]]; then
    DOMAIN=""
  else
    DOMAIN="${INPUT_DOMAIN:-${EXISTING_DOMAIN}}"
  fi
else
  read -rp "Your domain name (e.g. chat.yourdomain.com, leave blank to skip Nginx/HTTPS): " DOMAIN
  DOMAIN="$(echo "${DOMAIN}" | xargs)"
fi

HAS_EXISTING_SSL=false
if [[ -n "${DOMAIN}" && -f "${NGINX_SITE}" ]] && grep -q "ssl_certificate" "${NGINX_SITE}" && grep -qE "server_name[[:space:]]+${DOMAIN}[;[:space:]]" "${NGINX_SITE}"; then
  HAS_EXISTING_SSL=true
fi

if [[ -n "${DOMAIN}" && "${HAS_EXISTING_SSL}" == "false" ]]; then
  read -rp "Email address for Let's Encrypt HTTPS certificate (Certbot): " SSL_EMAIL
  SSL_EMAIL="$(echo "${SSL_EMAIL}" | xargs)"
fi

if [[ "${REWRITE_ENV}" == "true" ]]; then
  if [[ -f "${INSTALL_DIR}/data/messenger.db" ]]; then
    warn "Existing SQLite database found at ${INSTALL_DIR}/data/messenger.db — existing accounts & messages will be preserved."
  fi

  while true; do
    read -rp "Owner (admin) username [owner]: " INPUT_USER
    INPUT_USER="$(echo "${INPUT_USER:-owner}" | xargs)"
    if [[ "${INPUT_USER}" =~ ^[A-Za-z0-9_.-]{3,24}$ ]]; then
      ADMIN_USERNAME="${INPUT_USER}"
      break
    else
      warn "Username must be 3–24 characters using only letters, numbers, _, ., or -."
    fi
  done

  while true; do
    read -rsp "Owner password (min 6 chars, leave blank to auto-generate): " INPUT_PASS
    echo ""
    if [[ -z "${INPUT_PASS}" ]]; then
      ADMIN_PASSWORD="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 16)"
      GENERATED_PASSWORD=true
      break
    elif [[ ${#INPUT_PASS} -lt 6 ]]; then
      warn "Password must be at least 6 characters. Try again."
    else
      read -rsp "Confirm owner password: " INPUT_PASS2
      echo ""
      if [[ "${INPUT_PASS}" != "${INPUT_PASS2}" ]]; then
        warn "Passwords did not match. Try again."
      else
        ADMIN_PASSWORD="${INPUT_PASS}"
        break
      fi
    fi
  done

  read -rp "Channel name [wolke(Abri) Channel]: " INPUT_CH
  CHANNEL_NAME="${INPUT_CH:-wolke(Abri) Channel}"

  read -rp "Channel description [Announcements and updates from the owner.]: " INPUT_DESC
  CHANNEL_DESC="${INPUT_DESC:-Announcements and updates from the owner.}"

  read -rp "Internal Node.js port (Nginx proxies port 443 -> this port) [3000]: " INPUT_PORT
  INTERNAL_PORT="${INPUT_PORT:-3000}"
  if ! [[ "${INTERNAL_PORT}" =~ ^[0-9]+$ ]] || (( INTERNAL_PORT < 1024 || INTERNAL_PORT > 65535 )); then
    warn "Invalid port '${INTERNAL_PORT}', defaulting to 3000."
    INTERNAL_PORT="3000"
  fi
else
  # Read existing PORT from .env if present so Nginx proxies to the right port
  EXISTING_PORT="$(grep -E '^PORT=' "${INSTALL_DIR}/.env" | tail -n1 | cut -d'=' -f2 | tr -d '[:space:]' || true)"
  if [[ "${EXISTING_PORT}" =~ ^[0-9]+$ ]]; then
    INTERNAL_PORT="${EXISTING_PORT}"
  fi
fi

echo ""

# ------------------------------------------------------------------------------
# 2. Install system packages & Node.js 22
# ------------------------------------------------------------------------------
info "Installing required packages..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
PACKAGES=(curl gnupg ca-certificates sqlite3)
if [[ -n "${DOMAIN}" ]]; then
  PACKAGES+=(nginx certbot python3-certbot-nginx)
fi
apt-get install -y -qq "${PACKAGES[@]}"

NEED_NODE=true
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d'.' -f1)"
  if [[ "${NODE_MAJOR}" =~ ^[0-9]+$ ]] && (( NODE_MAJOR >= 22 )); then
    NEED_NODE=false
    ok "Node.js $(node -v) already installed."
  fi
fi

if [[ "${NEED_NODE}" == "true" ]]; then
  info "Installing Node.js 22..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs
  ok "Installed Node.js $(node -v)."
fi

NODE_BIN="$(command -v node)"

# ------------------------------------------------------------------------------
# 3. Create dedicated system user & sync app files safely
# ------------------------------------------------------------------------------
if ! id -u "${APP_USER}" >/dev/null 2>&1; then
  info "Creating system user '${APP_USER}'..."
  useradd --system --user-group --home "${INSTALL_DIR}" --shell /usr/sbin/nologin "${APP_USER}"
  ok "Created user & group '${APP_USER}'."
else
  if ! getent group "${APP_USER}" >/dev/null 2>&1; then
    groupadd --system "${APP_USER}"
    usermod -g "${APP_USER}" "${APP_USER}"
  fi
  ok "User '${APP_USER}' already exists."
fi

mkdir -p "${INSTALL_DIR}/data"

SRC_REAL="$(realpath "${SRC_DIR}")"
DEST_REAL="$(realpath "${INSTALL_DIR}")"

if [[ "${SRC_REAL}" != "${DEST_REAL}" ]]; then
  info "Syncing application files to ${INSTALL_DIR}..."
  cp -f "${SRC_DIR}/package.json" "${SRC_DIR}/server.js" "${SRC_DIR}/.env.example" "${SRC_DIR}/README.md" "${INSTALL_DIR}/"
  for subdir in lib public deploy; do
    rm -rf "${INSTALL_DIR}/.${subdir}.new"
    cp -r "${SRC_DIR}/${subdir}" "${INSTALL_DIR}/.${subdir}.new"
    rm -rf "${INSTALL_DIR}/${subdir}"
    mv "${INSTALL_DIR}/.${subdir}.new" "${INSTALL_DIR}/${subdir}"
  done
  ok "Files synced to ${INSTALL_DIR} (local database preserved)."
else
  ok "Already running inside ${INSTALL_DIR}."
fi

# ------------------------------------------------------------------------------
# 4. Write .env and lock down permissions
# ------------------------------------------------------------------------------
if [[ "${REWRITE_ENV}" == "true" ]]; then
  info "Writing ${INSTALL_DIR}/.env..."
  TRUST_PROXY_VAL="false"
  NODE_ENV_VAL="development"
  HOST_VAL="0.0.0.0"
  if [[ -n "${DOMAIN}" ]]; then
    TRUST_PROXY_VAL="true"
    NODE_ENV_VAL="production"
    HOST_VAL="127.0.0.1"
  fi

  cat > "${INSTALL_DIR}/.env" <<EOF
PORT=${INTERNAL_PORT}
HOST=${HOST_VAL}
DATA_DIR=./data
ADMIN_USERNAME=${ADMIN_USERNAME}
ADMIN_PASSWORD=${ADMIN_PASSWORD}
CHANNEL_NAME=${CHANNEL_NAME}
CHANNEL_DESCRIPTION=${CHANNEL_DESC}
SESSION_DAYS=30
TRUST_PROXY=${TRUST_PROXY_VAL}
NODE_ENV=${NODE_ENV_VAL}
EOF
  ok "Created ${INSTALL_DIR}/.env."
elif [[ -n "${DOMAIN}" ]]; then
  # If user previously installed without a domain and is now enabling Nginx/HTTPS,
  # make sure reverse-proxy and production cookie settings are active.
  sed -i 's/^TRUST_PROXY=false$/TRUST_PROXY=true/' "${INSTALL_DIR}/.env"
  sed -i 's/^NODE_ENV=development$/NODE_ENV=production/' "${INSTALL_DIR}/.env"
  sed -i 's/^HOST=0\.0\.0\.0$/HOST=127.0.0.1/' "${INSTALL_DIR}/.env"
fi

chown -R "${APP_USER}:${APP_USER}" "${INSTALL_DIR}"
chmod 600 "${INSTALL_DIR}/.env"
chmod 700 "${INSTALL_DIR}/data"

# ------------------------------------------------------------------------------
# 5. Install & start hardened systemd service
# ------------------------------------------------------------------------------
info "Configuring hardened systemd service (${SERVICE_NAME})..."
PROTECT_HOME_LINE="ProtectHome=true"
if [[ "${NODE_BIN}" == /home/* || "${NODE_BIN}" == /root/* ]]; then
  PROTECT_HOME_LINE="ProtectHome=false"
fi

cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=wolke(Abri) Private Cloud Messenger
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${INSTALL_DIR}
ExecStart=${NODE_BIN} --disable-warning=ExperimentalWarning ${INSTALL_DIR}/server.js
Restart=always
RestartSec=3
TimeoutStopSec=10

# Service hardening
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
${PROTECT_HOME_LINE}
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
ReadWritePaths=${INSTALL_DIR}/data

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}" >/dev/null
systemctl restart "${SERVICE_NAME}"

# Wait up to 10 seconds for health endpoint
HEALTH_OK=false
for _ in {1..20}; do
  if curl -fsS "http://127.0.0.1:${INTERNAL_PORT}/api/health" >/dev/null 2>&1; then
    HEALTH_OK=true
    break
  fi
  sleep 0.5
done

if [[ "${HEALTH_OK}" == "true" ]]; then
  ok "wolke(Abri) is running on 127.0.0.1:${INTERNAL_PORT}!"
else
  error "Service failed health check. Recent logs:"
  journalctl -u "${SERVICE_NAME}" -n 25 --no-pager
  exit 1
fi

# ------------------------------------------------------------------------------
# 6. Configure Nginx, UFW firewall & Certbot (port 443 HTTPS)
# ------------------------------------------------------------------------------
HTTPS_OK=false
if [[ -n "${DOMAIN}" ]]; then
  if [[ "${HAS_EXISTING_SSL}" == "true" ]]; then
    info "Existing HTTPS Nginx config found for ${DOMAIN} — preserving SSL configuration..."
    sed -i -E "s|proxy_pass http://127\.0\.0\.1:[0-9]+;|proxy_pass http://127.0.0.1:${INTERNAL_PORT};|g" "${NGINX_SITE}"
    nginx -t
    systemctl enable nginx >/dev/null
    systemctl reload nginx
    HTTPS_OK=true
    ok "Nginx SSL config preserved and reloaded."
  else
    info "Configuring Nginx for ${DOMAIN}..."
    cat > "${NGINX_SITE}" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    # Text-only messenger: cap request bodies cleanly at the proxy layer
    client_max_body_size 64k;

    location / {
        proxy_pass http://127.0.0.1:${INTERNAL_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;

        # Keep real-time SSE streams unbuffered and alive
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 24h;
    }
}
EOF

    ln -sf "${NGINX_SITE}" "${NGINX_LINK}"
    nginx -t
    systemctl enable nginx >/dev/null
    systemctl reload nginx
    ok "Nginx configured and reloaded."
  fi

  if command -v ufw >/dev/null 2>&1; then
    info "Allowing OpenSSH and Nginx (ports 80 & 443) in UFW..."
    ufw allow OpenSSH >/dev/null 2>&1 || true
    ufw allow 'Nginx Full' >/dev/null 2>&1 || true
    if ufw status | grep -q "Status: inactive"; then
      warn "UFW is currently inactive (leaving it untouched). Enable later with: sudo ufw enable"
    else
      ok "UFW rules updated."
    fi
  fi

  if [[ "${HAS_EXISTING_SSL}" == "false" ]]; then
    info "Requesting free HTTPS certificate from Let's Encrypt (port 443)..."
    CERTBOT_ARGS=(--nginx -d "${DOMAIN}" --non-interactive --agree-tos --redirect)
    if [[ -n "${SSL_EMAIL}" ]]; then
      CERTBOT_ARGS+=(--email "${SSL_EMAIL}")
    else
      CERTBOT_ARGS+=(--register-unsafely-without-email)
    fi

    if certbot "${CERTBOT_ARGS[@]}"; then
      HTTPS_OK=true
      ok "HTTPS is active on port 443 for https://${DOMAIN}!"
    else
      warn "Certbot could not issue the certificate yet (usually DNS for ${DOMAIN} is not pointing to this server's IP yet)."
      warn "Once DNS points here, run:"
      echo "  sudo certbot --nginx -d ${DOMAIN}"
    fi
  fi

  if systemctl list-unit-files | grep -q '^certbot\.timer'; then
    systemctl enable --now certbot.timer >/dev/null 2>&1 || true
    ok "Automatic SSL certificate renewal (certbot.timer) is enabled."
  fi
fi

# ------------------------------------------------------------------------------
# 7. Summary
# ------------------------------------------------------------------------------
echo ""
echo -e "${GREEN}=================================================${NC}"
echo -e "${GREEN}   wolke(Abri) installation complete!${NC}"
echo -e "${GREEN}=================================================${NC}"
echo ""
if [[ "${HTTPS_OK}" == "true" ]]; then
  echo "  URL:            https://${DOMAIN}  (port 443)"
elif [[ -n "${DOMAIN}" ]]; then
  echo "  URL (HTTP):     http://${DOMAIN}"
  echo "  Enable HTTPS:   sudo certbot --nginx -d ${DOMAIN}"
else
  echo "  Local URL:      http://<your-server-ip>:${INTERNAL_PORT}"
fi
echo "  Database file:  ${INSTALL_DIR}/data/messenger.db"
echo "  Config file:    ${INSTALL_DIR}/.env"
if [[ "${REWRITE_ENV}" == "true" ]]; then
  echo "  Owner username: ${ADMIN_USERNAME}"
  if [[ "${GENERATED_PASSWORD}" == "true" ]]; then
    echo "  Owner password: ${ADMIN_PASSWORD}   <-- SAVE THIS!"
  fi
fi
echo ""
echo "Useful commands:"
echo "  Status:         sudo systemctl status ${SERVICE_NAME}"
echo "  Logs:           sudo journalctl -u ${SERVICE_NAME} -f"
echo "  Restart:        sudo systemctl restart ${SERVICE_NAME}"
echo "  Backup DB:      sudo sqlite3 ${INSTALL_DIR}/data/messenger.db \".backup '/var/backups/wolke-abri-\$(date +%F).db'\""
echo ""
