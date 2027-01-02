'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');

function startServer(envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server.js')],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: '0',
          NODE_ENV: 'development',
          TRUST_PROXY: 'false',
          ADMIN_USERNAME: 'owner',
          ADMIN_PASSWORD: 'owner-secret-password',
          CHANNEL_NAME: 'Sky Broadcast',
          CHANNEL_DESCRIPTION: 'Owner announcements',
          ...envOverrides,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new Error(`Server failed to start within 5s.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }
    }, 5000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const m = stdout.match(/running on http:\/\/127\.0\.0\.1:(\d+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          child,
          port: Number.parseInt(m[1], 10),
          baseUrl: `http://127.0.0.1:${m[1]}`,
        });
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Server exited early with code ${code}.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }
    });
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    const killTimer = setTimeout(() => child.kill('SIGKILL'), 4000);
    child.once('exit', (code) => {
      clearTimeout(killTimer);
      resolve(code);
    });
    child.kill('SIGTERM');
  });
}

async function reqJson(baseUrl, pathname, { method = 'GET', body, cookie, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (cookie) reqHeaders.Cookie = cookie;
  let payload;
  if (body !== undefined) {
    reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: payload,
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  const setCookie = res.headers.get('set-cookie');
  const nextCookie = setCookie ? setCookie.split(';')[0] : null;
  return { status: res.status, headers: res.headers, data, setCookie, cookie: nextCookie };
}

function openSse(port, cookie) {
  return new Promise((resolve, reject) => {
    const events = [];
    const waiters = [];

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/events',
        method: 'GET',
        headers: {
          Cookie: cookie,
          Accept: 'text/event-stream',
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`SSE returned HTTP ${res.statusCode}`));
          return;
        }
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          let idx;
          while ((idx = buffer.indexOf('\n\n')) !== -1) {
            const rawBlock = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            if (!rawBlock.trim() || rawBlock.startsWith(':')) continue;
            let eventName = 'message';
            let dataStr = '';
            for (const line of rawBlock.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            let parsed = dataStr;
            try {
              parsed = JSON.parse(dataStr);
            } catch {
              // keep raw
            }
            const ev = { event: eventName, data: parsed };
            events.push(ev);
            for (let i = waiters.length - 1; i >= 0; i--) {
              if (waiters[i].pred(ev)) {
                const w = waiters.splice(i, 1)[0];
                clearTimeout(w.timer);
                w.resolve(ev);
              }
            }
          }
        });

        const client = {
          events,
          waitFor(pred, timeoutMs = 2500) {
            const existing = events.find(pred);
            if (existing) return Promise.resolve(existing);
            return new Promise((resWait, rejWait) => {
              const timer = setTimeout(() => {
                const idx = waiters.findIndex((w) => w.resolve === resWait);
                if (idx !== -1) waiters.splice(idx, 1);
                rejWait(new Error(`Timed out waiting for SSE event. Seen: ${JSON.stringify(events)}`));
              }, timeoutMs);
              waiters.push({ pred, resolve: resWait, timer });
            });
          },
          close() {
            req.destroy();
          },
        };
        resolve(client);
      }
    );

    req.on('error', (err) => {
      if (err.code !== 'ECONNRESET') reject(err);
    });
    req.end();
  });
}

test('wolke(Abri) end-to-end API, privacy isolation, SSE realtime, security, and persistence', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wolke-abri-test-'));
  let srv = await startServer({ DATA_DIR: dataDir });

  t.after(async () => {
    if (srv && srv.child) await stopServer(srv.child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // 1. Health, static assets, and strict security headers
  const health = await reqJson(srv.baseUrl, '/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.data, { ok: true });
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('x-frame-options'), 'DENY');
  assert.equal(health.headers.get('referrer-policy'), 'same-origin');
  assert.match(health.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(health.headers.get('content-security-policy'), /object-src 'none'/);

  const mascotRes = await fetch(`${srv.baseUrl}/mascot.webp`);
  assert.equal(mascotRes.status, 200);
  assert.equal(mascotRes.headers.get('content-type'), 'image/webp');

  // 2. Auth: owner login, user signup, scrypt hash in SQLite, session cookies
  const badLogin = await reqJson(srv.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username: 'nonexistent_user', password: 'wrongpassword' },
  });
  assert.equal(badLogin.status, 401);

  const ownerLogin = await reqJson(srv.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username: 'owner', password: 'owner-secret-password' },
  });
  assert.equal(ownerLogin.status, 200);
  assert.equal(ownerLogin.data.user.role, 'admin');
  assert.match(ownerLogin.setCookie, /HttpOnly/);
  assert.match(ownerLogin.setCookie, /SameSite=Lax/);
  const ownerCookie = ownerLogin.cookie;

  const aliceReg = await reqJson(srv.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'alice', password: 'alice-password-1' },
  });
  assert.equal(aliceReg.status, 201);
  assert.equal(aliceReg.data.user.role, 'user');
  const aliceId = aliceReg.data.user.id;
  const aliceCookie = aliceReg.cookie;

  // Case-insensitive duplicate rejection
  const dupAlice = await reqJson(srv.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'Alice', password: 'another-password' },
  });
  assert.equal(dupAlice.status, 409);

  const bobReg = await reqJson(srv.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'bob', password: 'bob-password-1' },
  });
  assert.equal(bobReg.status, 201);
  const bobId = bobReg.data.user.id;
  const bobCookie = bobReg.cookie;

  // Verify scrypt password hash & SHA-256 hashed session token stored locally in SQLite
  const dbPath = path.join(dataDir, 'messenger.db');
  assert.ok(fs.existsSync(dbPath));
  const checkDb = new DatabaseSync(dbPath, { readOnly: true });
  const aliceRow = checkDb
    .prepare('SELECT password_hash FROM users WHERE id = ?')
    .get(aliceId);
  assert.ok(aliceRow.password_hash.startsWith('scrypt$'));
  assert.ok(!aliceRow.password_hash.includes('alice-password-1'));
  const rawAliceToken = decodeURIComponent(aliceCookie.split('=')[1]);
  const sessionRow = checkDb
    .prepare('SELECT id FROM sessions WHERE user_id = ?')
    .get(aliceId);
  assert.notEqual(sessionRow.id, rawAliceToken);
  assert.equal(sessionRow.id.length, 64);
  checkDb.close();

  // 3. Same-origin CSRF & payload size validation
  const evilOrigin = await reqJson(srv.baseUrl, '/api/channel/messages', {
    method: 'POST',
    cookie: ownerCookie,
    headers: { Origin: 'https://evil.example' },
    body: { body: 'should fail' },
  });
  assert.equal(evilOrigin.status, 403);

  const crossSiteFetch = await reqJson(srv.baseUrl, '/api/channel/messages', {
    method: 'POST',
    cookie: ownerCookie,
    headers: { 'Sec-Fetch-Site': 'cross-site' },
    body: { body: 'should fail' },
  });
  assert.equal(crossSiteFetch.status, 403);

  const formCsrf = await reqJson(srv.baseUrl, '/api/auth/logout', {
    method: 'POST',
    cookie: aliceCookie,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'foo=bar',
  });
  assert.equal(formCsrf.status, 403);

  const tooLongMsg = await reqJson(srv.baseUrl, `/api/dm/${aliceId}/messages`, {
    method: 'POST',
    cookie: aliceCookie,
    body: { body: 'a'.repeat(4001) },
  });
  assert.equal(tooLongMsg.status, 400);

  // 4. Open SSE streams for owner, alice, and bob
  const ownerSse = await openSse(srv.port, ownerCookie);
  const aliceSse = await openSse(srv.port, aliceCookie);
  const bobSse = await openSse(srv.port, bobCookie);
  await Promise.all([
    ownerSse.waitFor((e) => e.event === 'connected'),
    aliceSse.waitFor((e) => e.event === 'connected'),
    bobSse.waitFor((e) => e.event === 'connected'),
  ]);

  // Owner should see presence for alice & bob, while bob must NEVER see alice's presence
  await ownerSse.waitFor((e) => e.event === 'presence' && e.data.userId === bobId && e.data.online === true);
  assert.equal(
    bobSse.events.some((e) => e.event === 'presence' && e.data.userId === aliceId),
    false
  );

  // 5. Channel permissions & real-time broadcast
  assert.equal(
    (await reqJson(srv.baseUrl, '/api/channel/messages', {
      method: 'POST',
      cookie: aliceCookie,
      body: { body: 'unauthorized post' },
    })).status,
    403
  );
  assert.equal(
    (await reqJson(srv.baseUrl, '/api/channel', {
      method: 'PATCH',
      cookie: aliceCookie,
      body: { title: 'Hacked', description: 'Nope' },
    })).status,
    403
  );

  const chMetaPatch = await reqJson(srv.baseUrl, '/api/channel', {
    method: 'PATCH',
    cookie: ownerCookie,
    body: { title: 'Abri Updates', description: 'Fresh sky dispatches' },
  });
  assert.equal(chMetaPatch.status, 200);
  await aliceSse.waitFor((e) => e.event === 'channel:meta' && e.data.title === 'Abri Updates');

  const chPost = await reqJson(srv.baseUrl, '/api/channel/messages', {
    method: 'POST',
    cookie: ownerCookie,
    body: { body: 'Hello clouds!' },
  });
  assert.equal(chPost.status, 201);
  const chMsgId = chPost.data.message.id;
  await Promise.all([
    aliceSse.waitFor((e) => e.event === 'channel:message' && e.data.id === chMsgId),
    bobSse.waitFor((e) => e.event === 'channel:message' && e.data.id === chMsgId),
  ]);

  const chEdit = await reqJson(srv.baseUrl, `/api/channel/messages/${chMsgId}`, {
    method: 'PATCH',
    cookie: ownerCookie,
    body: { body: 'Hello bright clouds!' },
  });
  assert.equal(chEdit.status, 200);
  assert.ok(chEdit.data.message.editedAt);
  await aliceSse.waitFor(
    (e) => e.event === 'channel:message:updated' && e.data.body === 'Hello bright clouds!'
  );

  // Regular user cannot edit or delete channel post
  assert.equal(
    (await reqJson(srv.baseUrl, `/api/channel/messages/${chMsgId}`, {
      method: 'DELETE',
      cookie: aliceCookie,
    })).status,
    403
  );

  // 6. Strict DM isolation (API + Bootstrap + SSE)
  const aliceBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: aliceCookie });
  assert.equal(aliceBoot.data.threads.length, 1);
  assert.equal(aliceBoot.data.threads[0].username, 'owner');

  const ownerBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: ownerCookie });
  assert.equal(ownerBoot.data.threads.length, 2);
  const ownerThreadNames = ownerBoot.data.threads.map((x) => x.username).sort();
  assert.deepEqual(ownerThreadNames, ['alice', 'bob']);

  // Alice sends DM to owner
  const aliceDm = await reqJson(srv.baseUrl, `/api/dm/${aliceId}/messages`, {
    method: 'POST',
    cookie: aliceCookie,
    body: { body: 'Top secret from Alice' },
  });
  assert.equal(aliceDm.status, 201);
  const aliceDmId = aliceDm.data.message.id;

  await ownerSse.waitFor((e) => e.event === 'dm:message' && e.data.id === aliceDmId);

  // Owner replies to Alice & marks Alice's DM read
  const markRead = await reqJson(srv.baseUrl, `/api/dm/${aliceId}/read`, {
    method: 'POST',
    cookie: ownerCookie,
  });
  assert.equal(markRead.status, 200);
  assert.equal(markRead.data.updated, 1);
  await aliceSse.waitFor((e) => e.event === 'dm:read' && e.data.peerUserId === aliceId);

  const ownerReply = await reqJson(srv.baseUrl, `/api/dm/${aliceId}/messages`, {
    method: 'POST',
    cookie: ownerCookie,
    body: { body: 'Private reply to Alice' },
  });
  assert.equal(ownerReply.status, 201);
  const ownerReplyId = ownerReply.data.message.id;
  await aliceSse.waitFor((e) => e.event === 'dm:message' && e.data.id === ownerReplyId);

  // Bob CANNOT read, post, mark read, or delete anything in Alice's DM thread
  assert.equal(
    (await reqJson(srv.baseUrl, `/api/dm/${aliceId}/messages`, { cookie: bobCookie })).status,
    403
  );
  assert.equal(
    (await reqJson(srv.baseUrl, `/api/dm/${aliceId}/messages`, {
      method: 'POST',
      cookie: bobCookie,
      body: { body: 'intrusion' },
    })).status,
    403
  );
  assert.equal(
    (await reqJson(srv.baseUrl, `/api/dm/${aliceId}/read`, {
      method: 'POST',
      cookie: bobCookie,
    })).status,
    403
  );
  // Bob trying to delete Alice's DM gets 404 (no message ID existence leak!)
  assert.equal(
    (await reqJson(srv.baseUrl, `/api/dm/messages/${aliceDmId}`, {
      method: 'DELETE',
      cookie: bobCookie,
    })).status,
    404
  );
  // Alice cannot delete owner's reply
  assert.equal(
    (await reqJson(srv.baseUrl, `/api/dm/messages/${ownerReplyId}`, {
      method: 'DELETE',
      cookie: aliceCookie,
    })).status,
    403
  );

  // Confirm Bob's SSE stream received ZERO DM events about Alice!
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(
    bobSse.events.some((e) => e.event.startsWith('dm:')),
    false
  );

  // 7. Pagination (?limit & ?before)
  await reqJson(srv.baseUrl, `/api/dm/${aliceId}/messages`, {
    method: 'POST',
    cookie: aliceCookie,
    body: { body: 'Alice msg 3' },
  });
  const page1 = await reqJson(srv.baseUrl, `/api/dm/${aliceId}/messages?limit=2`, {
    cookie: aliceCookie,
  });
  assert.equal(page1.data.messages.length, 2);
  assert.equal(page1.data.hasMore, true);
  const page2 = await reqJson(
    srv.baseUrl,
    `/api/dm/${aliceId}/messages?limit=2&before=${page1.data.messages[0].id}`,
    { cookie: aliceCookie }
  );
  assert.equal(page2.data.messages.length, 1);
  assert.equal(page2.data.hasMore, false);
  assert.equal(page2.data.messages[0].id, aliceDmId);

  // 8. Owner deletes DM -> Alice gets updated lastMessage in SSE
  const delOwnerReply = await reqJson(srv.baseUrl, `/api/dm/messages/${ownerReplyId}`, {
    method: 'DELETE',
    cookie: ownerCookie,
  });
  assert.equal(delOwnerReply.status, 200);
  await aliceSse.waitFor((e) => e.event === 'dm:message:deleted' && e.data.id === ownerReplyId);

  // 9. Multi-device session management & revoke-others
  const aliceSecondLogin = await reqJson(srv.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username: 'alice', password: 'alice-password-1' },
  });
  assert.equal(aliceSecondLogin.status, 200);
  const aliceCookie2 = aliceSecondLogin.cookie;
  const aliceSse2 = await openSse(srv.port, aliceCookie2);
  await aliceSse2.waitFor((e) => e.event === 'connected');

  const sessionsRes = await reqJson(srv.baseUrl, '/api/sessions', { cookie: aliceCookie });
  assert.equal(sessionsRes.status, 200);
  assert.equal(sessionsRes.data.sessions.length, 2);

  const revokeOthers = await reqJson(srv.baseUrl, '/api/sessions/revoke-others', {
    method: 'POST',
    cookie: aliceCookie,
  });
  assert.equal(revokeOthers.status, 200);
  assert.equal(revokeOthers.data.revokedCount, 1);
  await aliceSse2.waitFor((e) => e.event === 'session:revoked');

  const revokedCheck = await reqJson(srv.baseUrl, '/api/sessions', { cookie: aliceCookie2 });
  assert.equal(revokedCheck.status, 401);

  ownerSse.close();
  aliceSse.close();
  aliceSse2.close();
  bobSse.close();

  // 10. Per-IP rate limiting on auth returns 429 + Retry-After
  let got429 = false;
  let retryAfter = null;
  for (let i = 0; i < 30; i++) {
    const res = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'owner', password: 'wrong-password' },
    });
    if (res.status === 429) {
      got429 = true;
      retryAfter = res.headers.get('retry-after');
      break;
    }
  }
  assert.equal(got429, true);
  assert.ok(Number.parseInt(retryAfter, 10) >= 1);

  // 11. Graceful SIGTERM shutdown & SQLite persistence across restart
  const exitCode = await stopServer(srv.child);
  assert.equal(exitCode, 0);

  srv = await startServer({ DATA_DIR: dataDir });
  const persistedBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: aliceCookie });
  assert.equal(persistedBoot.status, 200);
  assert.equal(persistedBoot.data.authenticated, true);
  assert.equal(persistedBoot.data.channel.title, 'Abri Updates');
  const persistedMsgs = await reqJson(srv.baseUrl, `/api/dm/${aliceId}/messages`, {
    cookie: aliceCookie,
  });
  assert.equal(persistedMsgs.data.messages.length, 2);
  assert.equal(persistedMsgs.data.messages[0].body, 'Top secret from Alice');
  assert.ok(persistedMsgs.data.messages[0].readAt);
});
