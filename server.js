'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./lib/config');
const db = require('./lib/db');
const auth = require('./lib/auth');
const realtime = require('./lib/realtime');
const rateLimiter = require('./lib/ratelimit');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

const cleanupInterval = setInterval(() => db.deleteExpiredSessions(), 60 * 60_000);
if (typeof cleanupInterval.unref === 'function') cleanupInterval.unref();

function getClientIp(req) {
  if (config.trustProxy) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) {
      return fwd.split(',')[0].trim();
    }
  }
  return req.socket.remoteAddress || 'unknown';
}

function isSecureRequest(req) {
  if (config.isProduction) return true;
  if (config.trustProxy) {
    return req.headers['x-forwarded-proto'] === 'https';
  }
  return Boolean(req.socket.encrypted);
}

function setSecurityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none';"
  );
  if (config.isProduction && isSecureRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendRateLimited(res, retryAfterMs, message) {
  const retrySec = Math.max(1, Math.ceil((retryAfterMs || 1000) / 1000));
  return sendJson(res, 429, { error: message }, { 'Retry-After': String(retrySec) });
}

function readJsonBody(req, maxBytes = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function getExpectedHost(req) {
  const raw =
    req.headers['x-forwarded-host'] && config.trustProxy
      ? String(req.headers['x-forwarded-host']).split(',')[0].trim()
      : String(req.headers.host || '').trim();
  return raw.toLowerCase();
}

function checkSameOrigin(req) {
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite === 'cross-site') return false;

  // Reject classic HTML form content types on state-changing API calls.
  const contentType = String(req.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (
    contentType === 'application/x-www-form-urlencoded' ||
    contentType === 'multipart/form-data' ||
    contentType === 'text/plain'
  ) {
    return false;
  }

  const expectedHost = getExpectedHost(req);
  const origin = req.headers.origin;
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  const referer = req.headers.referer;
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  return true;
}

function getAuthenticatedSession(req) {
  const cookies = auth.parseCookies(req.headers.cookie);
  const rawToken = cookies[config.cookieName];
  if (!rawToken) return null;
  const sessionId = auth.hashSessionToken(rawToken);
  return db.getSessionWithUser(sessionId);
}

function createSessionCookie(req, res, user) {
  const rawToken = auth.generateSessionToken();
  const sessionId = auth.hashSessionToken(rawToken);
  const maxAgeSeconds = config.sessionDays * 86400;
  db.createSession({
    id: sessionId,
    userId: user.id,
    label: auth.parseDeviceLabel(req.headers['user-agent']),
    ip: getClientIp(req),
    expiresAt: Date.now() + maxAgeSeconds * 1000,
  });
  const cookieHeader = auth.buildCookieHeader(config.cookieName, rawToken, {
    maxAgeSeconds,
    secure: isSecureRequest(req),
  });
  res.setHeader('Set-Cookie', cookieHeader);
  return sessionId;
}

function clearSessionCookie(req, res) {
  const cookieHeader = auth.buildCookieHeader(config.cookieName, '', {
    maxAgeSeconds: 0,
    secure: isSecureRequest(req),
  });
  res.setHeader('Set-Cookie', cookieHeader);
}

function validateMessageBody(raw) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return { ok: false, error: 'Message cannot be empty.' };
  if (text.length > config.maxMessageLength) {
    return {
      ok: false,
      error: `Message must be under ${config.maxMessageLength} characters.`,
    };
  }
  return { ok: true, value: text };
}

function buildBootstrapPayload(user) {
  const owner = db.getOwnerUser();
  const onlineIds = new Set(realtime.getOnlineUserIds());
  const channel = db.getChannelSummaryForUser(user.id);
  const threads =
    user.role === 'admin'
      ? db.listThreadsForAdmin(user.id, onlineIds)
      : [db.getOwnerThreadForUser(user.id, owner, onlineIds)];

  return {
    user,
    owner,
    channel,
    threads,
  };
}

function serveStatic(req, res, pathname) {
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.normalize(filePath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(config.publicDir, filePath);

  if (!fullPath.startsWith(config.publicDir + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stats) => {
    if (err || !stats.isFile()) {
      // SPA fallback to index.html for non-API HTML navigation routes.
      if (!path.extname(pathname)) {
        const indexPath = path.join(config.publicDir, 'index.html');
        fs.readFile(indexPath, (readErr, data) => {
          if (readErr) {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache',
          });
          res.end(data);
        });
        return;
      }
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method || 'GET';

  // CSRF defense for state-changing endpoints.
  if (method !== 'GET' && method !== 'HEAD' && !checkSameOrigin(req)) {
    return sendJson(res, 403, { error: 'Cross-origin request rejected.' });
  }

  const ip = getClientIp(req);

  // ---------- PUBLIC AUTH ENDPOINTS ----------

  if (pathname === '/api/health' && method === 'GET') {
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/auth/register' && method === 'POST') {
    const rl = rateLimiter.allow(`register:${ip}`, 12, 10 * 60_000);
    if (!rl.ok) {
      return sendRateLimited(res, rl.retryAfterMs, 'Too many signup attempts. Please wait a bit.');
    }

    const body = await readJsonBody(req);
    const uCheck = auth.validateUsername(body.username);
    if (!uCheck.ok) return sendJson(res, 400, { error: uCheck.error });

    const pCheck = auth.validatePassword(body.password);
    if (!pCheck.ok) return sendJson(res, 400, { error: pCheck.error });

    const existing = db.getUserWithHashByUsername(uCheck.value);
    if (existing) {
      return sendJson(res, 409, { error: 'That username is already taken.' });
    }

    const passwordHash = await auth.hashPasswordAsync(pCheck.value);

    let user;
    try {
      user = db.createUser(uCheck.value, passwordHash);
    } catch {
      return sendJson(res, 409, { error: 'That username is already taken.' });
    }

    createSessionCookie(req, res, user);

    // Notify connected clients of updated member count & notify admin of new thread.
    const meta = db.getChannelMeta();
    realtime.broadcastAll('channel:meta', meta);
    realtime.sendToAdmins('thread:new', {
      peerUserId: user.id,
      username: user.username,
      avatarColor: user.avatarColor,
      createdAt: user.createdAt,
      online: false,
      unreadCount: 0,
      lastMessage: null,
    });

    return sendJson(res, 201, buildBootstrapPayload(user));
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const rl = rateLimiter.allow(`login:${ip}`, 25, 10 * 60_000);
    if (!rl.ok) {
      return sendRateLimited(res, rl.retryAfterMs, 'Too many login attempts. Please wait a bit.');
    }

    const body = await readJsonBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');

    if (!username || !password) {
      return sendJson(res, 400, { error: 'Enter both username and password.' });
    }

    const row = db.getUserWithHashByUsername(username);
    const valid = await auth.verifyPasswordAsync(password, row ? row.password_hash : null);
    if (!row || !valid) {
      return sendJson(res, 401, { error: 'Invalid username or password.' });
    }

    const user = {
      id: row.id,
      username: row.username,
      role: row.role,
      avatarColor: row.avatar_color,
      createdAt: row.created_at,
    };

    createSessionCookie(req, res, user);
    return sendJson(res, 200, buildBootstrapPayload(user));
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    const session = getAuthenticatedSession(req);
    if (session) {
      db.deleteSession(session.sessionId);
      realtime.closeSession(session.sessionId);
    }
    clearSessionCookie(req, res);
    return sendJson(res, 200, { ok: true });
  }

  // ---------- AUTHENTICATED ENDPOINTS ----------

  const session = getAuthenticatedSession(req);
  if (pathname === '/api/bootstrap' && method === 'GET') {
    if (!session) {
      return sendJson(res, 200, { authenticated: false });
    }
    return sendJson(res, 200, { authenticated: true, ...buildBootstrapPayload(session.user) });
  }

  if (!session) {
    return sendJson(res, 401, { error: 'Authentication required.' });
  }
  const { user, sessionId } = session;

  // Active sessions management
  if (pathname === '/api/sessions' && method === 'GET') {
    const list = db.listSessionsForUser(user.id).map((s) => ({
      ...s,
      isCurrent: s.id === sessionId,
    }));
    return sendJson(res, 200, { sessions: list });
  }

  if (pathname === '/api/sessions/revoke-others' && method === 'POST') {
    const revokedIds = db.deleteOtherSessions(user.id, sessionId);
    if (revokedIds.length > 0) {
      realtime.closeSessions(revokedIds);
    }
    return sendJson(res, 200, { ok: true, revokedCount: revokedIds.length });
  }

  const sessionDeleteMatch = pathname.match(/^\/api\/sessions\/([a-f0-9]+)$/);
  if (sessionDeleteMatch && method === 'DELETE') {
    const targetId = sessionDeleteMatch[1];
    const deleted = db.deleteSession(targetId, user.id);
    if (!deleted) return sendJson(res, 404, { error: 'Session not found.' });
    realtime.closeSession(targetId);
    if (targetId === sessionId) {
      clearSessionCookie(req, res);
    }
    return sendJson(res, 200, { ok: true, revokedCurrent: targetId === sessionId });
  }

  // Real-time SSE stream
  if (pathname === '/api/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');

    const broadcastOffline = () => {
      if (user.role === 'admin') {
        realtime.broadcastAll('presence', { userId: user.id, role: 'admin', online: false });
      } else {
        realtime.sendToAdmins('presence', { userId: user.id, role: 'user', online: false });
      }
    };

    const client = {
      res,
      userId: user.id,
      role: user.role,
      sessionId,
      onOffline: broadcastOffline,
    };
    const becameOnline = realtime.add(client);
    realtime.sendRaw(client, 'connected', { userId: user.id });

    if (becameOnline) {
      if (user.role === 'admin') {
        realtime.broadcastAll('presence', { userId: user.id, role: 'admin', online: true });
      } else {
        realtime.sendToAdmins('presence', { userId: user.id, role: 'user', online: true });
      }
    }

    const cleanup = () => realtime.remove(client);
    req.on('close', cleanup);
    res.on('close', cleanup);
    return;
  }

  // ---------- OWNER CHANNEL ENDPOINTS ----------

  if (pathname === '/api/channel' && method === 'PATCH') {
    if (user.role !== 'admin') {
      return sendJson(res, 403, { error: 'Only the channel owner can edit channel info.' });
    }
    const body = await readJsonBody(req);
    const title = String(body.title || '').trim();
    const description = String(body.description || '').trim();
    if (title.length < 1 || title.length > 60) {
      return sendJson(res, 400, { error: 'Channel title must be between 1 and 60 characters.' });
    }
    if (description.length > 240) {
      return sendJson(res, 400, { error: 'Description must be under 240 characters.' });
    }
    const updated = db.updateChannelMeta(title, description);
    realtime.broadcastAll('channel:meta', updated);
    return sendJson(res, 200, updated);
  }

  if (pathname === '/api/channel/messages' && method === 'GET') {
    const beforeId = searchParams.get('before')
      ? Number.parseInt(searchParams.get('before'), 10)
      : null;
    const limit = searchParams.get('limit') || 80;
    const page = db.listChannelMessages({ beforeId, limit });
    return sendJson(res, 200, page);
  }

  if (pathname === '/api/channel/messages' && method === 'POST') {
    if (user.role !== 'admin') {
      return sendJson(res, 403, { error: 'Only the channel owner can post here.' });
    }
    const ipRl = rateLimiter.allow(`msg-ip:${ip}`, 60, 60_000);
    if (!ipRl.ok) {
      return sendRateLimited(res, ipRl.retryAfterMs, 'Sending too fast. Slow down a moment.');
    }
    const userRl = rateLimiter.allow(`msg-user:${user.id}`, 45, 60_000);
    if (!userRl.ok) {
      return sendRateLimited(res, userRl.retryAfterMs, 'Sending too fast. Slow down a moment.');
    }

    const body = await readJsonBody(req);
    const check = validateMessageBody(body.body);
    if (!check.ok) return sendJson(res, 400, { error: check.error });

    const message = db.createChannelMessage(user.id, check.value);
    db.markChannelRead(user.id, message.id);
    realtime.broadcastAll('channel:message', message);
    return sendJson(res, 201, { message });
  }

  const channelMsgMatch = pathname.match(/^\/api\/channel\/messages\/(\d+)$/);
  if (channelMsgMatch && method === 'PATCH') {
    if (user.role !== 'admin') {
      return sendJson(res, 403, { error: 'Only the channel owner can edit channel posts.' });
    }
    const id = Number.parseInt(channelMsgMatch[1], 10);
    const body = await readJsonBody(req);
    const check = validateMessageBody(body.body);
    if (!check.ok) return sendJson(res, 400, { error: check.error });

    const updated = db.updateChannelMessage(id, check.value);
    if (!updated) return sendJson(res, 404, { error: 'Post not found.' });
    realtime.broadcastAll('channel:message:updated', updated);
    return sendJson(res, 200, { message: updated });
  }

  if (channelMsgMatch && method === 'DELETE') {
    if (user.role !== 'admin') {
      return sendJson(res, 403, { error: 'Only the channel owner can delete channel posts.' });
    }
    const id = Number.parseInt(channelMsgMatch[1], 10);
    const deleted = db.deleteChannelMessage(id);
    if (!deleted) return sendJson(res, 404, { error: 'Post not found.' });
    const lastMessage = db.getLatestChannelMessage();
    realtime.broadcastAll('channel:message:deleted', { id, lastMessage });
    return sendJson(res, 200, { ok: true, lastMessage });
  }

  if (pathname === '/api/channel/read' && method === 'POST') {
    const body = await readJsonBody(req);
    const lastReadMessageId = db.markChannelRead(user.id, body.messageId);
    realtime.sendToUser(user.id, 'channel:read', { lastReadMessageId });
    return sendJson(res, 200, { lastReadMessageId });
  }

  // ---------- DIRECT MESSAGES ENDPOINTS ----------

  const dmMessagesMatch = pathname.match(/^\/api\/dm\/(\d+)\/messages$/);
  if (dmMessagesMatch && method === 'GET') {
    const peerUserId = Number.parseInt(dmMessagesMatch[1], 10);
    if (user.role !== 'admin' && peerUserId !== user.id) {
      return sendJson(res, 403, { error: 'Forbidden.' });
    }
    const peer = db.getUserById(peerUserId);
    if (!peer || peer.role === 'admin') {
      return sendJson(res, 404, { error: 'Conversation not found.' });
    }
    const beforeId = searchParams.get('before')
      ? Number.parseInt(searchParams.get('before'), 10)
      : null;
    const limit = searchParams.get('limit') || 100;
    const page = db.listDirectMessages(peerUserId, { beforeId, limit });
    return sendJson(res, 200, page);
  }

  if (dmMessagesMatch && method === 'POST') {
    const peerUserId = Number.parseInt(dmMessagesMatch[1], 10);
    if (user.role !== 'admin' && peerUserId !== user.id) {
      return sendJson(res, 403, { error: 'Forbidden.' });
    }
    const peer = db.getUserById(peerUserId);
    if (!peer || peer.role === 'admin') {
      return sendJson(res, 404, { error: 'Conversation not found.' });
    }

    const ipRl = rateLimiter.allow(`msg-ip:${ip}`, 60, 60_000);
    if (!ipRl.ok) {
      return sendRateLimited(res, ipRl.retryAfterMs, 'Sending too fast. Slow down a moment.');
    }
    const userRl = rateLimiter.allow(`msg-user:${user.id}`, 45, 60_000);
    if (!userRl.ok) {
      return sendRateLimited(res, userRl.retryAfterMs, 'Sending too fast. Slow down a moment.');
    }

    const body = await readJsonBody(req);
    const check = validateMessageBody(body.body);
    if (!check.ok) return sendJson(res, 400, { error: check.error });

    const message = db.createDirectMessage(peerUserId, user.id, check.value);

    // Deliver strictly to the peer user and the admin(s).
    realtime.sendToUser(peerUserId, 'dm:message', message);
    realtime.sendToAdmins('dm:message', message);

    return sendJson(res, 201, { message });
  }

  const dmReadMatch = pathname.match(/^\/api\/dm\/(\d+)\/read$/);
  if (dmReadMatch && method === 'POST') {
    const peerUserId = Number.parseInt(dmReadMatch[1], 10);
    if (user.role !== 'admin' && peerUserId !== user.id) {
      return sendJson(res, 403, { error: 'Forbidden.' });
    }
    const result = db.markDirectMessagesRead(peerUserId, user.id);
    if (result.updated > 0) {
      const payload = { peerUserId, readerId: user.id, readAt: result.readAt };
      realtime.sendToUser(peerUserId, 'dm:read', payload);
      realtime.sendToAdmins('dm:read', payload);
    }
    return sendJson(res, 200, { ok: true, updated: result.updated });
  }

  const dmDeleteMatch = pathname.match(/^\/api\/dm\/messages\/(\d+)$/);
  if (dmDeleteMatch && method === 'DELETE') {
    const id = Number.parseInt(dmDeleteMatch[1], 10);
    const existing = db.getDirectMessageById(id);
    if (!existing) return sendJson(res, 404, { error: 'Message not found.' });
    // Prevent non-admins from discovering or touching another user's conversation.
    if (user.role !== 'admin' && existing.peerUserId !== user.id) {
      return sendJson(res, 404, { error: 'Message not found.' });
    }
    if (user.role !== 'admin' && existing.senderId !== user.id) {
      return sendJson(res, 403, { error: 'You can only delete your own messages.' });
    }
    db.deleteDirectMessage(id);
    const owner = db.getOwnerUser();
    const lastMessage = db.getLatestDirectMessage(existing.peerUserId);
    const unreadForUser = db.getDirectUnreadCount(existing.peerUserId, existing.peerUserId);
    const unreadForAdmin = owner
      ? db.getDirectUnreadCount(existing.peerUserId, owner.id)
      : 0;
    realtime.sendToUser(existing.peerUserId, 'dm:message:deleted', {
      id,
      peerUserId: existing.peerUserId,
      lastMessage,
      unreadCount: unreadForUser,
    });
    realtime.sendToAdmins('dm:message:deleted', {
      id,
      peerUserId: existing.peerUserId,
      lastMessage,
      unreadCount: unreadForAdmin,
    });
    return sendJson(res, 200, { ok: true, lastMessage });
  }

  return sendJson(res, 404, { error: 'Not found.' });
}

const server = http.createServer(async (req, res) => {
  setSecurityHeaders(req, res);
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (err) {
    const status = err && Number.isInteger(err.status) ? err.status : 500;
    if (status >= 500) {
      console.error('[server error]', err);
    }
    if (!res.headersSent) {
      sendJson(res, status, {
        error: status >= 500 ? 'Internal server error.' : err.message,
      });
    } else {
      res.end();
    }
  }
});

let shuttingDown = false;
function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}, shutting down wolke(Abri) cleanly...`);
  clearInterval(cleanupInterval);
  realtime.closeAll();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => {
    db.close();
    process.exit(0);
  }, 3000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

server.listen(config.port, config.host, () => {
  const addr = server.address();
  const actualPort = addr && typeof addr === 'object' ? addr.port : config.port;
  console.log(`\nwolke(Abri) messenger running on http://${config.host}:${actualPort}`);
  console.log(`Local SQLite database: ${config.dbPath}`);
  const genPwd = db.getGeneratedAdminPassword();
  if (genPwd) {
    console.log('------------------------------------------------------------');
    console.log('Created initial owner account (save these credentials!):');
    console.log(`  Username: ${config.adminUsername}`);
    console.log(`  Password: ${genPwd}`);
    console.log('Tip: Set ADMIN_USERNAME / ADMIN_PASSWORD in .env next time.');
    console.log('------------------------------------------------------------\n');
  }
});
