# wolke(Abri)

A lightweight, zero-dependency, cloud-themed text messenger built for self-hosting on your own Ubuntu server and domain with **all data stored locally in SQLite**.

## Features

- **Text-only messaging** — no photo, video, or file uploads, keeping disk usage, bandwidth, and attack surface minimal.
- **Username & password authentication** — passwords hashed with non-blocking `scrypt` + per-user random salt, `HttpOnly` / `SameSite=Lax` session cookies stored as SHA-256 hashes in SQLite, plus an **Active Sessions** modal to view and revoke individual or all other signed-in devices.
- **Owner-only broadcast channel** — everyone signed in can read updates in real time; only the owner (`admin`) can post, edit, delete, and edit channel name/description. Regular users see a read-only footer with a button to DM the owner.
- **Strictly isolated 1-on-1 DMs with the owner** — regular users can only chat privately with the owner and can never see other users or access anyone else's messages (enforced on both API and real-time SSE streams). The owner gets a searchable list of all users and can reply or delete messages.
- **Real-time UX** — instant delivery, presence dots, unread count badges, tab title counters, read receipts (`✓` / `✓✓`), history pagination, light/dark sky themes, and mobile responsiveness over Server-Sent Events (SSE).
- **Security hygiene** — per-IP & per-user sliding-window rate limiting with `Retry-After`, same-origin CSRF checks, strict CSP & security headers, and `.env` configuration.
- **Local SQLite database** — single local file at `./data/messenger.db` (`/opt/wolke-abri/data/messenger.db` on Ubuntu) using Node.js 22's built-in `node:sqlite`.

---

## One-Command Ubuntu Server Install

Point your domain's DNS **`A` record** (e.g. `chat.yourdomain.com`) to your Ubuntu server's IPv4 address, SSH in, and run:

```bash
git clone https://github.com/unmoein/WolkeMessenger.git
cd WolkeMessenger
sudo bash install-ubuntu.sh
```

The interactive installer prompts for your domain, Let's Encrypt email, owner username/password, and channel name, then automatically:
1. Installs **Node.js 22**, **SQLite**, **Nginx**, and **Certbot**.
2. Creates a dedicated non-root `wolke` system user and installs the app into `/opt/wolke-abri`.
3. Writes `/opt/wolke-abri/.env` (`chmod 600`) and locks down `/opt/wolke-abri/data` (`chmod 700`).
4. Installs and starts a hardened `systemd` service (`wolke-abri`).
5. Configures **Nginx** (unbuffered SSE proxying), **UFW** firewall rules, and **Certbot** so the app is live over **HTTPS on port 443** with automatic certificate renewal (`certbot.timer`).

### Updating safely (preserves database, `.env`, and SSL)

```bash
cd WolkeMessenger
git pull
sudo bash install-ubuntu.sh
```

### Logs, service control & SQLite backups

```bash
# Check service status
sudo systemctl status wolke-abri

# Follow live logs
sudo journalctl -u wolke-abri -f

# Restart the service
sudo systemctl restart wolke-abri

# Live hot backup of SQLite (safe while the app is running)
sudo sqlite3 /opt/wolke-abri/data/messenger.db ".backup '/var/backups/wolke-abri-$(date +%F).db'"

# Restore from a backup (stop service first, restore, fix ownership, start)
sudo systemctl stop wolke-abri
sudo cp /var/backups/wolke-abri-YYYY-MM-DD.db /opt/wolke-abri/data/messenger.db
sudo chown wolke:wolke /opt/wolke-abri/data/messenger.db
sudo systemctl start wolke-abri
```

---

## Local Development & Tests (Node.js 22+)

Zero `npm install` needed — uses Node.js 22 built-ins (`node:sqlite`, `node:http`, `node:crypto`, `node:test`).

```bash
cp .env.example .env
# For local HTTP without HTTPS, set NODE_ENV=development and TRUST_PROXY=false in .env
npm start
```

Open `http://127.0.0.1:3000`.

Run the automated test suite:

```bash
npm test
```

## Docker (optional)

```bash
cp .env.example .env
docker compose up -d --build
```
