#!/usr/bin/env bash
# Updates a machine installed with vm-setup.sh to the latest code on main.
set -euo pipefail
APP_DIR="${APP_DIR:-$HOME/portafolio}"
cd "$APP_DIR"
git pull --ff-only origin "${BRANCH:-main}"
npm ci
npm run build
sudo systemctl restart quant-portfolio
sleep 3
curl -fsS http://127.0.0.1:3000/api/health && echo " updated"
