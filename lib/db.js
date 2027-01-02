'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { hashPassword, pickAvatarColor } = require('./auth');

fs.mkdirSync(config.dataDir, { recursive: true });

const db = new DatabaseSync(config.dbPath);

// Pragmas tuned for a lightweight single-server messaging DB.
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

// Schema definition — text-only messages, local SQLite storage.
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    username_lower TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'user')) DEFAULT 'user',
    avatar_color TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    ip TEXT,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

  CREATE TABLE IF NOT EXISTS channel_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS channel_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    edited_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS channel_reads (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    last_read_message_id INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS direct_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    peer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    read_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_dm_peer_id ON direct_messages(peer_user_id, id);
  CREATE INDEX IF NOT EXISTS idx_dm_unread ON direct_messages(peer_user_id, sender_id, read_at);
`);

let generatedAdminPassword = null;

function ensureSeedData() {
  const now = Date.now();

  // Seed owner/admin account if none exists.
  const existingAdmin = db
    .prepare("SELECT id, username FROM users WHERE role = 'admin' LIMIT 1")
    .get();

  let adminId;
  if (!existingAdmin) {
    const adminUsername = config.adminUsername || 'owner';
    let adminPassword = config.adminPassword;
    if (!adminPassword) {
      adminPassword = crypto.randomBytes(12).toString('base64url');
      generatedAdminPassword = adminPassword;
    }
    const res = db
      .prepare(
        `INSERT INTO users (username, username_lower, password_hash, role, avatar_color, created_at)
         VALUES (?, ?, ?, 'admin', ?, ?)`
      )
      .run(
        adminUsername,
        adminUsername.toLowerCase(),
        hashPassword(adminPassword),
        '#2b7bb9',
        now
      );
    adminId = Number(res.lastInsertRowid);
  } else {
    adminId = existingAdmin.id;
  }

  // Seed channel metadata.
  const meta = db.prepare('SELECT id FROM channel_meta WHERE id = 1').get();
  if (!meta) {
    db.prepare(
      'INSERT INTO channel_meta (id, title, description, updated_at) VALUES (1, ?, ?, ?)'
    ).run(config.channelName, config.channelDescription, now);
  }

  // Seed a friendly welcome post so the channel isn't empty on first visit.
  const channelCount = db
    .prepare('SELECT COUNT(*) AS count FROM channel_messages')
    .get().count;
  if (channelCount === 0) {
    db.prepare(
      'INSERT INTO channel_messages (author_id, body, created_at) VALUES (?, ?, ?)'
    ).run(
      adminId,
      'Welcome to my channel! Only I can post updates here — feel free to send me a direct message anytime using the chat on the left.',
      now
    );
  }
}

ensureSeedData();

function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    avatarColor: row.avatar_color,
    createdAt: row.created_at,
  };
}

function getOwnerUser() {
  const row = db
    .prepare(
      "SELECT id, username, role, avatar_color, created_at FROM users WHERE role = 'admin' LIMIT 1"
    )
    .get();
  return sanitizeUser(row);
}

function getUserById(id) {
  const row = db
    .prepare(
      'SELECT id, username, role, avatar_color, created_at FROM users WHERE id = ?'
    )
    .get(id);
  return sanitizeUser(row);
}

function getUserWithHashByUsername(username) {
  return db
    .prepare(
      'SELECT id, username, username_lower, password_hash, role, avatar_color, created_at FROM users WHERE username_lower = ?'
    )
    .get(String(username).toLowerCase());
}

function createUser(username, passwordHash) {
  const now = Date.now();
  const res = db
    .prepare(
      `INSERT INTO users (username, username_lower, password_hash, role, avatar_color, created_at)
       VALUES (?, ?, ?, 'user', ?, ?)`
    )
    .run(
      username,
      username.toLowerCase(),
      passwordHash,
      pickAvatarColor(username),
      now
    );
  return getUserById(Number(res.lastInsertRowid));
}

function getMemberCount() {
  return db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
}

function createSession({ id, userId, label, ip, expiresAt }) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO sessions (id, user_id, label, ip, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, userId, label, ip || '', now, now, expiresAt);
}

function getSessionWithUser(sessionId) {
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, s.label, s.last_seen_at,
              u.id, u.username, u.role, u.avatar_color, u.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = ? AND s.expires_at > ?`
    )
    .get(sessionId, now);
  if (!row) return null;

  // Throttle last_seen_at updates to once per minute to reduce disk writes.
  if (now - row.last_seen_at > 60_000) {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(
      now,
      sessionId
    );
  }
  return {
    sessionId: row.session_id,
    expiresAt: row.expires_at,
    user: sanitizeUser(row),
  };
}

function listSessionsForUser(userId) {
  const now = Date.now();
  return db
    .prepare(
      `SELECT id, label, ip, created_at, last_seen_at, expires_at
       FROM sessions
       WHERE user_id = ? AND expires_at > ?
       ORDER BY last_seen_at DESC`
    )
    .all(userId, now)
    .map((r) => ({
      id: r.id,
      label: r.label,
      ip: r.ip,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      expiresAt: r.expires_at,
    }));
}

function deleteSession(sessionId, userId) {
  if (userId !== undefined) {
    return db
      .prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?')
      .run(sessionId, userId).changes;
  }
  return db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId).changes;
}

function deleteOtherSessions(userId, currentSessionId) {
  const rows = db
    .prepare('SELECT id FROM sessions WHERE user_id = ? AND id != ?')
    .all(userId, currentSessionId);
  if (rows.length === 0) return [];
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(
    userId,
    currentSessionId
  );
  return rows.map((r) => r.id);
}

function deleteExpiredSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
}

function getChannelMeta() {
  const row = db
    .prepare('SELECT title, description, updated_at FROM channel_meta WHERE id = 1')
    .get();
  return {
    title: row.title,
    description: row.description,
    updatedAt: row.updated_at,
    memberCount: getMemberCount(),
  };
}

function updateChannelMeta(title, description) {
  const now = Date.now();
  db.prepare(
    'UPDATE channel_meta SET title = ?, description = ?, updated_at = ? WHERE id = 1'
  ).run(title, description, now);
  return getChannelMeta();
}

function formatChannelMessage(row) {
  return {
    id: row.id,
    authorId: row.author_id,
    authorUsername: row.author_username,
    authorAvatarColor: row.author_avatar_color,
    body: row.body,
    createdAt: row.created_at,
    editedAt: row.edited_at,
  };
}

function listChannelMessages({ beforeId = null, limit = 80 } = {}) {
  const safeLimit = Math.min(Math.max(1, Number(limit) || 80), 200);
  const fetchLimit = safeLimit + 1;
  let rows;
  if (beforeId) {
    rows = db
      .prepare(
        `SELECT m.id, m.author_id, m.body, m.created_at, m.edited_at,
                u.username AS author_username, u.avatar_color AS author_avatar_color
         FROM channel_messages m
         JOIN users u ON u.id = m.author_id
         WHERE m.id < ?
         ORDER BY m.id DESC
         LIMIT ?`
      )
      .all(beforeId, fetchLimit);
  } else {
    rows = db
      .prepare(
        `SELECT m.id, m.author_id, m.body, m.created_at, m.edited_at,
                u.username AS author_username, u.avatar_color AS author_avatar_color
         FROM channel_messages m
         JOIN users u ON u.id = m.author_id
         ORDER BY m.id DESC
         LIMIT ?`
      )
      .all(fetchLimit);
  }
  const hasMore = rows.length > safeLimit;
  const page = hasMore ? rows.slice(0, safeLimit) : rows;
  return {
    messages: page.reverse().map(formatChannelMessage),
    hasMore,
  };
}

function getLatestChannelMessage() {
  const row = db
    .prepare(
      `SELECT m.id, m.body, m.created_at, u.username AS author_username
       FROM channel_messages m
       JOIN users u ON u.id = m.author_id
       ORDER BY m.id DESC
       LIMIT 1`
    )
    .get();
  return row
    ? {
        id: row.id,
        body: row.body,
        createdAt: row.created_at,
        authorUsername: row.author_username,
      }
    : null;
}

function getChannelMessageById(id) {
  const row = db
    .prepare(
      `SELECT m.id, m.author_id, m.body, m.created_at, m.edited_at,
              u.username AS author_username, u.avatar_color AS author_avatar_color
       FROM channel_messages m
       JOIN users u ON u.id = m.author_id
       WHERE m.id = ?`
    )
    .get(id);
  return row ? formatChannelMessage(row) : null;
}

function createChannelMessage(authorId, body) {
  const now = Date.now();
  const res = db
    .prepare(
      'INSERT INTO channel_messages (author_id, body, created_at) VALUES (?, ?, ?)'
    )
    .run(authorId, body, now);
  return getChannelMessageById(Number(res.lastInsertRowid));
}

function updateChannelMessage(id, body) {
  const now = Date.now();
  const changes = db
    .prepare('UPDATE channel_messages SET body = ?, edited_at = ? WHERE id = ?')
    .run(body, now, id).changes;
  return changes > 0 ? getChannelMessageById(id) : null;
}

function deleteChannelMessage(id) {
  return db.prepare('DELETE FROM channel_messages WHERE id = ?').run(id).changes > 0;
}

function getChannelSummaryForUser(userId) {
  const readRow = db
    .prepare('SELECT last_read_message_id FROM channel_reads WHERE user_id = ?')
    .get(userId);
  const lastReadId = readRow ? readRow.last_read_message_id : 0;

  const lastMessage = getLatestChannelMessage();

  const unreadCount = db
    .prepare('SELECT COUNT(*) AS count FROM channel_messages WHERE id > ?')
    .get(lastReadId).count;

  return {
    ...getChannelMeta(),
    unreadCount,
    lastReadMessageId: lastReadId,
    lastMessage,
  };
}

function markChannelRead(userId, upToId) {
  const maxRow = db
    .prepare('SELECT MAX(id) AS max_id FROM channel_messages')
    .get();
  const maxId = maxRow && maxRow.max_id ? maxRow.max_id : 0;
  const parsed = Number.isInteger(Number(upToId)) && Number(upToId) > 0 ? Number(upToId) : maxId;
  const targetId = Math.max(0, Math.min(maxId, parsed));
  db.prepare(
    `INSERT INTO channel_reads (user_id, last_read_message_id)
     VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET last_read_message_id = MAX(last_read_message_id, excluded.last_read_message_id)`
  ).run(userId, targetId);
  return targetId;
}

function formatDirectMessage(row) {
  return {
    id: row.id,
    peerUserId: row.peer_user_id,
    senderId: row.sender_id,
    senderUsername: row.sender_username,
    body: row.body,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

function listDirectMessages(peerUserId, { beforeId = null, limit = 100 } = {}) {
  const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 200);
  const fetchLimit = safeLimit + 1;
  let rows;
  if (beforeId) {
    rows = db
      .prepare(
        `SELECT m.id, m.peer_user_id, m.sender_id, m.body, m.created_at, m.read_at,
                u.username AS sender_username
         FROM direct_messages m
         JOIN users u ON u.id = m.sender_id
         WHERE m.peer_user_id = ? AND m.id < ?
         ORDER BY m.id DESC
         LIMIT ?`
      )
      .all(peerUserId, beforeId, fetchLimit);
  } else {
    rows = db
      .prepare(
        `SELECT m.id, m.peer_user_id, m.sender_id, m.body, m.created_at, m.read_at,
                u.username AS sender_username
         FROM direct_messages m
         JOIN users u ON u.id = m.sender_id
         WHERE m.peer_user_id = ?
         ORDER BY m.id DESC
         LIMIT ?`
      )
      .all(peerUserId, fetchLimit);
  }
  const hasMore = rows.length > safeLimit;
  const page = hasMore ? rows.slice(0, safeLimit) : rows;
  return {
    messages: page.reverse().map(formatDirectMessage),
    hasMore,
  };
}

function getLatestDirectMessage(peerUserId) {
  const row = db
    .prepare(
      `SELECT id, body, created_at, sender_id
       FROM direct_messages
       WHERE peer_user_id = ?
       ORDER BY id DESC
       LIMIT 1`
    )
    .get(peerUserId);
  return row
    ? {
        id: row.id,
        body: row.body,
        createdAt: row.created_at,
        senderId: row.sender_id,
      }
    : null;
}

function getDirectUnreadCount(peerUserId, viewerUserId) {
  return db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM direct_messages
       WHERE peer_user_id = ? AND sender_id != ? AND read_at IS NULL`
    )
    .get(peerUserId, viewerUserId).count;
}

function getDirectMessageById(id) {
  const row = db
    .prepare(
      `SELECT m.id, m.peer_user_id, m.sender_id, m.body, m.created_at, m.read_at,
              u.username AS sender_username
       FROM direct_messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.id = ?`
    )
    .get(id);
  return row ? formatDirectMessage(row) : null;
}

function createDirectMessage(peerUserId, senderId, body) {
  const now = Date.now();
  const res = db
    .prepare(
      `INSERT INTO direct_messages (peer_user_id, sender_id, body, created_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(peerUserId, senderId, body, now);
  return getDirectMessageById(Number(res.lastInsertRowid));
}

function deleteDirectMessage(id) {
  return db.prepare('DELETE FROM direct_messages WHERE id = ?').run(id).changes > 0;
}

function markDirectMessagesRead(peerUserId, readerUserId) {
  const now = Date.now();
  const res = db
    .prepare(
      `UPDATE direct_messages
       SET read_at = ?
       WHERE peer_user_id = ? AND sender_id != ? AND read_at IS NULL`
    )
    .run(now, peerUserId, readerUserId);
  return { updated: res.changes, readAt: now };
}

function listThreadsForAdmin(adminId, onlineIdsSet) {
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.avatar_color, u.created_at,
              lm.id AS last_msg_id, lm.body AS last_msg_body,
              lm.created_at AS last_msg_at, lm.sender_id AS last_msg_sender_id,
              (SELECT COUNT(*) FROM direct_messages d2
               WHERE d2.peer_user_id = u.id AND d2.sender_id != ? AND d2.read_at IS NULL) AS unread_count
       FROM users u
       LEFT JOIN direct_messages lm ON lm.id = (
         SELECT d.id FROM direct_messages d
         WHERE d.peer_user_id = u.id
         ORDER BY d.id DESC
         LIMIT 1
       )
       WHERE u.role = 'user'
       ORDER BY COALESCE(lm.created_at, u.created_at) DESC`
    )
    .all(adminId);

  return rows.map((r) => ({
    peerUserId: r.id,
    username: r.username,
    avatarColor: r.avatar_color,
    createdAt: r.created_at,
    online: onlineIdsSet.has(r.id),
    unreadCount: r.unread_count,
    lastMessage: r.last_msg_id
      ? {
          id: r.last_msg_id,
          body: r.last_msg_body,
          createdAt: r.last_msg_at,
          senderId: r.last_msg_sender_id,
        }
      : null,
  }));
}

function getOwnerThreadForUser(userId, owner, onlineIdsSet) {
  const lastMessage = getLatestDirectMessage(userId);
  const unreadCount = getDirectUnreadCount(userId, userId);

  return {
    peerUserId: userId,
    username: owner.username,
    avatarColor: owner.avatarColor,
    ownerId: owner.id,
    online: onlineIdsSet.has(owner.id),
    unreadCount,
    lastMessage,
  };
}

function getGeneratedAdminPassword() {
  return generatedAdminPassword;
}

function close() {
  try {
    db.close();
  } catch {
    // ignore if already closed
  }
}

module.exports = {
  db,
  close,
  getGeneratedAdminPassword,
  getOwnerUser,
  getUserById,
  getUserWithHashByUsername,
  createUser,
  getMemberCount,
  createSession,
  getSessionWithUser,
  listSessionsForUser,
  deleteSession,
  deleteOtherSessions,
  deleteExpiredSessions,
  getChannelMeta,
  updateChannelMeta,
  listChannelMessages,
  getLatestChannelMessage,
  getChannelMessageById,
  createChannelMessage,
  updateChannelMessage,
  deleteChannelMessage,
  getChannelSummaryForUser,
  markChannelRead,
  listDirectMessages,
  getLatestDirectMessage,
  getDirectUnreadCount,
  getDirectMessageById,
  createDirectMessage,
  deleteDirectMessage,
  markDirectMessagesRead,
  listThreadsForAdmin,
  getOwnerThreadForUser,
};
