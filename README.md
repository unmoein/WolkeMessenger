# wolke(Abri)

A tiny, zero-dependency, cloud-themed text messenger designed to run on your own Ubuntu server and domain with **all data stored locally in SQLite**.

## Features

- **Username & password auth** — users pick a username and password to sign up or log in. Passwords are hashed with `scrypt` + per-user random salt, and sessions use `HttpOnly` cookies stored as SHA-256 hashes in SQLite.
- **Owner-only broadcast channel** — everyone can read updates in real time; only the owner (`admin`) can post, edit, delete, and rename the channel.
- **Private 1-on-1 direct messages** — every user can message the owner privately; users cannot see each other or each other's messages.
- **Text-only** — no photo or video uploads, keeping disk usage, bandwidth, and attack surface minimal.
- **Real-time updates** — instant delivery, presence dots, unread badges, and read receipts (`✓` / `✓✓`) via Server-Sent Events (SSE).
- **Active sessions** — users can view and revoke signed-in devices.
- **Local database** — single SQLite file at `/opt/wolke-abri/data/messenger.db` (zero external database or cloud services required).

---

## One-Command Ubuntu Server Install (Recommended)

Point your domain's DNS **`A` record** (e.g. `chat.yourdomain.com`) to your Ubuntu server's IPv4 address, SSH into your server, and run:

```bash
git clone https://github.com/unmoein/WolkeMessenger.git
cd WolkeMessenger
sudo bash install-ubuntu.sh
```

The installer asks for your domain, Let's Encrypt email, owner username/password, and channel name, then automatically:
1. Installs **Node.js 22**, **SQLite**, **Nginx**, and **Certbot**.
2. Creates the `wolke` system user and installs the app into `/opt/wolke-abri`.
3. Generates `/opt/wolke-abri/.env` with locked-down permissions (`chmod 600`).
4. Installs and starts the `wolke-abri` `systemd` service (auto-restarts on crashes and reboots).
5. Configures **Nginx** + **Certbot** so your site is served live over **HTTPS on port 443** (`https://chat.yourdomain.com`) with automatic SSL renewal and unbuffered real-time SSE streaming.

### Updating later
Pull the latest code and re-run the installer — it preserves your local SQLite database and asks if you want to keep your `.env`:

```bash
cd WolkeMessenger
git pull
sudo bash install-ubuntu.sh
```

### Useful commands on Ubuntu
```bash
# View live logs
sudo journalctl -u wolke-abri -f

# Restart the app
sudo systemctl restart wolke-abri

# Live backup of your SQLite database (safe while running)
sudo sqlite3 /opt/wolke-abri/data/messenger.db ".backup '/var/backups/wolke-abri-$(date +%F).db'"
```

---

## Local development (Node.js 22+)

Zero `npm install` needed — uses Node.js 22 built-in `node:sqlite`, `node:http`, and `node:crypto`.

```bash
cp .env.example .env
# For local HTTP without HTTPS, set NODE_ENV=development and TRUST_PROXY=false in .env
npm start
```

Open `http://127.0.0.1:3000`.

## Docker (optional)

```bash
cp .env.example .env
docker compose up -d --build
```
