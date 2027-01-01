# wolke(Abri)

A tiny, zero-dependency, cloud-themed text messenger designed to run on your own Ubuntu server and domain with **all data stored locally in SQLite**.

## Features

- **Username & password auth** — users pick a username and password to sign up or log in. Passwords are hashed with `scrypt` + per-user random salt, and sessions use `HttpOnly` cookies stored as SHA-256 hashes in SQLite.
- **Owner-only broadcast channel** — everyone can read updates in real time; only the owner (`admin`) can post, edit, delete, and rename the channel.
- **Private 1-on-1 direct messages** — every user can message the owner privately; users cannot see each other or each other's messages.
- **Text-only** — no photo or video uploads, keeping disk usage, bandwidth, and attack surface minimal.
- **Real-time updates** — instant delivery, presence dots, unread badges, and read receipts (`✓` / `✓✓`) via Server-Sent Events (SSE).
- **Active sessions** — users can view and revoke signed-in devices.
- **Local database** — single SQLite file at `./data/messenger.db` (zero external database or cloud services required).

## Quick local run (Node.js 22+)

Zero `npm install` needed — uses Node.js 22 built-in `node:sqlite`, `node:http`, and `node:crypto`.

```bash
cp .env.example .env
# For local HTTP testing without HTTPS, set NODE_ENV=development and TRUST_PROXY=false in .env
npm start
```

Open `http://127.0.0.1:3000`.

## Deploy on Ubuntu Server (Step-by-step)

### 1. Point your domain DNS
Create an `A` record for your domain (e.g. `chat.yourdomain.com`) pointing to your Ubuntu server's public IPv4 address.

### 2. Install Node.js 22 and Caddy on Ubuntu
```bash
sudo apt update && sudo apt install -y curl gnupg ca-certificates
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v   # should be v22.x

# Install Caddy (automatic Let's Encrypt HTTPS)
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```

### 3. Copy the app onto your server
```bash
sudo useradd --system --home /opt/wolke-abri --shell /usr/sbin/nologin wolke
sudo mkdir -p /opt/wolke-abri/data
# Upload this folder (e.g. via scp, rsync, or git clone) into /opt/wolke-abri
```

### 4. Configure `.env`
```bash
cd /opt/wolke-abri
sudo cp .env.example .env
sudo nano .env
```
Set your own `ADMIN_USERNAME`, strong `ADMIN_PASSWORD`, and `CHANNEL_NAME`, and keep:
```env
HOST=127.0.0.1
PORT=3000
TRUST_PROXY=true
NODE_ENV=production
```
Lock down permissions:
```bash
sudo chown -R wolke:wolke /opt/wolke-abri
sudo chmod 600 /opt/wolke-abri/.env
```

### 5. Run with systemd (auto-starts on reboot)
```bash
sudo cp /opt/wolke-abri/deploy/wolke-abri.service /etc/systemd/system/wolke-abri.service
sudo systemctl daemon-reload
sudo systemctl enable --now wolke-abri
sudo systemctl status wolke-abri
```

### 6. Configure Caddy for HTTPS on your domain
Edit `/etc/caddy/Caddyfile`:
```caddyfile
chat.yourdomain.com {
    reverse_proxy 127.0.0.1:3000 {
        flush_interval -1
    }
}
```
Reload Caddy and open HTTP/HTTPS ports in UFW:
```bash
sudo systemctl reload caddy
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

Visit `https://chat.yourdomain.com`!

### Backups
Your entire database lives in `/opt/wolke-abri/data/messenger.db`. Back it up safely (while the app is running) with SQLite's online backup or `sqlite3`:
```bash
sqlite3 /opt/wolke-abri/data/messenger.db ".backup '/var/backups/wolke-abri-$(date +%F).db'"
```
