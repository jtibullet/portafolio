#!/usr/bin/env bash
# Installs Quant Portfolio on a fresh Ubuntu/Debian machine that stays on 24/7
# (for example a Google Cloud e2-micro). Run it as a normal user with sudo:
#   bash vm-setup.sh
# Safe to run again: it updates the code and keeps your saved data and settings.
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/jtibullet/portafolio.git}"
BRANCH="${BRANCH:-main}"
APP_DIR="${APP_DIR:-$HOME/portafolio}"
ENV_FILE=/etc/quant-portfolio.env
SERVICE=quant-portfolio

echo "==> 1/5 Swap memory (1 GB of RAM is not enough to build the app)"
if [ -z "$(swapon --show --noheadings)" ]; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

echo "==> 2/5 Packages and Node.js 22"
sudo apt-get update
sudo apt-get install -y curl git build-essential python3 openssl
if ! command -v node >/dev/null || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "==> 3/5 Code and build"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch origin "$BRANCH"
  git -C "$APP_DIR" checkout "$BRANCH"
  git -C "$APP_DIR" pull --ff-only origin "$BRANCH"
else
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"
npm ci
npm run build
mkdir -p "$APP_DIR/data"

echo "==> 4/5 Settings (secrets stay in $ENV_FILE, outside the repository)"
if [ ! -f "$ENV_FILE" ]; then
  read -r -s -p "Password to enter the app: " APP_PASSWORD; echo
  read -r -p "Email that receives alerts (Enter to skip): " ALERT_EMAIL_TO
  RESEND_API_KEY=""
  if [ -n "$ALERT_EMAIL_TO" ]; then read -r -s -p "Resend API key: " RESEND_API_KEY; echo; fi
  [ -n "$APP_PASSWORD" ] || { echo "The password cannot be empty."; exit 1; }
  {
    echo "NODE_ENV=production"
    echo "PORT=3000"
    echo "HOST=127.0.0.1"
    echo "DB_PATH=$APP_DIR/data/portfolios.db"
    echo "SESSION_SECRET=$(openssl rand -hex 32)"
    printf 'APP_PASSWORD=%s\n' "$APP_PASSWORD"
    if [ -n "$ALERT_EMAIL_TO" ]; then printf 'ALERT_EMAIL_TO=%s\nRESEND_API_KEY=%s\n' "$ALERT_EMAIL_TO" "$RESEND_API_KEY"; fi
  } | sudo tee "$ENV_FILE" >/dev/null
  sudo chmod 600 "$ENV_FILE"
else
  echo "Keeping the existing $ENV_FILE"
fi

echo "==> 5/5 Service that starts on boot and restarts if it fails"
sudo tee /etc/systemd/system/$SERVICE.service >/dev/null <<UNIT
[Unit]
Description=Quant Portfolio
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$(command -v node) dist/server.cjs
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now $SERVICE
sleep 3
curl -fsS http://127.0.0.1:3000/api/health && echo && echo "The app is running on this machine (port 3000)."

cat <<'NEXT'

Last step: reach it privately from your computer and phone with Tailscale.
  curl -fsSL https://tailscale.com/install.sh | sh
  sudo tailscale up            # open the link it prints and sign in
  sudo tailscale serve --bg 3000
Then see docs/DEPLOY.md, section "Tailscale".
NEXT
