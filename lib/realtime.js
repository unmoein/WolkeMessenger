'use strict';

/**
 * Server-Sent Events (SSE) broker with per-user & per-session targeting.
 * Guarantees private direct messages are only delivered to the owner and that specific peer user.
 */
class RealtimeBroker {
  constructor() {
    /** @type {Set<{res: import('node:http').ServerResponse, userId: number, role: string, sessionId: string, closed?: boolean, onOffline?: () => void}>} */
    this.clients = new Set();
    this.heartbeat = setInterval(() => this.pingAll(), 25_000);
    if (typeof this.heartbeat.unref === 'function') {
      this.heartbeat.unref();
    }
  }

  add(client) {
    const wasOnline = this.isUserOnline(client.userId);
    this.clients.add(client);
    return !wasOnline;
  }

  remove(client) {
    if (!this.clients.has(client)) return false;
    this.clients.delete(client);
    client.closed = true;
    const wentOffline = !this.isUserOnline(client.userId);
    if (wentOffline && typeof client.onOffline === 'function') {
      client.onOffline();
    }
    return wentOffline;
  }

  isUserOnline(userId) {
    for (const client of this.clients) {
      if (client.userId === userId) return true;
    }
    return false;
  }

  getOnlineUserIds() {
    const ids = new Set();
    for (const client of this.clients) {
      ids.add(client.userId);
    }
    return Array.from(ids);
  }

  sendRaw(client, event, payload) {
    if (client.closed) return;
    try {
      client.res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      this.remove(client);
    }
  }

  broadcastAll(event, payload) {
    for (const client of Array.from(this.clients)) {
      this.sendRaw(client, event, payload);
    }
  }

  sendToUser(userId, event, payload) {
    for (const client of Array.from(this.clients)) {
      if (client.userId === userId) {
        this.sendRaw(client, event, payload);
      }
    }
  }

  sendToAdmins(event, payload) {
    for (const client of Array.from(this.clients)) {
      if (client.role === 'admin') {
        this.sendRaw(client, event, payload);
      }
    }
  }

  closeSession(sessionId) {
    for (const client of Array.from(this.clients)) {
      if (client.sessionId === sessionId) {
        this.sendRaw(client, 'session:revoked', {});
        try {
          client.res.end();
        } catch {
          // ignore
        }
        this.remove(client);
      }
    }
  }

  closeSessions(sessionIds) {
    const idSet = new Set(sessionIds);
    for (const client of Array.from(this.clients)) {
      if (idSet.has(client.sessionId)) {
        this.sendRaw(client, 'session:revoked', {});
        try {
          client.res.end();
        } catch {
          // ignore
        }
        this.remove(client);
      }
    }
  }

  closeAll() {
    clearInterval(this.heartbeat);
    for (const client of Array.from(this.clients)) {
      client.closed = true;
      try {
        client.res.end();
      } catch {
        // ignore
      }
      this.clients.delete(client);
    }
  }

  pingAll() {
    for (const client of Array.from(this.clients)) {
      if (client.closed) {
        this.remove(client);
        continue;
      }
      try {
        client.res.write(': ping\n\n');
      } catch {
        this.remove(client);
      }
    }
  }
}

module.exports = new RealtimeBroker();
