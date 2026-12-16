import { api, showToast } from '../api';
import { arrayBufferToBase64, base64ToArrayBuffer, getOrGenerateKeyPair } from '../e2e';
import { escapeHtml, getExt, getFileIconClass, type CirclesMessageRecord, type FriendItem } from './types';

export interface CirclesDrawerCallbacks {
  onInspectSharedFile: (sharedFile: { id: number; filename: string }, senderLabel: string) => void;
  onSaveSharedFile: (sharedFile: { id: number; filename: string }, oneTapDirect?: boolean) => void;
  onUnreadCountChange: (count: number) => void;
  onOpenStateChange?: (isOpen: boolean) => void;
}

export class CirclesDrawerController {
  private drawer = document.getElementById('circles-drawer')!;
  private backdrop = document.getElementById('circles-drawer-backdrop')!;
  private friendsListView = document.getElementById('circles-friends-view')!;
  private threadView = document.getElementById('circles-thread-view')!;
  private friendsUl = document.getElementById('circles-drawer-friends')!;
  private pendingUl = document.getElementById('circles-drawer-pending')!;
  private pendingWrap = document.getElementById('circles-drawer-pending-wrap')!;
  private messagesEl = document.getElementById('circles-drawer-messages')!;
  private threadNameEl = document.getElementById('circles-thread-name')!;
  private threadStatusEl = document.getElementById('circles-thread-status')!;
  private msgInput = document.getElementById('circles-msg-input') as HTMLInputElement;
  private sendBtn = document.getElementById('circles-send-btn') as HTMLButtonElement;
  private fileInput = document.getElementById('circles-file-input') as HTMLInputElement;
  private viewTwiceBtn = document.getElementById('circles-view-twice-btn') as HTMLButtonElement;

  private friends: FriendItem[] = [];
  private activeFriend: FriendItem | null = null;
  private myKeyPair: CryptoKeyPair | null = null;
  private sharedKeys = new Map<string, CryptoKey>();
  private unreadByFriend = new Map<string, number>();
  private cachedMessages: CirclesMessageRecord[] = [];
  private cachedShares: Array<{ id: number; filename: string; senderLabel: string; createdAt: string }> = [];
  private isViewTwice = false;
  private isOpen = false;
  private keyRetryTimer: number | null = null;
  private callbacks: CirclesDrawerCallbacks;

  constructor(callbacks: CirclesDrawerCallbacks) {
    this.callbacks = callbacks;
    this.bindEvents();
  }

  private bindEvents() {
    document.getElementById('circles-drawer-close')?.addEventListener('click', () => this.close());
    this.backdrop?.addEventListener('click', () => this.close());

    document.getElementById('circles-thread-back')?.addEventListener('click', () => {
      this.clearKeyRetryTimer();
      this.activeFriend = null;
      this.threadView.style.display = 'none';
      this.friendsListView.style.display = 'flex';
    });

    this.viewTwiceBtn?.addEventListener('click', () => {
      this.isViewTwice = !this.isViewTwice;
      this.viewTwiceBtn.classList.toggle('is-active', this.isViewTwice);
    });

    document.getElementById('circles-attach-btn')?.addEventListener('click', () => {
      this.fileInput?.click();
    });

    this.fileInput?.addEventListener('change', async () => {
      if (!this.activeFriend || !this.fileInput.files?.length) return;
      const files = Array.from(this.fileInput.files);
      const friend = this.activeFriend;
      const maxViews = this.isViewTwice ? 2 : 0;
      this.isViewTwice = false;
      this.viewTwiceBtn?.classList.remove('is-active');

      for (const file of files) {
        try {
          const uploadRes = await api.uploadShare(friend.friendId, file);
          const sharedFileId = uploadRes.sharedFile.id;
          const filename = uploadRes.file.filename;
          const encrypted = await this.encryptForFriend(friend.friendId, `Shared a file`);
          const res = await api.sendMessage(friend.friendId, {
            ...encrypted,
            sharedFileId,
            maxViews,
          });
          const rec: CirclesMessageRecord = {
            id: res.message?.id,
            friendId: friend.friendId,
            friendName: friend.username,
            senderId: (window as any).Clerk?.user?.id || 'me',
            receiverId: friend.friendId,
            text: `Shared a file`,
            sharedFileId,
            filename,
            createdAt: new Date().toISOString(),
            isSent: true,
            maxViews,
          };
          this.recordMessage(rec);
          this.appendMessageEl(rec);
        } catch (err: any) {
          showToast(err.message || `Failed to share ${file.name}`, 'error');
        }
      }
      this.fileInput.value = '';
    });

    document.getElementById('circles-chat-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!this.activeFriend) return;
      const text = this.msgInput.value.trim();
      if (!text) return;

      const friend = this.activeFriend;
      this.msgInput.value = '';
      const maxViews = this.isViewTwice ? 2 : 0;
      this.isViewTwice = false;
      this.viewTwiceBtn?.classList.remove('is-active');

      try {
        const encrypted = await this.encryptForFriend(friend.friendId, text);
        const res = await api.sendMessage(friend.friendId, { ...encrypted, maxViews });
        const rec: CirclesMessageRecord = {
          id: res.message?.id,
          friendId: friend.friendId,
          friendName: friend.username,
          senderId: (window as any).Clerk?.user?.id || 'me',
          receiverId: friend.friendId,
          text,
          createdAt: new Date().toISOString(),
          isSent: true,
          isRead: false,
          maxViews,
        };
        this.recordMessage(rec);
        this.appendMessageEl(rec);
      } catch (err: any) {
        this.msgInput.value = text;
        showToast(err.message || 'Failed to send message', 'error');
      }
    });

    // Real-time Socket events
    window.addEventListener('circles:new_message', async (e: any) => {
      const msg = e.detail;
      const myId = (window as any).Clerk?.user?.id;
      if (!msg) return;
      const isFromMe = msg.senderId === myId;
      const friendId = isFromMe ? msg.receiverId : msg.senderId;
      const friend = this.friends.find((f) => f.friendId === friendId);

      // If this thread was stuck waiting for the peer's E2E key, receiving a message means their key is now published
      const active = this.activeFriend;
      if (this.isOpen && active && active.friendId === friendId && this.msgInput.disabled) {
        this.openThread(active);
        return;
      }

      let plain = '[Encrypted Message]';
      try {
        plain = await this.decryptFromFriend(friendId, msg.encryptedContent, msg.iv);
      } catch {}

      const rec: CirclesMessageRecord = {
        id: msg.id,
        friendId,
        friendName: friend?.username || 'Friend',
        senderId: msg.senderId,
        receiverId: msg.receiverId,
        text: plain,
        sharedFileId: msg.sharedFileId || undefined,
        filename: msg.filename || undefined,
        createdAt: msg.createdAt || new Date().toISOString(),
        isSent: isFromMe,
        isRead: false,
        maxViews: msg.maxViews || 0,
        viewCount: msg.viewCount || 0,
      };
      this.recordMessage(rec);

      if (this.isOpen && this.activeFriend?.friendId === friendId) {
        if (!document.getElementById(`cmsg-${msg.id}`)) {
          this.appendMessageEl(rec);
        }
        if (!isFromMe) {
          api.markMessagesRead(friendId).catch(() => {});
        }
      } else if (!isFromMe) {
        this.unreadByFriend.set(friendId, (this.unreadByFriend.get(friendId) || 0) + 1);
        this.emitUnreadTotal();
        this.renderFriends();
      }
    });

    window.addEventListener('circles:messages_read', (e: any) => {
      const readerId = e.detail?.readerId;
      if (readerId && this.activeFriend?.friendId === readerId) {
        this.messagesEl.querySelectorAll('.cmsg-seen').forEach((el) => {
          el.textContent = '✓✓';
        });
      }
    });

    window.addEventListener('circles:friend_request', () => this.refreshFriends());
    window.addEventListener('circles:friend_accepted', () => this.refreshFriends());
    window.addEventListener('circles:friend_removed', () => this.refreshFriends());
  }

  public async init() {
    await this.ensureKeyPair();
    await this.refreshFriends();
    await this.refreshSharesIndex();
  }

  public open(friendId?: string) {
    this.isOpen = true;
    this.drawer.classList.add('is-open');
    this.backdrop.classList.add('is-open');
    this.callbacks.onOpenStateChange?.(true);
    if (friendId) {
      const friend = this.friends.find((f) => f.friendId === friendId);
      if (friend) {
        this.openThread(friend);
        return;
      }
    }
    this.renderFriends();
  }

  public close() {
    this.clearKeyRetryTimer();
    this.isOpen = false;
    this.drawer.classList.remove('is-open');
    this.backdrop.classList.remove('is-open');
    this.callbacks.onOpenStateChange?.(false);
  }

  private clearKeyRetryTimer() {
    if (this.keyRetryTimer !== null) {
      window.clearInterval(this.keyRetryTimer);
      this.keyRetryTimer = null;
    }
  }

  public getAcceptedFriends(): FriendItem[] {
    return this.friends.filter((f) => f.status === 'accepted');
  }

  public async notifyPeerShare(friendId: string, filename: string, sharedFileId?: number) {
    try {
      const encrypted = await this.encryptForFriend(friendId, `Shared ${filename}`);
      await api.sendMessage(friendId, { ...encrypted, sharedFileId, maxViews: 0 });
    } catch {
      // E2E key may not exist yet for the peer; share record is still created on backend
    }
  }

  public toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  public getSearchableMessages(): CirclesMessageRecord[] {
    return this.cachedMessages;
  }

  public getSearchableShares() {
    return this.cachedShares;
  }

  private emitUnreadTotal() {
    const pendingCount = this.friends.filter((f) => f.status === 'pending' && !f.isOutgoing).length;
    let unreadMsgs = 0;
    this.unreadByFriend.forEach((v) => {
      unreadMsgs += v;
    });
    this.callbacks.onUnreadCountChange(unreadMsgs + pendingCount);
  }

  public async refreshFriends() {
    try {
      const data = await api.getFriends();
      this.friends = data.friendships || [];
      this.renderFriends();
      this.emitUnreadTotal();

      // Pre-warm message index for accepted friends (best-effort, non-blocking)
      this.prewarmCirclesIndex().catch(() => {});
    } catch {
      // User may have no friends or network hiccup
    }
  }

  private async refreshSharesIndex() {
    try {
      const data = await api.getShares();
      const incoming = (data.incoming || []).map((s: any) => ({
        id: s.sharedFileId,
        filename: s.filename,
        senderLabel: this.friends.find((f) => f.friendId === s.senderId)?.username || 'Friend',
        createdAt: s.createdAt,
      }));
      const outgoing = (data.outgoing || []).map((s: any) => ({
        id: s.sharedFileId,
        filename: s.filename,
        senderLabel: 'You',
        createdAt: s.createdAt,
      }));
      this.cachedShares = [...incoming, ...outgoing];
    } catch {}
  }

  private async ensureKeyPair(): Promise<CryptoKeyPair | null> {
    if (!this.myKeyPair) {
      this.myKeyPair = await getOrGenerateKeyPair();
    }
    return this.myKeyPair;
  }

  private async getSharedKey(friendId: string, forceRefresh = false): Promise<CryptoKey> {
    if (!forceRefresh) {
      const cached = this.sharedKeys.get(friendId);
      if (cached) return cached;
    }

    const kp = await this.ensureKeyPair();
    if (!kp) throw new Error('E2E keys unavailable');

    const { publicKey: friendPubBase64 } = await api.getUserPublicKey(friendId);
    const friendPubBuffer = base64ToArrayBuffer(friendPubBase64);
    const friendPubKey = await window.crypto.subtle.importKey(
      'spki',
      friendPubBuffer,
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      []
    );
    const derived = await window.crypto.subtle.deriveKey(
      { name: 'ECDH', public: friendPubKey },
      kp.privateKey,
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );
    this.sharedKeys.set(friendId, derived);
    return derived;
  }

  private async encryptForFriend(friendId: string, text: string) {
    const key = await this.getSharedKey(friendId);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const cipher = await window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(text)
    );
    return {
      encryptedContent: arrayBufferToBase64(cipher),
      iv: arrayBufferToBase64(iv.buffer),
    };
  }

  private async decryptWithKey(key: CryptoKey, encryptedContent: string, ivStr: string): Promise<string> {
    const plainBuf = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(base64ToArrayBuffer(ivStr)) },
      key,
      base64ToArrayBuffer(encryptedContent)
    );
    return new TextDecoder().decode(plainBuf);
  }

  private async decryptFromFriend(friendId: string, encryptedContent: string, ivStr: string): Promise<string> {
    try {
      const key = await this.getSharedKey(friendId, false);
      return await this.decryptWithKey(key, encryptedContent, ivStr);
    } catch {
      try {
        this.sharedKeys.delete(friendId);
        const freshKey = await this.getSharedKey(friendId, true);
        return await this.decryptWithKey(freshKey, encryptedContent, ivStr);
      } catch {
        return '[Encrypted Message]';
      }
    }
  }

  private recordMessage(rec: CirclesMessageRecord) {
    if (rec.id && this.cachedMessages.some((m) => m.id === rec.id)) return;
    this.cachedMessages.push(rec);
    if (this.cachedMessages.length > 300) {
      this.cachedMessages.shift();
    }
  }

  private async prewarmCirclesIndex() {
    const accepted = this.friends.filter((f) => f.status === 'accepted').slice(0, 8);
    for (const f of accepted) {
      try {
        // Only fetch if not already cached for this friend
        if (this.cachedMessages.some((m) => m.friendId === f.friendId)) continue;
        const { messages } = await api.getMessages(f.friendId);
        let unread = 0;
        const myId = (window as any).Clerk?.user?.id;
        for (const msg of messages || []) {
          if (msg.receiverId === myId && !msg.isRead) unread++;
          const plain = await this.decryptFromFriend(f.friendId, msg.encryptedContent, msg.iv);
          this.recordMessage({
            id: msg.id,
            friendId: f.friendId,
            friendName: f.username,
            senderId: msg.senderId,
            receiverId: msg.receiverId,
            text: plain,
            sharedFileId: msg.sharedFileId || undefined,
            filename: msg.filename || undefined,
            createdAt: msg.createdAt,
            isSent: msg.senderId !== f.friendId,
            isRead: msg.isRead === 1,
            maxViews: msg.maxViews,
            viewCount: msg.viewCount,
          });
        }
        if (unread > 0) {
          this.unreadByFriend.set(f.friendId, unread);
        }
      } catch {
        // Ignore if friend has no public key yet
      }
    }
    this.emitUnreadTotal();
    this.renderFriends();
  }

  private renderFriends() {
    const accepted = this.friends.filter((f) => f.status === 'accepted');
    const pendingIncoming = this.friends.filter((f) => f.status === 'pending' && !f.isOutgoing);

    if (pendingIncoming.length > 0) {
      this.pendingWrap.style.display = 'block';
      this.pendingUl.innerHTML = pendingIncoming
        .map(
          (f) => `
          <li class="circles-friend-row">
            <div class="circles-friend-meta">
              <span class="circles-friend-avatar-txt">${escapeHtml((f.username || '?')[0].toUpperCase())}</span>
              <div class="min-w-0">
                <div class="circles-friend-name truncate">${escapeHtml(f.username)}</div>
                <div class="font-mono text-caption text-muted" style="font-size:10px;">INCOMING REQUEST</div>
              </div>
            </div>
            <div class="flex gap-1">
              <button type="button" class="swiss-mini-btn swiss-mini-btn--success btn-c-accept" data-id="${f.id}" title="Accept"><i class="bi bi-check-lg"></i></button>
              <button type="button" class="swiss-mini-btn swiss-mini-btn--danger btn-c-decline" data-id="${f.id}" title="Decline"><i class="bi bi-x-lg"></i></button>
            </div>
          </li>
        `
        )
        .join('');

      this.pendingUl.querySelectorAll('.btn-c-accept').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.acceptFriend((btn as HTMLElement).dataset.id!);
          await this.refreshFriends();
        });
      });
      this.pendingUl.querySelectorAll('.btn-c-decline').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.deleteFriend((btn as HTMLElement).dataset.id!);
          await this.refreshFriends();
        });
      });
    } else {
      this.pendingWrap.style.display = 'none';
    }

    if (accepted.length === 0) {
      this.friendsUl.innerHTML = `
        <li class="circles-empty">
          <i class="bi bi-chat-square-dots"></i>
          <p>No friends connected yet.</p>
          <a href="/circles#discover" class="btn btn--secondary-pill btn--sm">Discover Peers</a>
        </li>
      `;
      return;
    }

    this.friendsUl.innerHTML = accepted
      .map((f) => {
        const unread = this.unreadByFriend.get(f.friendId) || 0;
        const avatarHtml = f.avatar
          ? `<img src="${escapeHtml(f.avatar)}" alt="" class="circles-friend-avatar" />`
          : `<span class="circles-friend-avatar-txt">${escapeHtml((f.username || '?')[0].toUpperCase())}</span>`;
        return `
          <li>
            <button type="button" class="circles-friend-btn" data-friend-id="${escapeHtml(f.friendId)}">
              <div class="circles-friend-meta">
                ${avatarHtml}
                <div class="min-w-0 text-left">
                  <div class="circles-friend-name truncate">${escapeHtml(f.username)}</div>
                  <div class="circles-friend-bio truncate">${escapeHtml(f.bio || 'E2E encrypted thread')}</div>
                </div>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                ${unread > 0 ? `<span class="swiss-count-badge swiss-count-badge--red">${unread}</span>` : ''}
                <i class="bi bi-chevron-right text-muted" style="font-size:11px;"></i>
              </div>
            </button>
          </li>
        `;
      })
      .join('');

    this.friendsUl.querySelectorAll('.circles-friend-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fid = (btn as HTMLElement).dataset.friendId;
        const friend = this.friends.find((x) => x.friendId === fid);
        if (friend) this.openThread(friend);
      });
    });
  }

  public async openThread(friend: FriendItem) {
    this.clearKeyRetryTimer();
    this.activeFriend = friend;
    this.unreadByFriend.delete(friend.friendId);
    this.emitUnreadTotal();

    this.friendsListView.style.display = 'none';
    this.threadView.style.display = 'flex';
    this.threadNameEl.textContent = friend.username;
    this.threadStatusEl.textContent = 'E2E ENCRYPTED';
    this.msgInput.disabled = true;
    this.sendBtn.disabled = true;
    this.messagesEl.innerHTML = `<div class="inspector-loading"><div class="spinner"></div></div>`;

    if (!window.crypto?.subtle) {
      this.threadStatusEl.textContent = 'INSECURE CONTEXT';
      this.messagesEl.innerHTML = `
        <div class="circles-empty">
          <i class="bi bi-shield-exclamation"></i>
          <p class="text-caption text-muted">End-to-end encryption requires HTTPS or localhost.</p>
          <a href="/circles/chat/${escapeHtml(friend.friendId)}" class="btn btn--secondary-pill btn--sm">Open Full Thread ↗</a>
        </div>
      `;
      return;
    }

    try {
      await this.getSharedKey(friend.friendId, true);
      if (this.activeFriend?.friendId !== friend.friendId) return;
      const { messages } = await api.getMessages(friend.friendId);
      if (this.activeFriend?.friendId !== friend.friendId) return;
      this.messagesEl.innerHTML = '';

      if (!messages || messages.length === 0) {
        this.messagesEl.innerHTML = `<div class="circles-empty"><p class="font-mono text-caption text-muted">No messages yet. Say hello or share coursework.</p></div>`;
      } else {
        for (const msg of messages) {
          const plain = await this.decryptFromFriend(friend.friendId, msg.encryptedContent, msg.iv);
          const rec: CirclesMessageRecord = {
            id: msg.id,
            friendId: friend.friendId,
            friendName: friend.username,
            senderId: msg.senderId,
            receiverId: msg.receiverId,
            text: plain,
            sharedFileId: msg.sharedFileId || undefined,
            filename: msg.filename || undefined,
            createdAt: msg.createdAt,
            isSent: msg.senderId !== friend.friendId,
            isRead: msg.isRead === 1,
            maxViews: msg.maxViews,
            viewCount: msg.viewCount,
          };
          this.recordMessage(rec);
          this.appendMessageEl(rec);
        }
      }
      api.markMessagesRead(friend.friendId).catch(() => {});
      this.msgInput.disabled = false;
      this.sendBtn.disabled = false;
      this.msgInput.focus();
    } catch (err: any) {
      if (this.activeFriend?.friendId !== friend.friendId) return;
      const hasSession = Boolean((window as any).Clerk?.session);
      this.threadStatusEl.textContent = hasSession ? 'KEY PENDING' : 'SESSION PENDING';
      const detailText = !hasSession
        ? 'Waiting for your session to finish signing in...'
        : `Waiting for ${escapeHtml(friend.username)} to initialize their E2E key in Peers.`;
      this.messagesEl.innerHTML = `
        <div class="circles-empty">
          <i class="bi bi-shield-lock"></i>
          <p class="text-caption text-muted">${detailText}</p>
          <div class="flex items-center gap-2" style="margin-top: 4px;">
            <button type="button" id="circles-retry-key-btn" class="btn btn--secondary-pill btn--sm">Retry</button>
            <a href="/circles/chat/${escapeHtml(friend.friendId)}" class="btn btn--secondary-pill btn--sm">Open Full Thread ↗</a>
          </div>
        </div>
      `;
      document.getElementById('circles-retry-key-btn')?.addEventListener('click', () => {
        if (this.activeFriend?.friendId === friend.friendId) {
          this.openThread(friend);
        }
      });

      this.keyRetryTimer = window.setInterval(async () => {
        if (!this.isOpen || this.activeFriend?.friendId !== friend.friendId) {
          this.clearKeyRetryTimer();
          return;
        }
        try {
          await this.getSharedKey(friend.friendId, true);
          this.clearKeyRetryTimer();
          this.openThread(friend);
        } catch {
          // Peer still hasn't published key; keep polling quietly
        }
      }, 3000);
    }
  }

  private appendMessageEl(rec: CirclesMessageRecord) {
    // Remove empty placeholder if present
    const empty = this.messagesEl.querySelector('.circles-empty');
    if (empty) empty.remove();

    const row = document.createElement('div');
    row.className = `cmsg ${rec.isSent ? 'cmsg--sent' : 'cmsg--recv'}`;
    if (rec.id) row.id = `cmsg-${rec.id}`;

    const time = new Date(rec.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const ext = rec.filename ? getExt(rec.filename) : '';
    const icon = getFileIconClass(ext);

    let html = `<div class="cmsg-text">${escapeHtml(rec.text)}</div>`;
    if (rec.sharedFileId && rec.filename) {
      html += `
        <div class="cmsg-file">
          <button type="button" class="cmsg-file-open" data-share-id="${rec.sharedFileId}" data-filename="${escapeHtml(rec.filename)}" title="Open in Inspector">
            <i class="bi ${icon}"></i>
            <span class="truncate">${escapeHtml(rec.filename)}</span>
            <span class="font-mono cmsg-file-tag">INSPECT</span>
          </button>
          <button type="button" class="cmsg-file-save" data-share-id="${rec.sharedFileId}" data-filename="${escapeHtml(rec.filename)}" title="Save to Coursework">
            <i class="bi bi-folder-plus"></i>
          </button>
        </div>
      `;
    }

    html += `
      <div class="cmsg-meta font-mono">
        <span>${time}</span>
        ${rec.maxViews && rec.maxViews > 0 ? `<span class="cmsg-2x">2X</span>` : ''}
        ${rec.isSent ? `<span class="cmsg-seen">${rec.isRead ? '✓✓' : '✓'}</span>` : ''}
      </div>
    `;

    row.innerHTML = html;

    row.querySelector('.cmsg-file-open')?.addEventListener('click', () => {
      if (rec.sharedFileId && rec.filename) {
        this.callbacks.onInspectSharedFile(
          { id: rec.sharedFileId, filename: rec.filename },
          rec.isSent ? 'You' : rec.friendName
        );
      }
    });

    row.querySelector('.cmsg-file-save')?.addEventListener('click', () => {
      if (rec.sharedFileId && rec.filename) {
        this.callbacks.onSaveSharedFile({ id: rec.sharedFileId, filename: rec.filename }, true);
      }
    });

    this.messagesEl.appendChild(row);
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }
}
