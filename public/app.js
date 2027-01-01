(() => {
  'use strict';

  const AVATAR_COLOR_MAP = {
    '#2b7bb9': 'avatar-c0',
    '#2f8f7b': 'avatar-c1',
    '#c96f32': 'avatar-c2',
    '#3b6f9c': 'avatar-c3',
    '#b54f5d': 'avatar-c4',
    '#4e8a4a': 'avatar-c5',
    '#9c6f2f': 'avatar-c6',
    '#287c8c': 'avatar-c7',
  };

  const state = {
    authMode: 'login',
    user: null,
    owner: null,
    channel: null,
    threads: [],
    activeView: { type: 'channel' }, // { type: 'channel' } | { type: 'dm', peerUserId }
    channelMessages: [],
    dmMessages: new Map(), // peerUserId -> Message[]
    editingChannelMsg: null,
    eventSource: null,
    searchQuery: '',
    onlineSet: new Set(),
  };

  const els = {
    loadingScreen: document.getElementById('loading-screen'),
    authView: document.getElementById('auth-view'),
    appView: document.getElementById('app-view'),
    authThemeToggle: document.getElementById('auth-theme-toggle'),
    appThemeToggle: document.getElementById('app-theme-toggle'),
    tabLogin: document.getElementById('tab-login'),
    tabRegister: document.getElementById('tab-register'),
    authForm: document.getElementById('auth-form'),
    authUsername: document.getElementById('auth-username'),
    authPassword: document.getElementById('auth-password'),
    togglePwdVis: document.getElementById('toggle-password-vis'),
    authError: document.getElementById('auth-error'),
    authSubmit: document.getElementById('auth-submit'),

    searchWrap: document.getElementById('search-wrap'),
    threadSearch: document.getElementById('thread-search'),
    channelList: document.getElementById('channel-list'),
    dmSectionLabel: document.getElementById('dm-section-label'),
    threadList: document.getElementById('thread-list'),
    meAvatar: document.getElementById('me-avatar'),
    meName: document.getElementById('me-name'),
    connStatus: document.getElementById('conn-status'),
    connText: document.getElementById('conn-text'),
    logoutBtn: document.getElementById('logout-btn'),
    openSessionsBtn: document.getElementById('open-sessions-btn'),

    mobileBackBtn: document.getElementById('mobile-back-btn'),
    chatHeaderAvatar: document.getElementById('chat-header-avatar'),
    chatHeaderTitle: document.getElementById('chat-header-title'),
    chatHeaderSubtitle: document.getElementById('chat-header-subtitle'),
    editChannelBtn: document.getElementById('edit-channel-btn'),
    channelBanner: document.getElementById('channel-banner'),
    messagesScroll: document.getElementById('messages-scroll'),
    messagesContainer: document.getElementById('messages-container'),
    scrollBottomBtn: document.getElementById('scroll-bottom-btn'),
    editBar: document.getElementById('edit-bar'),
    editBarPreview: document.getElementById('edit-bar-preview'),
    cancelEditBtn: document.getElementById('cancel-edit-btn'),
    readonlyBar: document.getElementById('readonly-bar'),
    readonlyText: document.getElementById('readonly-text'),
    jumpToDmBtn: document.getElementById('jump-to-dm-btn'),
    composerForm: document.getElementById('composer-form'),
    composerInput: document.getElementById('composer-input'),
    sendBtn: document.getElementById('send-btn'),

    sessionsModal: document.getElementById('sessions-modal'),
    accountSummary: document.getElementById('account-summary'),
    sessionsList: document.getElementById('sessions-list'),

    channelModal: document.getElementById('channel-modal'),
    channelForm: document.getElementById('channel-form'),
    channelTitleInput: document.getElementById('channel-title-input'),
    channelDescInput: document.getElementById('channel-desc-input'),
    channelModalError: document.getElementById('channel-modal-error'),

    toastContainer: document.getElementById('toast-container'),
  };

  /* ---------- Theme ---------- */

  function applyTheme(theme) {
    if (theme === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    try {
      localStorage.setItem('wolke_abri_theme', theme);
    } catch {
      // ignore storage errors
    }
  }

  function initTheme() {
    let saved = null;
    try {
      saved = localStorage.getItem('wolke_abri_theme');
    } catch {
      // ignore
    }
    if (saved === 'dark' || saved === 'light') {
      applyTheme(saved);
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      applyTheme('dark');
    }
  }

  function toggleTheme() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    applyTheme(isDark ? 'light' : 'dark');
  }

  /* ---------- Helpers ---------- */

  function toast(message) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    els.toastContainer.appendChild(el);
    setTimeout(() => el.remove(), 2800);
  }

  function avatarClass(color) {
    return AVATAR_COLOR_MAP[color] || 'avatar-c0';
  }

  function initials(name) {
    const clean = String(name || '?').trim();
    if (!clean) return '?';
    return clean.slice(0, 2).toUpperCase();
  }

  function formatTime(ts) {
    if (!ts) return '';
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatListTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    const diffDays = (now - d) / 86400000;
    if (diffDays < 7) {
      return d.toLocaleDateString([], { weekday: 'short' });
    }
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function formatDayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return 'Today';
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
  }

  function createSvg(pathD, size = 16) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    for (const d of Array.isArray(pathD) ? pathD : [pathD]) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function createChannelIcon(size = 20) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const p1 = document.createElementNS(ns, 'path');
    p1.setAttribute('d', 'M3 11l18-5v12L3 13v-2z');
    const p2 = document.createElementNS(ns, 'path');
    p2.setAttribute('d', 'M11.6 16.8a3 3 0 1 1-5.8-1.6');
    svg.append(p1, p2);
    return svg;
  }

  async function api(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && typeof options.body === 'object') {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function isNearBottom() {
    const el = els.messagesScroll;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  function scrollToBottom(instant = false) {
    const el = els.messagesScroll;
    if (instant) {
      el.style.scrollBehavior = 'auto';
      el.scrollTop = el.scrollHeight;
      el.style.scrollBehavior = '';
    } else {
      el.scrollTop = el.scrollHeight;
    }
    els.scrollBottomBtn.classList.add('hidden');
  }

  function autoResizeComposer() {
    const ta = els.composerInput;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 150)}px`;
  }

  /* ---------- Auth Screen ---------- */

  function setAuthMode(mode) {
    state.authMode = mode;
    const isRegister = mode === 'register';
    els.tabLogin.classList.toggle('active', !isRegister);
    els.tabRegister.classList.toggle('active', isRegister);
    els.tabLogin.setAttribute('aria-selected', String(!isRegister));
    els.tabRegister.setAttribute('aria-selected', String(isRegister));
    els.authSubmit.textContent = isRegister ? 'Create account' : 'Sign in';
    els.authPassword.setAttribute(
      'autocomplete',
      isRegister ? 'new-password' : 'current-password'
    );
    els.authError.classList.add('hidden');
  }

  function showAuthView() {
    closeRealtime();
    state.user = null;
    state.channelMessages = [];
    state.dmMessages.clear();
    els.loadingScreen.classList.add('hidden');
    els.appView.classList.add('hidden');
    els.authView.classList.remove('hidden');
    els.authPassword.value = '';
    els.authUsername.focus();
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    els.authError.classList.add('hidden');
    const username = els.authUsername.value.trim();
    const password = els.authPassword.value;
    if (!username || !password) {
      els.authError.textContent = 'Please enter both username and password.';
      els.authError.classList.remove('hidden');
      return;
    }

    els.authSubmit.disabled = true;
    try {
      const endpoint =
        state.authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const data = await api(endpoint, {
        method: 'POST',
        body: { username, password },
      });
      await enterApp(data);
    } catch (err) {
      els.authError.textContent = err.message;
      els.authError.classList.remove('hidden');
    } finally {
      els.authSubmit.disabled = false;
    }
  }

  /* ---------- App Initialization & Realtime ---------- */

  async function enterApp(bootstrapData) {
    state.user = bootstrapData.user;
    state.owner = bootstrapData.owner;
    state.channel = bootstrapData.channel;
    state.threads = bootstrapData.threads || [];
    state.onlineSet.clear();
    for (const t of state.threads) {
      if (t.online) {
        state.onlineSet.add(state.user.role === 'admin' ? t.peerUserId : state.owner.id);
      }
    }

    // Update profile footer
    els.meAvatar.className = `avatar avatar-sm ${avatarClass(state.user.avatarColor)}`;
    els.meAvatar.textContent = initials(state.user.username);
    els.meName.textContent =
      state.user.role === 'admin' ? `${state.user.username} (Owner)` : state.user.username;

    const isAdmin = state.user.role === 'admin';
    els.searchWrap.classList.toggle('hidden', !isAdmin);
    els.dmSectionLabel.textContent = isAdmin ? 'Direct Messages' : 'Message Owner';

    els.loadingScreen.classList.add('hidden');
    els.authView.classList.add('hidden');
    els.appView.classList.remove('hidden');

    renderSidebar();
    await selectChannel(false);
    connectRealtime();
  }

  function closeRealtime() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
  }

  function connectRealtime() {
    closeRealtime();
    const es = new EventSource('/api/events');
    state.eventSource = es;

    es.addEventListener('connected', () => {
      els.connStatus.classList.remove('reconnecting');
      els.connText.textContent = 'Live';
    });

    es.onerror = () => {
      els.connStatus.classList.add('reconnecting');
      els.connText.textContent = 'Reconnecting…';
    };

    es.addEventListener('session:revoked', () => {
      toast('Your session was signed out.');
      showAuthView();
    });

    es.addEventListener('channel:meta', (ev) => {
      const meta = JSON.parse(ev.data);
      state.channel = { ...state.channel, ...meta };
      renderSidebar();
      if (state.activeView.type === 'channel') renderHeader();
    });

    es.addEventListener('channel:message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (!state.channelMessages.some((m) => m.id === msg.id)) {
        state.channelMessages.push(msg);
      }
      state.channel.lastMessage = {
        id: msg.id,
        body: msg.body,
        createdAt: msg.createdAt,
        authorUsername: msg.authorUsername,
      };
      if (state.activeView.type === 'channel') {
        const shouldScroll = isNearBottom() || msg.authorId === state.user.id;
        renderMessages();
        if (shouldScroll) scrollToBottom();
        else els.scrollBottomBtn.classList.remove('hidden');
        state.channel.unreadCount = 0;
        api('/api/channel/read', { method: 'POST', body: { messageId: msg.id } }).catch(() => {});
      } else {
        state.channel.unreadCount = (state.channel.unreadCount || 0) + 1;
      }
      renderSidebar();
    });

    es.addEventListener('channel:message:updated', (ev) => {
      const updated = JSON.parse(ev.data);
      const idx = state.channelMessages.findIndex((m) => m.id === updated.id);
      if (idx !== -1) state.channelMessages[idx] = updated;
      if (state.channel.lastMessage && state.channel.lastMessage.id === updated.id) {
        state.channel.lastMessage.body = updated.body;
      }
      renderSidebar();
      if (state.activeView.type === 'channel') renderMessages();
    });

    es.addEventListener('channel:message:deleted', (ev) => {
      const { id } = JSON.parse(ev.data);
      state.channelMessages = state.channelMessages.filter((m) => m.id !== id);
      if (state.editingChannelMsg && state.editingChannelMsg.id === id) cancelEdit();
      if (state.channel.lastMessage && state.channel.lastMessage.id === id) {
        const prev = state.channelMessages[state.channelMessages.length - 1];
        state.channel.lastMessage = prev
          ? {
              id: prev.id,
              body: prev.body,
              createdAt: prev.createdAt,
              authorUsername: prev.authorUsername,
            }
          : null;
      }
      renderSidebar();
      if (state.activeView.type === 'channel') renderMessages();
    });

    es.addEventListener('thread:new', (ev) => {
      if (state.user.role !== 'admin') return;
      const thread = JSON.parse(ev.data);
      if (!state.threads.some((t) => t.peerUserId === thread.peerUserId)) {
        state.threads.unshift(thread);
        renderSidebar();
      }
    });

    es.addEventListener('presence', (ev) => {
      const { userId, online } = JSON.parse(ev.data);
      if (online) state.onlineSet.add(userId);
      else state.onlineSet.delete(userId);
      renderSidebar();
      if (state.activeView.type === 'dm') renderHeader();
    });

    es.addEventListener('dm:message', (ev) => {
      const msg = JSON.parse(ev.data);
      let list = state.dmMessages.get(msg.peerUserId);
      if (list) {
        if (!list.some((m) => m.id === msg.id)) list.push(msg);
      }

      let thread = state.threads.find((t) => t.peerUserId === msg.peerUserId);
      if (!thread && state.user.role === 'admin') {
        thread = {
          peerUserId: msg.peerUserId,
          username: msg.senderUsername,
          avatarColor: '#2b7bb9',
          online: state.onlineSet.has(msg.peerUserId),
          unreadCount: 0,
          lastMessage: null,
        };
        state.threads.unshift(thread);
      }
      if (thread) {
        thread.lastMessage = {
          id: msg.id,
          body: msg.body,
          createdAt: msg.createdAt,
          senderId: msg.senderId,
        };
      }

      const isActive =
        state.activeView.type === 'dm' && state.activeView.peerUserId === msg.peerUserId;
      const isMine = msg.senderId === state.user.id;

      if (isActive) {
        const shouldScroll = isNearBottom() || isMine;
        renderMessages();
        if (shouldScroll) scrollToBottom();
        else els.scrollBottomBtn.classList.remove('hidden');
        if (!isMine) {
          api(`/api/dm/${msg.peerUserId}/read`, { method: 'POST' }).catch(() => {});
        }
        if (thread) thread.unreadCount = 0;
      } else if (!isMine && thread) {
        thread.unreadCount = (thread.unreadCount || 0) + 1;
      }

      sortThreads();
      renderSidebar();
    });

    es.addEventListener('dm:read', (ev) => {
      const { peerUserId, readerId, readAt } = JSON.parse(ev.data);
      const list = state.dmMessages.get(peerUserId);
      if (list) {
        for (const m of list) {
          if (m.senderId !== readerId && !m.readAt) {
            m.readAt = readAt;
          }
        }
      }
      if (state.activeView.type === 'dm' && state.activeView.peerUserId === peerUserId) {
        renderMessages();
      }
    });

    es.addEventListener('dm:message:deleted', (ev) => {
      const { id, peerUserId } = JSON.parse(ev.data);
      const list = state.dmMessages.get(peerUserId);
      if (list) {
        const next = list.filter((m) => m.id !== id);
        state.dmMessages.set(peerUserId, next);
        const thread = state.threads.find((t) => t.peerUserId === peerUserId);
        if (thread && thread.lastMessage && thread.lastMessage.id === id) {
          const prev = next[next.length - 1];
          thread.lastMessage = prev
            ? {
                id: prev.id,
                body: prev.body,
                createdAt: prev.createdAt,
                senderId: prev.senderId,
              }
            : null;
        }
      }
      renderSidebar();
      if (state.activeView.type === 'dm' && state.activeView.peerUserId === peerUserId) {
        renderMessages();
      }
    });
  }

  function sortThreads() {
    state.threads.sort((a, b) => {
      const ta = a.lastMessage ? a.lastMessage.createdAt : a.createdAt || 0;
      const tb = b.lastMessage ? b.lastMessage.createdAt : b.createdAt || 0;
      return tb - ta;
    });
  }

  /* ---------- Sidebar Rendering ---------- */

  function renderSidebar() {
    // Channel row
    els.channelList.replaceChildren();
    const chRow = document.createElement('button');
    chRow.type = 'button';
    chRow.id = 'channel-thread-row';
    chRow.className = `thread-row${state.activeView.type === 'channel' ? ' active' : ''}`;
    chRow.addEventListener('click', () => selectChannel(true));

    const chAvatar = document.createElement('div');
    chAvatar.className = 'avatar avatar-lg avatar-channel';
    chAvatar.appendChild(createChannelIcon(21));

    const chBody = document.createElement('div');
    chBody.className = 'thread-body';

    const chTop = document.createElement('div');
    chTop.className = 'thread-top';
    const chName = document.createElement('span');
    chName.className = 'thread-name';
    chName.textContent = state.channel.title;
    const chTime = document.createElement('span');
    chTime.className = 'thread-time';
    chTime.textContent = state.channel.lastMessage
      ? formatListTime(state.channel.lastMessage.createdAt)
      : '';
    chTop.append(chName, chTime);

    const chBottom = document.createElement('div');
    chBottom.className = 'thread-bottom';
    const chPreview = document.createElement('span');
    chPreview.className = 'thread-preview';
    chPreview.textContent = state.channel.lastMessage
      ? state.channel.lastMessage.body
      : 'No updates posted yet';
    chBottom.appendChild(chPreview);

    if (state.channel.unreadCount > 0) {
      const badge = document.createElement('span');
      badge.className = 'unread-badge';
      badge.textContent = String(state.channel.unreadCount);
      chBottom.appendChild(badge);
    }

    chBody.append(chTop, chBottom);
    chRow.append(chAvatar, chBody);
    els.channelList.appendChild(chRow);

    // Direct message rows
    els.threadList.replaceChildren();
    const query = state.searchQuery.toLowerCase();
    const filtered = query
      ? state.threads.filter((t) => t.username.toLowerCase().includes(query))
      : state.threads;

    if (filtered.length === 0) {
      const note = document.createElement('div');
      note.className = 'empty-list-note';
      note.textContent = query
        ? 'No matching users.'
        : 'People who create an account will appear here.';
      els.threadList.appendChild(note);
      return;
    }

    for (const thread of filtered) {
      const isSelected =
        state.activeView.type === 'dm' && state.activeView.peerUserId === thread.peerUserId;
      const isOnline =
        state.user.role === 'admin'
          ? state.onlineSet.has(thread.peerUserId)
          : state.onlineSet.has(state.owner.id);

      const row = document.createElement('button');
      row.type = 'button';
      row.className = `thread-row${isSelected ? ' active' : ''}`;
      row.dataset.peerId = String(thread.peerUserId);
      row.addEventListener('click', () => selectDm(thread.peerUserId, true));

      const avatar = document.createElement('div');
      avatar.className = `avatar avatar-lg ${avatarClass(thread.avatarColor)}`;
      avatar.textContent = initials(thread.username);
      if (isOnline) {
        const dot = document.createElement('span');
        dot.className = 'presence-dot';
        dot.title = 'Online';
        avatar.appendChild(dot);
      }

      const body = document.createElement('div');
      body.className = 'thread-body';

      const top = document.createElement('div');
      top.className = 'thread-top';
      const name = document.createElement('span');
      name.className = 'thread-name';
      name.textContent =
        state.user.role === 'admin' ? thread.username : `${thread.username} (Owner)`;
      const time = document.createElement('span');
      time.className = 'thread-time';
      time.textContent = thread.lastMessage ? formatListTime(thread.lastMessage.createdAt) : '';
      top.append(name, time);

      const bottom = document.createElement('div');
      bottom.className = 'thread-bottom';
      const preview = document.createElement('span');
      preview.className = 'thread-preview';
      if (thread.lastMessage) {
        const prefix = thread.lastMessage.senderId === state.user.id ? 'You: ' : '';
        preview.textContent = prefix + thread.lastMessage.body;
      } else {
        preview.textContent =
          state.user.role === 'admin' ? 'No messages yet' : 'Say hi in a direct message';
      }
      bottom.appendChild(preview);

      if (thread.unreadCount > 0) {
        const badge = document.createElement('span');
        badge.className = 'unread-badge';
        badge.textContent = String(thread.unreadCount);
        bottom.appendChild(badge);
      }

      body.append(top, bottom);
      row.append(avatar, body);
      els.threadList.appendChild(row);
    }
  }

  /* ---------- Conversation Selection & Header ---------- */

  async function selectChannel(openMobilePane = true) {
    cancelEdit();
    state.activeView = { type: 'channel' };
    if (openMobilePane) els.appView.classList.add('mobile-chat-open');
    renderSidebar();
    renderHeader();
    renderComposerState();

    try {
      const data = await api('/api/channel/messages');
      state.channelMessages = data.messages || [];
      if (state.activeView.type === 'channel') {
        renderMessages();
        scrollToBottom(true);
        const last = state.channelMessages[state.channelMessages.length - 1];
        if (last && state.channel.unreadCount > 0) {
          state.channel.unreadCount = 0;
          renderSidebar();
          api('/api/channel/read', { method: 'POST', body: { messageId: last.id } }).catch(
            () => {}
          );
        }
      }
    } catch (err) {
      toast(err.message);
    }
  }

  async function selectDm(peerUserId, openMobilePane = true) {
    cancelEdit();
    state.activeView = { type: 'dm', peerUserId };
    if (openMobilePane) els.appView.classList.add('mobile-chat-open');
    renderSidebar();
    renderHeader();
    renderComposerState();

    try {
      const data = await api(`/api/dm/${peerUserId}/messages`);
      state.dmMessages.set(peerUserId, data.messages || []);
      if (state.activeView.type === 'dm' && state.activeView.peerUserId === peerUserId) {
        renderMessages();
        scrollToBottom(true);
        const thread = state.threads.find((t) => t.peerUserId === peerUserId);
        if (thread && thread.unreadCount > 0) {
          thread.unreadCount = 0;
          renderSidebar();
        }
        api(`/api/dm/${peerUserId}/read`, { method: 'POST' }).catch(() => {});
      }
    } catch (err) {
      toast(err.message);
    }
  }

  function renderHeader() {
    const isAdmin = state.user.role === 'admin';
    if (state.activeView.type === 'channel') {
      els.chatHeaderAvatar.className = 'avatar avatar-md avatar-channel';
      els.chatHeaderAvatar.replaceChildren(createChannelIcon(20));
      els.chatHeaderTitle.textContent = state.channel.title;
      const members = state.channel.memberCount || 1;
      const label = members === 1 ? '1 member' : `${members} members`;
      els.chatHeaderSubtitle.textContent = isAdmin
        ? `Broadcast channel · ${label}`
        : `Channel by @${state.owner.username} · ${label} · Read-only`;
      els.editChannelBtn.classList.toggle('hidden', !isAdmin);

      if (state.channel.description) {
        els.channelBanner.textContent = state.channel.description;
        els.channelBanner.classList.remove('hidden');
      } else {
        els.channelBanner.classList.add('hidden');
      }
    } else {
      const thread = state.threads.find((t) => t.peerUserId === state.activeView.peerUserId);
      const displayName = thread ? thread.username : 'Direct Message';
      const color = thread ? thread.avatarColor : '#2b7bb9';
      const targetId = isAdmin ? state.activeView.peerUserId : state.owner.id;
      const isOnline = state.onlineSet.has(targetId);

      els.chatHeaderAvatar.className = `avatar avatar-md ${avatarClass(color)}`;
      els.chatHeaderAvatar.textContent = initials(displayName);
      if (isOnline) {
        const dot = document.createElement('span');
        dot.className = 'presence-dot';
        els.chatHeaderAvatar.appendChild(dot);
      }
      els.chatHeaderTitle.textContent = isAdmin ? displayName : `${displayName} (Owner)`;
      els.chatHeaderSubtitle.textContent = isOnline
        ? 'Online · Private text chat'
        : 'Private text chat';
      els.editChannelBtn.classList.add('hidden');
      els.channelBanner.classList.add('hidden');
    }
  }

  function renderComposerState() {
    const isAdmin = state.user.role === 'admin';
    const isChannel = state.activeView.type === 'channel';
    const readOnly = isChannel && !isAdmin;

    els.composerForm.classList.toggle('hidden', readOnly);
    els.readonlyBar.classList.toggle('hidden', !readOnly);

    if (readOnly) {
      els.readonlyText.textContent = `Only @${state.owner.username} can post in this channel`;
    } else if (isChannel) {
      els.composerInput.placeholder = state.editingChannelMsg
        ? 'Edit channel post…'
        : 'Post an update to your channel…';
      els.composerInput.focus();
    } else {
      const thread = state.threads.find((t) => t.peerUserId === state.activeView.peerUserId);
      const who = thread ? thread.username : state.owner.username;
      els.composerInput.placeholder = `Message ${who}…`;
      els.composerInput.focus();
    }
  }

  /* ---------- Message Stream Rendering ---------- */

  function renderMessages() {
    const container = els.messagesContainer;
    container.replaceChildren();

    const isChannel = state.activeView.type === 'channel';
    const messages = isChannel
      ? state.channelMessages
      : state.dmMessages.get(state.activeView.peerUserId) || [];

    if (messages.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-chat';
      const iconWrap = document.createElement('div');
      iconWrap.className = 'empty-chat-icon';
      iconWrap.appendChild(
        isChannel
          ? createChannelIcon(24)
          : createSvg('M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', 24)
      );
      const h = document.createElement('h3');
      h.textContent = isChannel ? 'No broadcasts yet' : 'Start the conversation';
      const p = document.createElement('p');
      p.textContent = isChannel
        ? 'Updates from the channel owner will drift in here right away.'
        : 'Messages here are private text notes between you and the owner.';
      empty.append(iconWrap, h, p);
      container.appendChild(empty);
      return;
    }

    let lastDay = '';
    let prevSender = null;

    for (const msg of messages) {
      const dayLabel = formatDayLabel(msg.createdAt);
      if (dayLabel !== lastDay) {
        const div = document.createElement('div');
        div.className = 'date-divider';
        div.textContent = dayLabel;
        container.appendChild(div);
        lastDay = dayLabel;
        prevSender = null;
      }

      const senderId = isChannel ? msg.authorId : msg.senderId;
      const isMine = senderId === state.user.id;
      const row = document.createElement('div');
      const gapClass = prevSender !== null && prevSender !== senderId ? ' gap-top' : '';
      if (isChannel) {
        row.className = `msg-row channel-post${gapClass}`;
      } else {
        row.className = `msg-row ${isMine ? 'out' : 'in'}${gapClass}`;
      }
      prevSender = senderId;

      const canEdit = isChannel && state.user.role === 'admin';
      const canDelete = isChannel
        ? state.user.role === 'admin'
        : isMine || state.user.role === 'admin';

      const actionsEl = document.createElement('div');
      actionsEl.className = 'msg-actions';
      if (canEdit) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'msg-action-btn';
        editBtn.title = 'Edit post';
        editBtn.setAttribute('aria-label', 'Edit post');
        editBtn.appendChild(
          createSvg(['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z'], 13)
        );
        editBtn.addEventListener('click', () => startEdit(msg));
        actionsEl.appendChild(editBtn);
      }
      if (canDelete) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'msg-action-btn delete';
        delBtn.title = 'Delete message';
        delBtn.setAttribute('aria-label', 'Delete message');
        delBtn.appendChild(
          createSvg(['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'], 13)
        );
        delBtn.addEventListener('click', () => deleteMessage(msg, isChannel));
        actionsEl.appendChild(delBtn);
      }

      const bubble = document.createElement('div');
      bubble.className = 'msg-bubble';

      if (isChannel) {
        const author = document.createElement('div');
        author.className = 'msg-author';
        author.textContent = msg.authorUsername;
        bubble.appendChild(author);
      }

      const text = document.createElement('div');
      text.className = 'msg-text';
      text.textContent = msg.body;
      bubble.appendChild(text);

      const meta = document.createElement('div');
      meta.className = 'msg-meta';
      if (msg.editedAt) {
        const edited = document.createElement('span');
        edited.textContent = 'edited';
        meta.appendChild(edited);
      }
      const time = document.createElement('span');
      time.textContent = formatTime(msg.createdAt);
      meta.appendChild(time);

      if (!isChannel && isMine) {
        const checks = document.createElement('span');
        checks.className = `msg-checks${msg.readAt ? ' read' : ''}`;
        checks.textContent = msg.readAt ? '✓✓' : '✓';
        checks.title = msg.readAt ? 'Read' : 'Sent';
        meta.appendChild(checks);
      }

      bubble.appendChild(meta);

      if (!isChannel && isMine) {
        if (canDelete) row.appendChild(actionsEl);
        row.appendChild(bubble);
      } else {
        row.appendChild(bubble);
        if (canEdit || canDelete) row.appendChild(actionsEl);
      }

      container.appendChild(row);
    }
  }

  /* ---------- Sending, Editing & Deleting ---------- */

  function startEdit(msg) {
    state.editingChannelMsg = msg;
    els.editBar.classList.remove('hidden');
    els.editBarPreview.textContent = msg.body;
    els.composerInput.value = msg.body;
    autoResizeComposer();
    renderComposerState();
    els.composerInput.focus();
  }

  function cancelEdit() {
    state.editingChannelMsg = null;
    els.editBar.classList.add('hidden');
    if (els.composerInput.value && state.activeView.type === 'channel') {
      els.composerInput.value = '';
      autoResizeComposer();
    }
  }

  async function deleteMessage(msg, isChannel) {
    try {
      if (isChannel) {
        await api(`/api/channel/messages/${msg.id}`, { method: 'DELETE' });
      } else {
        await api(`/api/dm/messages/${msg.id}`, { method: 'DELETE' });
      }
    } catch (err) {
      toast(err.message);
    }
  }

  async function handleSend(e) {
    e.preventDefault();
    const text = els.composerInput.value.trim();
    if (!text) return;

    els.sendBtn.disabled = true;
    try {
      if (state.activeView.type === 'channel') {
        if (state.editingChannelMsg) {
          const id = state.editingChannelMsg.id;
          await api(`/api/channel/messages/${id}`, {
            method: 'PATCH',
            body: { body: text },
          });
          cancelEdit();
          toast('Channel post updated.');
        } else {
          await api('/api/channel/messages', {
            method: 'POST',
            body: { body: text },
          });
        }
      } else {
        await api(`/api/dm/${state.activeView.peerUserId}/messages`, {
          method: 'POST',
          body: { body: text },
        });
      }
      els.composerInput.value = '';
      autoResizeComposer();
    } catch (err) {
      toast(err.message);
    } finally {
      els.sendBtn.disabled = false;
      els.composerInput.focus();
    }
  }

  /* ---------- Modals ---------- */

  function openModal(el) {
    el.classList.remove('hidden');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  }

  async function openSessionsModal() {
    els.accountSummary.replaceChildren();
    const av = document.createElement('div');
    av.className = `avatar avatar-md ${avatarClass(state.user.avatarColor)}`;
    av.textContent = initials(state.user.username);
    const info = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = state.user.username;
    const role = document.createElement('span');
    role.textContent =
      state.user.role === 'admin' ? 'Channel Owner · Admin' : 'Member';
    info.append(name, role);
    els.accountSummary.append(av, info);

    els.sessionsList.replaceChildren();
    openModal(els.sessionsModal);

    try {
      const data = await api('/api/sessions');
      els.sessionsList.replaceChildren();
      for (const s of data.sessions || []) {
        const item = document.createElement('div');
        item.className = 'session-item';

        const meta = document.createElement('div');
        meta.className = 'session-meta';
        const title = document.createElement('strong');
        title.textContent = s.label || 'Browser session';
        if (s.isCurrent) {
          const pill = document.createElement('span');
          pill.className = 'current-pill';
          pill.textContent = 'This device';
          title.appendChild(pill);
        }
        const sub = document.createElement('span');
        sub.textContent = `Last active ${formatListTime(s.lastSeenAt)}${s.ip ? ` · ${s.ip}` : ''}`;
        meta.append(title, sub);

        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'pill-btn';
        revokeBtn.textContent = s.isCurrent ? 'Sign out' : 'Revoke';
        revokeBtn.addEventListener('click', async () => {
          try {
            const res = await api(`/api/sessions/${s.id}`, { method: 'DELETE' });
            if (res.revokedCurrent) {
              closeModal('sessions-modal');
              showAuthView();
            } else {
              item.remove();
              toast('Session revoked.');
            }
          } catch (err) {
            toast(err.message);
          }
        });

        item.append(meta, revokeBtn);
        els.sessionsList.appendChild(item);
      }
    } catch (err) {
      toast(err.message);
    }
  }

  function openChannelModal() {
    els.channelTitleInput.value = state.channel.title;
    els.channelDescInput.value = state.channel.description || '';
    els.channelModalError.classList.add('hidden');
    openModal(els.channelModal);
    els.channelTitleInput.focus();
  }

  async function handleChannelSave(e) {
    e.preventDefault();
    els.channelModalError.classList.add('hidden');
    try {
      const updated = await api('/api/channel', {
        method: 'PATCH',
        body: {
          title: els.channelTitleInput.value.trim(),
          description: els.channelDescInput.value.trim(),
        },
      });
      state.channel = { ...state.channel, ...updated };
      renderSidebar();
      renderHeader();
      closeModal('channel-modal');
      toast('Channel updated.');
    } catch (err) {
      els.channelModalError.textContent = err.message;
      els.channelModalError.classList.remove('hidden');
    }
  }

  async function handleLogout() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // proceed to sign-in view anyway
    }
    showAuthView();
  }

  /* ---------- Event Wiring ---------- */

  function bindEvents() {
    els.authThemeToggle.addEventListener('click', toggleTheme);
    els.appThemeToggle.addEventListener('click', toggleTheme);

    els.tabLogin.addEventListener('click', () => setAuthMode('login'));
    els.tabRegister.addEventListener('click', () => setAuthMode('register'));
    els.authForm.addEventListener('submit', handleAuthSubmit);

    els.togglePwdVis.addEventListener('click', () => {
      const isHidden = els.authPassword.type === 'password';
      els.authPassword.type = isHidden ? 'text' : 'password';
      els.togglePwdVis.setAttribute(
        'aria-label',
        isHidden ? 'Hide password' : 'Show password'
      );
    });

    els.threadSearch.addEventListener('input', () => {
      state.searchQuery = els.threadSearch.value.trim();
      renderSidebar();
    });

    els.logoutBtn.addEventListener('click', handleLogout);
    els.openSessionsBtn.addEventListener('click', openSessionsModal);
    els.editChannelBtn.addEventListener('click', openChannelModal);
    els.channelForm.addEventListener('submit', handleChannelSave);

    els.mobileBackBtn.addEventListener('click', () => {
      els.appView.classList.remove('mobile-chat-open');
    });

    els.jumpToDmBtn.addEventListener('click', () => {
      if (state.threads.length > 0) {
        selectDm(state.threads[0].peerUserId, true);
      }
    });

    els.cancelEditBtn.addEventListener('click', cancelEdit);

    els.composerForm.addEventListener('submit', handleSend);
    els.composerInput.addEventListener('input', autoResizeComposer);
    els.composerInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend(e);
      } else if (e.key === 'Escape' && state.editingChannelMsg) {
        cancelEdit();
      }
    });

    els.messagesScroll.addEventListener('scroll', () => {
      els.scrollBottomBtn.classList.toggle('hidden', isNearBottom());
    });
    els.scrollBottomBtn.addEventListener('click', () => scrollToBottom());

    document.querySelectorAll('.modal-close').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.classList.add('hidden');
      });
    });
  }

  async function boot() {
    initTheme();
    bindEvents();
    try {
      const data = await api('/api/bootstrap');
      if (data && data.authenticated === false) {
        showAuthView();
        return;
      }
      await enterApp(data);
    } catch {
      showAuthView();
    }
  }

  boot();
})();
