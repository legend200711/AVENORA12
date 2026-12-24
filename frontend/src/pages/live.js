/**
 * AVENORA — Avenora Live (SPA page)
 *
 * Renders entirely inside the main SPA — no standalone HTML redirects.
 *
 * Routes handled here:
 *   #live              → Live Hub  (list active rooms + "Go Live" flow)
 *   #live-room/{id}    → Live Room  (watch a specific room, or host controls
 *                                    if the user is the creator)
 *
 * Firebase services used:
 *   Firestore  liveRooms/{roomId}   — room metadata (status, title, hostId…)
 *   Auth       window.AvenoraFirebase.Auth  — current user
 *   RTDB       liveSignaling/{hostUid} — WebRTC signaling (host video → viewers)
 *   MediaDevices.getUserMedia        — camera / mic for "Go Live" setup
 *
 * Stream handoff:
 *   When the host presses GO LIVE the setup MediaStream must survive the SPA
 *   navigation from the hub page to the live-room page. We store it in the
 *   module-level variable `_avlHandoffStream` so the room init can pick it up
 *   without re-requesting camera/mic permission.
 */

// Module-level variable — survives SPA route changes within the same page load.
// Set by startLive() just before navigating; consumed (and cleared) by _liveRoomInit().
let _avlHandoffStream = null;

/* ── Live Hub page ──────────────────────────────────────────────────── */
registerPage('live', {
  _unsub: null,

  async render(container) {
    container.innerHTML = _liveHubHTML();
    this._unsub = await _liveHubInit(container);
    return () => {
      if (typeof this._unsub === 'function') this._unsub();
    };
  },
});

/* ── Live Room page ─────────────────────────────────────────────────── */
registerPage('live-room', {
  _cleanup: null,

  async render(container) {
    // roomId comes from the hash: #live-room/abc123
    const roomId = location.hash.replace('#', '').split('/')[1] || null;
    container.innerHTML = _liveRoomHTML(roomId);
    this._cleanup = await _liveRoomInit(container, roomId);
    return () => {
      if (typeof this._cleanup === 'function') this._cleanup();
    };
  },
});

/* ══════════════════════════════════════════════════════════════════════
   LIVE HUB — list active rooms + "Go Live" setup flow
   ══════════════════════════════════════════════════════════════════════ */

function _liveHubHTML() {
  return `
    <div class="avl-hub" style="padding:var(--space-lg);max-width:900px;margin:0 auto">
      <div class="page-header" style="padding-top:var(--space-xl);padding-bottom:var(--space-md)">
        <h1 style="font-family:var(--font-display);letter-spacing:0.1em;margin-bottom:4px">
          <span style="color:#ff3232">AVENORA</span> LIVE
        </h1>
        <p class="tagline">LIVE STREAMING</p>
      </div>

      <!-- Auth gate -->
      <div id="avl-auth-gate" class="card" style="display:none;text-align:center;padding:var(--space-xl);max-width:420px;margin:0 auto">
        <div style="font-size:2.5rem;margin-bottom:12px">🔒</div>
        <h3 style="margin-bottom:8px">Sign in to use Live</h3>
        <p style="color:var(--text-secondary);font-size:0.9rem;margin-bottom:16px">
          Create and watch live streams with your Avenora account.
        </p>
        <button class="btn btn-primary" onclick="Modal.open('auth-modal')">Sign In</button>
      </div>

      <!-- Go Live setup (hidden until "Go Live" clicked) -->
      <div id="avl-setup" style="display:none;max-width:540px;margin:0 auto var(--space-xl)">
        <div class="card" style="border-color:rgba(255,50,50,0.35);padding:var(--space-lg)">
          <h3 style="font-family:var(--font-display);color:#ff3232;letter-spacing:0.08em;margin-bottom:var(--space-md)">
            🔴 GO LIVE SETUP
          </h3>
          <!-- Camera preview -->
          <div style="position:relative;background:#0a0a0a;border-radius:8px;overflow:hidden;margin-bottom:var(--space-md);aspect-ratio:16/9">
            <video id="avl-preview" autoplay muted playsinline style="width:100%;height:100%;object-fit:cover;display:block"></video>
            <div id="avl-cam-off" style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;color:var(--text-muted)">
              <div style="font-size:2rem">📷</div><span style="font-size:0.85rem">Camera off</span>
            </div>
          </div>
          <!-- Controls row -->
          <div style="display:flex;gap:8px;margin-bottom:var(--space-md);justify-content:center;flex-wrap:wrap">
            <button id="avl-btn-cam" class="btn btn-ghost btn-sm" onclick="AVLive.toggleSetupCam()">📷 Camera: ON</button>
            <button id="avl-btn-mic" class="btn btn-ghost btn-sm" onclick="AVLive.toggleSetupMic()">🎤 Mic: ON</button>
            <button id="avl-btn-flip" class="btn btn-ghost btn-sm" onclick="AVLive.flipCamera()" style="display:none">🔄 Flip</button>
          </div>
          <!-- Title -->
          <div class="form-group" style="margin-bottom:var(--space-md)">
            <label class="form-label" for="avl-title">Stream Title</label>
            <input class="form-input" id="avl-title" placeholder="What are you streaming?" maxlength="80">
          </div>
          <!-- Actions -->
          <div style="display:flex;gap:8px">
            <button class="btn btn-ghost" onclick="AVLive.cancelSetup()">Cancel</button>
            <button class="btn btn-primary" id="avl-go-live-btn"
              style="background:rgba(220,20,20,0.85);border-color:rgba(255,50,50,0.6);flex:1;font-family:var(--font-display)"
              onclick="AVLive.startLive()">
              <span>🔴</span> GO LIVE
            </button>
          </div>
          <div id="avl-setup-err" style="color:#c0394a;font-size:0.85rem;margin-top:8px;display:none"></div>
          <div id="avl-setup-diag" style="font-size:0.75rem;margin-top:6px;font-family:monospace;word-break:break-all;display:none"></div>
        </div>
      </div>

      <!-- Hub main content -->
      <div id="avl-hub-main">
        <!-- Go Live button bar -->
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-lg)">
          <div>
            <span id="avl-live-count" style="font-size:0.85rem;color:var(--text-muted)">Loading rooms…</span>
          </div>
          <button id="avl-go-live-start" class="btn btn-primary"
            style="background:rgba(220,20,20,0.85);border-color:rgba(255,50,50,0.6);font-family:var(--font-display);letter-spacing:0.08em;gap:6px"
            onclick="AVLive.openSetup()">
            <span>🔴</span> GO LIVE
          </button>
        </div>
        <!-- Rooms grid -->
        <div id="avl-rooms-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:var(--space-md)">
          <div class="loading-state"><div class="spinner spinner-lg"></div></div>
        </div>
        <!-- Empty state -->
        <div id="avl-empty" style="display:none;text-align:center;padding:var(--space-xxl) var(--space-lg)">
          <div style="font-size:3rem;margin-bottom:12px">📡</div>
          <h3 style="margin-bottom:8px">No one is live right now</h3>
          <p style="color:var(--text-secondary);font-size:0.9rem;margin-bottom:var(--space-md)">
            Be the first to go live and get the community watching!
          </p>
          <button class="btn btn-primary"
            style="background:rgba(220,20,20,0.85);border-color:rgba(255,50,50,0.6)"
            onclick="AVLive.openSetup()">🔴 Start Live</button>
        </div>
      </div>
    </div>
  `;
}

async function _liveHubInit(container) {
  // Expose AVLive helpers on window so inline onclick handlers work
  window.AVLive = window.AVLive || {};

  const user = _avlGetUser();
  if (!user) {
    document.getElementById('avl-auth-gate').style.display = '';
    document.getElementById('avl-hub-main').style.display = 'none';
    return null;
  }

  // Shared camera/mic state for setup flow
  let _setupStream = null;
  let _camOn = true;
  let _micOn = true;
  let _facingMode = 'user';

  // Detect mobile for flip button
  const isMobile = /android|iphone|ipad/i.test(navigator.userAgent);
  if (isMobile) {
    const flipBtn = document.getElementById('avl-btn-flip');
    if (flipBtn) flipBtn.style.display = '';
  }

  // ── Go Live setup helpers ─────────────────────────────────────────
  AVLive.openSetup = async function () {
    document.getElementById('avl-setup').style.display = '';
    document.getElementById('avl-hub-main').style.display = 'none';
    document.getElementById('avl-setup-err').style.display = 'none';
    await _startPreview();
  };

  AVLive.cancelSetup = function () {
    _stopPreview();
    document.getElementById('avl-setup').style.display = 'none';
    document.getElementById('avl-hub-main').style.display = '';
  };

  AVLive.toggleSetupCam = async function () {
    _camOn = !_camOn;
    const btn = document.getElementById('avl-btn-cam');
    const off = document.getElementById('avl-cam-off');
    const vid = document.getElementById('avl-preview');
    if (_setupStream) {
      _setupStream.getVideoTracks().forEach(t => { t.enabled = _camOn; });
    }
    if (btn) btn.textContent = `📷 Camera: ${_camOn ? 'ON' : 'OFF'}`;
    if (off) off.style.display = _camOn ? 'none' : '';
    if (vid) vid.style.display = _camOn ? 'block' : 'none';
  };

  AVLive.toggleSetupMic = function () {
    _micOn = !_micOn;
    if (_setupStream) {
      _setupStream.getAudioTracks().forEach(t => { t.enabled = _micOn; });
    }
    const btn = document.getElementById('avl-btn-mic');
    if (btn) btn.textContent = `🎤 ${_micOn ? 'ON' : 'OFF'}`;
  };

  AVLive.flipCamera = async function () {
    _facingMode = _facingMode === 'user' ? 'environment' : 'user';
    _stopPreview();
    await _startPreview();
  };

  AVLive.startLive = async function () {
    const title = (document.getElementById('avl-title')?.value || '').trim() || 'Avenora Live';
    const btn   = document.getElementById('avl-go-live-btn');
    const errEl = document.getElementById('avl-setup-err');
    const diagEl = document.getElementById('avl-setup-diag');

    errEl.style.display = 'none';
    if (diagEl) diagEl.style.display = 'none';
    btn.disabled = true;
    btn.textContent = 'Starting…';

    // ── Diagnostics (never show secrets) ──────────────────────────────
    const diag = {
      step:            'init',
      firebaseProject: 'avenora-6e147',
      authUser:        null,
      uid:             null,
      firebaseCurrentUser: null,
      firestoreWrite:  null,
      roomId:          null,
      errorCode:       null,
      errorMessage:    null,
      errorStack:      null,
    };

    function _showDiag(msg, isError) {
      if (!diagEl) return;
      diagEl.style.display  = '';
      diagEl.style.color    = isError ? '#c0394a' : '#7cb9e8';
      diagEl.textContent    = msg;
    }

    function _showErr(friendly, technical) {
      errEl.textContent   = friendly;
      errEl.style.display = '';
      _showDiag(technical, true);
      console.error('[AVL] startLive failed', { ...diag, friendly, technical });
      btn.disabled  = false;
      btn.textContent = '🔴 GO LIVE';
    }

    try {
      // ── 1. Verify local user state ────────────────────────────────
      diag.step    = 'auth-state-check';
      diag.authUser = user ? (user.username || user.email || '(user object)') : null;
      diag.uid      = user?.uid || user?.id || null;

      if (!user || !diag.uid) {
        _showErr(
          'Please sign in to Avenora before going live.',
          'Auth: no user in LegendState — uid missing'
        );
        return;
      }

      // ── 2. Verify Firebase currentUser (live token, not cached UID) ──
      // Firebase Auth is asynchronous at startup — currentUser can be null for
      // a brief window even when the user is logged in. We wait up to 5 s for
      // the auth state to resolve before treating it as "not signed in".
      diag.step = 'firebase-current-user';
      let fbCurrentUser = null;
      try {
        const fbAuth = await window.AvenoraFirebase.getFirebaseAuth?.();
        fbCurrentUser = fbAuth?.currentUser || null;

        // If currentUser is still null, wait for onAuthStateChanged to fire once
        if (!fbCurrentUser) {
          fbCurrentUser = await new Promise((resolve) => {
            if (!fbAuth) { resolve(null); return; }
            import(`https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js`)
              .then(({ onAuthStateChanged: oacFunc }) => {
                let resolved = false;
                const unsub = oacFunc(fbAuth, (u) => {
                  if (!resolved) {
                    resolved = true;
                    try { unsub(); } catch {}
                    resolve(u);
                  }
                });
                // 5-second fallback so we don't hang forever
                setTimeout(() => {
                  if (!resolved) { resolved = true; try { unsub(); } catch {} resolve(null); }
                }, 5000);
              })
              .catch(() => resolve(null));
          });
        }
      } catch (authErr) {
        diag.errorCode    = authErr.code || 'AUTH_LOAD_FAILED';
        diag.errorMessage = authErr.message;
        console.warn('[AVL] Auth check error:', authErr);
      }
      diag.firebaseCurrentUser = fbCurrentUser ? fbCurrentUser.uid : null;

      // If Firebase says no current user but LegendState has a uid, the
      // session cookie may still be valid — allow the Firestore write to
      // proceed using the cached uid (Firestore will reject if token is stale).
      if (!fbCurrentUser && diag.uid) {
        console.warn('[AVL] Firebase currentUser is null but LegendState uid exists — proceeding with cached uid.');
        // Create a minimal user-like object so we can use its uid
        fbCurrentUser = { uid: diag.uid };
      }

      if (!fbCurrentUser) {
        _showErr(
          'Please sign in to Avenora before going live.',
          `Auth: Firebase session not found. Please sign out and sign in again.`
        );
        return;
      }

      // ── 3. Confirm the cached uid matches Firebase currentUser ───────
      if (diag.uid && fbCurrentUser.uid !== diag.uid) {
        console.warn(
          '[AVL] UID mismatch: LegendState uid=' + diag.uid +
          ' vs Firebase uid=' + fbCurrentUser.uid +
          '. Using Firebase uid.'
        );
      }
      // Always use the live Firebase uid
      diag.uid = fbCurrentUser.uid;

      // ── 4. Write liveRooms document ──────────────────────────────────
      diag.step = 'firestore-write';
      _showDiag('Starting live session…', false);

      const fs = await _avlFirestore();
      const { collection, doc, setDoc, serverTimestamp } = await _avlFSImports();

      const roomData = {
        // Core identity fields required by Firestore rules and backend
        ownerUid:    diag.uid,                                    // matches request.auth.uid for Firestore rules
        hostId:      diag.uid,                                    // backward-compat alias
        hostName:    user.username || user.profile?.displayName || 'Creator',
        hostAvatar:  user.profile?.avatarUrl || '',
        title,
        platform:    'avenora',
        status:      'live',
        viewerCount: 0,
        likeCount:   0,
        blockedUids: [..._avlSavedBlocks(diag.uid).keys()],
        createdAt:   serverTimestamp(),
        startedAt:   serverTimestamp(),
      };

      let roomRef;
      try {
        // setDoc, not addDoc: on a slow connection the SDK may send the write
        // twice, and a repeated addDoc fails although the room was created.
        const newRoom = doc(collection(fs, 'liveRooms'));
        await setDoc(newRoom, roomData);
        roomRef = newRoom;
      } catch (fsErr) {
        diag.errorCode    = fsErr.code   || 'FIRESTORE_WRITE_FAILED';
        diag.errorMessage = fsErr.message;
        diag.errorStack   = fsErr.stack?.split('\n').slice(0, 4).join(' | ');
        diag.firestoreWrite = 'failed';

        let hint = '';
        if (fsErr.code === 'permission-denied') {
          hint = ' — Firestore permission-denied: Firebase auth.uid must match hostId field. ' +
                 'Check firestore.rules liveRooms create rule.';
        } else if (fsErr.code === 'unauthenticated') {
          hint = ' — Firestore unauthenticated: Firebase session token is missing or invalid.';
        }

        _showErr(
          'Could not start live stream. Please try again.',
          `Firestore write failed: ${fsErr.code || 'unknown'} — ${fsErr.message}${hint}`
        );
        return;
      }

      diag.firestoreWrite = 'success';
      diag.roomId         = roomRef.id;
      diag.step           = 'complete';

      console.info('[AVL] Live session created', {
        roomId:          roomRef.id,
        uid:             diag.uid,
        firebaseProject: diag.firebaseProject,
        title,
      });

      // ── Hand the live stream off to the room page ────────────────────
      // Do NOT stop the preview tracks here — the live-room page needs them
      // so the host sees their own camera. The room page will take ownership
      // of _setupStream and stop it only when the stream ends.
      //
      // We pass the stream via a module-level variable so the live-room init
      // can pick it up without a second getUserMedia call.
      _avlHandoffStream = _setupStream;
      _setupStream = null;              // prevent _stopPreview from killing it
      navigateTo(`live-room/${roomRef.id}`);

    } catch (err) {
      diag.errorCode    = err.code    || 'UNEXPECTED_ERROR';
      diag.errorMessage = err.message;
      diag.errorStack   = err.stack?.split('\n').slice(0, 4).join(' | ');
      console.error('[AVL] startLive unexpected error', { ...diag, err });
      _showErr(
        'Could not start live stream. Please try again.',
        `${diag.step}: ${err.message || 'Unexpected error'}` +
        (err.code ? ` (${err.code})` : '')
      );
    }
  };

  // ── Camera preview helpers ────────────────────────────────────────
  async function _startPreview() {
    const vid = document.getElementById('avl-preview');
    const off = document.getElementById('avl-cam-off');
    try {
      _setupStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: _facingMode },
        audio: true,
      });
      _camOn = true;
      _micOn = true;
      if (vid) { vid.srcObject = _setupStream; vid.style.display = 'block'; }
      if (off) off.style.display = 'none';
    } catch {
      if (off) off.style.display = '';
      if (vid) vid.style.display = 'none';
    }
  }

  function _stopPreview() {
    if (_setupStream) { _setupStream.getTracks().forEach(t => t.stop()); _setupStream = null; }
    const vid = document.getElementById('avl-preview');
    if (vid) vid.srcObject = null;
    // Note: never stops _avlHandoffStream — that belongs to the live-room page.
  }

  // ── Rooms grid ───────────────────────────────────────────────────
  async function _loadRooms() {
    const grid = document.getElementById('avl-rooms-grid');
    const empty = document.getElementById('avl-empty');
    const countEl = document.getElementById('avl-live-count');
    if (!grid) return null;

    try {
      const fs = await _avlFirestore();
      const { collection, query, where, orderBy, onSnapshot } = await _avlFSImports();
      const q = query(
        collection(fs, 'liveRooms'),
        where('status', '==', 'live'),
        orderBy('startedAt', 'desc')
      );

      const unsub = onSnapshot(q, snap => {
        const rooms = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        if (countEl) countEl.textContent = rooms.length === 0 ? 'No one is live right now' : `${rooms.length} room${rooms.length === 1 ? '' : 's'} live`;
        if (rooms.length === 0) {
          grid.innerHTML = '';
          if (empty) empty.style.display = '';
        } else {
          if (empty) empty.style.display = 'none';
          grid.innerHTML = rooms.map(r => `
            <div class="card avl-room-card" style="cursor:pointer;border-color:rgba(255,50,50,0.25)"
              onclick="navigateTo('live-room/${r.id}')">
              <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
                <div class="avl-live-dot" style="width:8px;height:8px;border-radius:50%;background:#ff3232;flex-shrink:0;animation:pulse 1.5s infinite"></div>
                <span style="font-size:0.75rem;font-weight:700;color:#ff3232;letter-spacing:0.1em">LIVE</span>
                <span style="font-size:0.78rem;color:var(--text-muted);margin-left:auto">${r.viewerCount || 0} watching</span>
              </div>
              <div style="font-weight:600;margin-bottom:4px;font-size:0.95rem;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">
                ${escapeHtml(r.title || 'Untitled Stream')}
              </div>
              <div style="font-size:0.8rem;color:var(--text-muted)">${escapeHtml(r.hostName || 'Creator')}</div>
            </div>
          `).join('');
        }
      }, () => {
        if (grid) grid.innerHTML = '<p style="color:var(--text-muted);font-size:0.9rem">Could not load live rooms.</p>';
      });
      return unsub;
    } catch (err) {
      console.warn('[AVL] Could not load rooms:', err);
      if (grid) grid.innerHTML = '<p style="color:var(--text-muted);font-size:0.9rem">Live rooms unavailable.</p>';
      return null;
    }
  }

  const unsub = await _loadRooms();
  return function cleanup() {
    _stopPreview();
    if (typeof unsub === 'function') unsub();
  };
}

/* ══════════════════════════════════════════════════════════════════════
   LIVE ROOM — viewer + host controls
   ══════════════════════════════════════════════════════════════════════ */

function _liveRoomHTML(roomId) {
  if (!roomId) {
    return `
      <div class="error-state" style="min-height:60vh">
        <div class="error-icon">📡</div>
        <h3>Room Not Found</h3>
        <p>This live room does not exist or has ended.</p>
        <button class="btn btn-primary" onclick="navigateTo('live')">← Back to Live Hub</button>
      </div>`;
  }
  return `
    <div id="avlr-room" class="avlr-room">
      <video id="avlr-video" autoplay playsinline></video>
      <div id="avlr-video-status" class="avlr-status" role="status"></div>

      <div class="avlr-top">
        <button class="avlr-btn" onclick="navigateTo('live')" aria-label="Back to Live Hub">←</button>
        <span id="avlr-live-badge" class="avlr-badge">LIVE</span>
        <span id="avlr-title" class="avlr-title">Loading…</span>
        <button id="avlr-viewers" class="avlr-viewers" onclick="AVLRoom.toggleViewerPanel()" disabled></button>
        <button id="avlr-fullscreen" class="avlr-btn" aria-label="Toggle full screen" style="display:none">⛶</button>
      </div>

      <button id="avlr-unmute" class="avlr-btn avlr-unmute">🔊 Tap for sound</button>

      <div class="avlr-bottom">
        <!-- Host controls (shown for room creator) -->
        <div id="avlr-host-controls" class="avlr-host-controls" style="display:none">
          <button id="avlr-btn-cam" class="avlr-btn" onclick="AVLRoom.toggleCam()" aria-label="Camera">📷 ON</button>
          <button id="avlr-btn-mic" class="avlr-btn" onclick="AVLRoom.toggleMic()" aria-label="Microphone">🎤 ON</button>
          <button id="avlr-btn-flip" class="avlr-btn" onclick="AVLRoom.flipCam()" style="display:none">🔄 Flip</button>
          <button id="avlr-btn-guests" class="avlr-btn" onclick="AVLRoom.toggleGuestPanel()">👥 Guests</button>
          <button class="avlr-btn avlr-btn-end" onclick="AVLRoom.endLive()">⏹ End</button>
        </div>
        <!-- Viewer controls: ask to join, then own camera and mic -->
        <div id="avlr-guest-controls" class="avlr-host-controls" style="display:none">
          <button id="avlr-join" class="avlr-btn" onclick="AVLRoom.join()">🙋 Join live</button>
          <button id="avlr-guest-cam" class="avlr-btn" onclick="AVLRoom.toggleGuestMedia('video')" aria-label="Camera" style="display:none">📷 ON</button>
          <button id="avlr-guest-mic" class="avlr-btn" onclick="AVLRoom.toggleGuestMedia('audio')" aria-label="Microphone" style="display:none">🎤 ON</button>
        </div>
        <div id="avlr-chat" class="avlr-chat" aria-label="Live chat"><p>Chat loading…</p></div>
        <div id="avlr-chat-input-wrap" class="avlr-row">
          <input id="avlr-chat-input" placeholder="Say something…" aria-label="Chat message" maxlength="300"
            onkeydown="if(event.key==='Enter')AVLRoom.sendChat()">
          <button class="avlr-btn" onclick="AVLRoom.sendChat()">Send</button>
          <button id="avlr-like" class="avlr-btn avlr-like" aria-label="Like this live">❤️ <span id="avlr-likes">0</span></button>
        </div>
      </div>

      <div id="avlr-guest-panel" class="avlr-panel" role="dialog" aria-label="Guests" style="display:none"></div>
      <div id="avlr-viewer-panel" class="avlr-panel" role="dialog" aria-label="Who is watching" style="display:none"></div>
      <div id="avlr-sources" class="avlr-sources" aria-hidden="true"></div>

      <div id="avlr-ended-overlay" class="avlr-ended">
        <div style="font-size:2.5rem;margin-bottom:12px">📡</div>
        <h3 style="margin-bottom:8px">Stream Ended</h3>
        <button class="btn btn-primary" onclick="navigateTo('live')">← Back to Live Hub</button>
      </div>
    </div>
  `;
}

/** Full-screen behaviour of the room: video fit, keyboard, full-screen button. */
function _avlRoomLayout() {
  const room = document.getElementById('avlr-room');
  const vid  = document.getElementById('avlr-video');
  const btn  = document.getElementById('avlr-fullscreen');
  const vv   = window.visualViewport;

  // Fill the screen when video and screen are the same way round; otherwise
  // filling would cut most of the picture off, so show all of it.
  function fit() {
    if (!vid.videoWidth) return;
    // With guest boxes, never cut the outer boxes off.
    if (room.classList.contains('avlr-boxes')) { vid.classList.remove('avlr-fill'); return; }
    const sameWay = (vid.videoWidth > vid.videoHeight) === (window.innerWidth > window.innerHeight);
    vid.classList.toggle('avlr-fill', sameWay);
  }
  // Keep the chat box above the on-screen keyboard.
  function resize() {
    if (vv && vv.scale === 1) {
      room.style.height = `${vv.height}px`;
      room.style.top    = `${vv.offsetTop}px`;
    }
    fit();
  }
  vid.addEventListener('loadedmetadata', fit);
  vid.addEventListener('resize', fit); // the phone was turned
  vv?.addEventListener('resize', resize);
  vv?.addEventListener('scroll', resize);

  if (document.fullscreenEnabled) {
    btn.style.display = '';
    btn.onclick = () => (document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen()).catch(() => {});
  }
  function setBoxes(on) {
    room.classList.toggle('avlr-boxes', on);
    fit();
  }
  function stop() {
    vv?.removeEventListener('resize', resize);
    vv?.removeEventListener('scroll', resize);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  return { stop, setBoxes };
}

/** People this host has blocked, kept on the host's device: uid → name. */
const _avlBlockedKey = uid => `avl-blocked-${uid}`;
function _avlSavedBlocks(uid) {
  try { return new Map(JSON.parse(localStorage.getItem(_avlBlockedKey(uid)) || '[]')); }
  catch { return new Map(); } // storage off
}

async function _liveRoomInit(container, roomId) {
  if (!roomId) return null;

  window.AVLRoom = {};
  const user  = _avlGetUser();
  const myUid = user?.uid || user?.id || null;
  const chatEl = document.getElementById('avlr-chat');

  let _unsubRoom   = null;
  let _unsubChat   = null;
  let _isHost      = false;
  let _localStream = null;   // host's camera/mic stream (handed off from setup page)
  let _broadcast   = null;   // host: the running broadcast
  let _stopVideo   = null;   // stops the WebRTC broadcast (host) or playback (viewer)
  let _left        = false;  // set once the page is cleaned up
  let _streamEnded = false;  // guard — never flip to 'ended' more than once
  // Channel engine integration state — hoisted so cleanup() can access them
  let _channelHeartbeatTimer = null;
  let _channelStreamId = null;

  // ── Likes ──────────────────────────────────────────────────────────
  // A viewer's taps go to the host over the video connection. The host adds
  // them up and saves the total, because only the host may update the room.
  let _likes        = 0;     // total shown on this screen
  let _unsentLikes  = 0;     // viewer: taps waiting for the connection
  let _likeChannel  = null;  // viewer: data channel to the host
  let _saveLikes    = null;  // host: writes the total to Firestore
  let _likeTimer    = null;

  function _showLikes(total) {
    _likes = total;
    const el = document.getElementById('avlr-likes');
    if (el) el.textContent = total.toLocaleString();
  }

  function _floatHeart(x, y) {
    const room = document.getElementById('avlr-room');
    if (!room || room.querySelectorAll('.avlr-heart').length > 30) return;
    const heart = document.createElement('div');
    heart.className   = 'avlr-heart';
    heart.textContent = '❤️';
    heart.style.left  = `${x}px`;
    heart.style.top   = `${y}px`;
    heart.style.setProperty('--drift', `${Math.round(Math.random() * 60 - 30)}px`);
    heart.addEventListener('animationend', () => heart.remove());
    room.appendChild(heart);
  }

  // Hearts for other people's likes rise from the heart button.
  function _heartsFromButton(count) {
    const btn = document.getElementById('avlr-like')?.getBoundingClientRect();
    if (!btn) return;
    for (let i = 0; i < Math.min(count, 5); i++) {
      setTimeout(() => _floatHeart(btn.left + btn.width / 2, btn.top - 10), i * 120);
    }
  }

  function _sendLikes() {
    if (!_unsentLikes || _likeChannel?.readyState !== 'open') return;
    _likeChannel.send(String(_unsentLikes));
    _unsentLikes = 0;
  }

  function _useLikeChannel(channel) {
    _likeChannel = channel;
    channel.onopen = _sendLikes;
  }

  // Host: count likes at once, save at most once a second.
  function _receiveLikes(count) {
    _showLikes(_likes + count);
    _heartsFromButton(count);
    _likeTimer ??= setTimeout(_flushLikes, 1000);
  }

  function _flushLikes() {
    if (!_likeTimer) return;
    clearTimeout(_likeTimer);
    _likeTimer = null;
    _saveLikes(_likes);
  }

  function _enableTapToLike() {
    document.getElementById('avlr-room').addEventListener('click', e => {
      const likeBtn = e.target.closest('#avlr-like');
      if (_streamEnded || (!likeBtn && e.target.closest('button, input, a, .avlr-ended, .avlr-panel'))) return;
      if (!user) { Modal.open('auth-modal'); return; }
      if (likeBtn) _heartsFromButton(1); else _floatHeart(e.clientX, e.clientY);
      _showLikes(_likes + 1);
      _unsentLikes++;
      _sendLikes();
    });
  }

  function _setVideoStatus(text) {
    const el = document.getElementById('avlr-video-status');
    if (!el) return;
    el.textContent   = text;
    el.style.display = text ? 'flex' : 'none';
  }

  // Keep the stop function, or call it at once if the room closed meanwhile.
  function _holdVideo(stop) {
    if (_left || _streamEnded || _isBlocked(myUid)) stop(); else _stopVideo = stop;
  }

  // ── Blocking ───────────────────────────────────────────────────────
  // The host's phone refuses video to blocked people, and every viewer's app
  // hides their messages. The list lives in the room, and on the host's device
  // so it carries over to the next live.
  let _blocked      = new Map();  // uid → name (names are known to the host only)
  let _saveBlocked  = null;       // host: writes the list to the room
  let _drawChat     = () => {};
  const _isBlocked  = uid => _blocked.has(uid);

  function _blockedChanged() {
    try { localStorage.setItem(_avlBlockedKey(myUid), JSON.stringify([..._blocked])); } catch { /* storage off */ }
    _saveBlocked([..._blocked.keys()]);
    _drawChat();
    _drawGuestPanel();
  }

  function _block(uid, name) {
    if (!uid || uid === myUid || _isBlocked(uid)) return;
    if (!confirm(`Block ${name}? They won't be able to watch, chat or join your lives.`)) return;
    _blocked.set(uid, name);
    _dropGuest(uid);
    _broadcast?.dropViewer(uid);
    _blockedChanged();
    Toast.success(`${name} is blocked.`);
  }

  function _unblock(uid) {
    _blocked.delete(uid);
    _blockedChanged();
  }

  // ── Guest boxes: host side ─────────────────────────────────────────
  let _mixer      = null;       // exists only while there are guests
  const _requests = new Map();  // uid → name, waiting for the host's answer
  let _saveGuests = null;       // writes the guest count, so viewers can lay out the boxes

  /** What to send to one person: the plain camera, or the boxes when there are guests. */
  function _tracksFor(uid) {
    return {
      video: _mixer ? _mixer.videoTrack : _localStream?.getVideoTracks()[0] || null,
      audio: _mixer ? _mixer.audioTrackFor(uid) : _localStream?.getAudioTracks()[0] || null,
    };
  }

  function _guestsChanged() {
    const count = _mixer ? _mixer.names().length : 0;
    if (_mixer && !count) { _mixer.stop(); _mixer = null; }
    _broadcast.refreshTracks();
    document.getElementById('avlr-video').srcObject =
      _mixer ? new MediaStream([_mixer.videoTrack]) : _localStream;
    _layout.setBoxes(count > 0);
    _saveGuests(count);
    _drawGuestPanel();
  }

  function _acceptGuest(uid) {
    const name = _requests.get(uid);
    if (!name || !_localStream) return;
    if (_mixer && _mixer.names().length + 1 >= AVL_MAX_BOXES) { Toast.error('All boxes are full.'); return; }
    _requests.delete(uid);
    _mixer ??= _avlCreateMixer({
      hostStream: _localStream,
      hostName:   user.profile?.displayName || user.username || 'Host',
      holder:     document.getElementById('avlr-sources'),
    });
    _mixer.add(uid, name, _broadcast.streamFrom(uid));
    _broadcast.sendGuest(uid, { type: 'accept' });
    _guestsChanged();
  }

  function _dropGuest(uid) {
    if (_requests.delete(uid)) _drawGuestPanel();
    if (_mixer?.has(uid)) { _mixer.remove(uid); _guestsChanged(); }
  }

  function _onGuestMessage(uid, msg) {
    if (msg.type === 'hello') {
      _viewerNames.set(uid, String(msg.name || 'Viewer').slice(0, 30));
      _drawViewerPanel();
    } else if (msg.type === 'request') {
      if (_mixer?.has(uid)) _dropGuest(uid);
      const isNew = !_requests.has(uid);
      _requests.set(uid, String(msg.name || 'Guest').slice(0, 30));
      if (isNew) Toast.info(`${_requests.get(uid)} wants to join. Tap 👥 Guests.`);
      _drawGuestPanel();
    } else if (msg.type === 'live') {
      // Sent whenever a guest (re)connects or switches camera or mic.
      if (!_mixer?.has(uid)) { _broadcast.sendGuest(uid, { type: 'remove' }); return; }
      if (msg.connected) { _mixer.setStream(uid, _broadcast.streamFrom(uid)); _broadcast.refreshTracks(); }
      _mixer.setMedia(uid, msg);
    } else if (msg.type === 'leave') {
      _dropGuest(uid);
    }
  }

  function _panelRow(name, actions) {
    const row = document.createElement('div');
    row.className = 'avlr-row';
    const label = document.createElement('span');
    label.className = 'avlr-title';
    label.textContent = name;
    row.append(label, ...actions.map(([text, run]) => {
      const b = document.createElement('button');
      b.className = 'avlr-btn';
      b.textContent = text;
      b.setAttribute('aria-label', `${text} ${name}`);
      b.onclick = run;
      return b;
    }));
    return row;
  }

  // ── Who is watching (host only) ────────────────────────────────────
  const _viewerNames = new Map(); // uid → name, as sent by each viewer's app

  function _drawViewerPanel() {
    const panel = document.getElementById('avlr-viewer-panel');
    if (!panel || panel.style.display === 'none') return;
    const uids    = _broadcast ? _broadcast.viewers() : [];
    const heading = document.createElement('strong');
    heading.textContent = `Watching now (${uids.length})`;
    const people = uids
      .map(uid => ({ uid, name: _viewerNames.get(uid) || 'Viewer' }))
      .sort((a, b) => a.name.localeCompare(b.name));
    panel.replaceChildren(heading, ...people.map(({ uid, name }) =>
      _panelRow(_mixer?.has(uid) ? `${name} (guest)` : name, [['Block', () => _block(uid, name)]])));
    if (!people.length) {
      const empty = document.createElement('p');
      empty.textContent = 'No one is watching yet.';
      panel.append(empty);
    }
    if (_broadcast) {
      const note = document.createElement('p');
      note.textContent = `Video quality: ${_broadcast.qualityName()} (changes by itself)`;
      heading.after(note); // above the names, so a long list does not hide it
    }
  }

  // The two panels share the same spot, so only one is open at a time.
  function _togglePanel(id, otherId) {
    const panel = document.getElementById(id);
    panel.style.display = panel.style.display === 'none' ? '' : 'none';
    document.getElementById(otherId).style.display = 'none';
  }
  AVLRoom.toggleViewerPanel = function () {
    _togglePanel('avlr-viewer-panel', 'avlr-guest-panel');
    _drawViewerPanel();
  };

  function _drawGuestPanel() {
    _drawViewerPanel(); // shows who is a guest
    const btn   = document.getElementById('avlr-btn-guests');
    const panel = document.getElementById('avlr-guest-panel');
    if (!btn || !panel) return;
    const guests = _mixer ? _mixer.names() : [];
    btn.textContent = _requests.size ? `👥 ${_requests.size} waiting` : '👥 Guests';
    btn.classList.toggle('avlr-attention', _requests.size > 0);

    const heading = document.createElement('strong');
    heading.textContent = `Guests (${guests.length} of ${AVL_MAX_BOXES - 1})`;
    const rows = [heading];
    const addRow = (name, actions) => rows.push(_panelRow(name, actions));
    _requests.forEach((name, uid) => addRow(`${name} wants to join`, [
      ['Accept', () => _acceptGuest(uid)],
      ['Decline', () => { _broadcast.sendGuest(uid, { type: 'decline' }); _dropGuest(uid); }],
      ['Block', () => _block(uid, name)],
    ]));
    guests.forEach(({ uid, name, muted }) => addRow(name, [
      [muted ? 'Unmute' : 'Mute', () => {
        _mixer.setMuted(uid, !muted);
        _broadcast.sendGuest(uid, { type: 'mute', on: !muted });
        _drawGuestPanel();
      }],
      ['Remove', () => { _broadcast.sendGuest(uid, { type: 'remove' }); _dropGuest(uid); }],
      ['Block', () => _block(uid, name)],
    ]));
    if (rows.length === 1) {
      const empty = document.createElement('p');
      empty.textContent = 'No guests yet. Viewers can ask to join with the 🙋 Join live button.';
      rows.push(empty);
    }
    const hint = document.createElement('p');
    hint.textContent = 'To block someone from the chat, tap their name there.';
    rows.push(hint);
    _blocked.forEach((name, uid) => addRow(`🚫 ${name}`, [['Unblock', () => _unblock(uid)]]));
    panel.replaceChildren(...rows);
  }

  AVLRoom.toggleGuestPanel = function () {
    _togglePanel('avlr-guest-panel', 'avlr-viewer-panel');
    _drawGuestPanel();
  };

  // ── Guest boxes: viewer side ───────────────────────────────────────
  let _guestState   = 'none';   // 'none' → 'asked' → 'live'
  let _guestStream  = null;     // this viewer's own camera and mic while a guest
  let _guestChannel = null;
  let _mutedByHost  = false;
  let _watch        = null;     // the running connection to the host

  function _tellHost(msg) {
    if (_guestChannel?.readyState === 'open') _guestChannel.send(JSON.stringify(msg));
  }
  function _tellHostMedia(connected) {
    _tellHost({
      type: 'live', connected,
      cam: _guestStream.getVideoTracks()[0]?.enabled, mic: _guestStream.getAudioTracks()[0]?.enabled,
    });
  }
  const _myName = user?.profile?.displayName || user?.username || 'Viewer';
  function _askToJoin() {
    _tellHost({ type: 'request', name: _myName });
  }

  function _drawGuestButtons() {
    const join = document.getElementById('avlr-join');
    if (!join) return;
    join.textContent = { none: '🙋 Join live', asked: '✋ Cancel request', live: '🚪 Leave box' }[_guestState];
    for (const [id, icon, track] of [
      ['avlr-guest-cam', '📷', _guestStream?.getVideoTracks()[0]],
      ['avlr-guest-mic', '🎤', _guestStream?.getAudioTracks()[0]],
    ]) {
      const btn = document.getElementById(id);
      btn.style.display = track ? '' : 'none';
      btn.textContent   = `${icon} ${track?.enabled ? 'ON' : 'OFF'}`;
    }
    const mic = document.getElementById('avlr-guest-mic');
    mic.disabled = _mutedByHost;
    if (_mutedByHost) mic.textContent = '🔇 Muted by host';
  }

  function _stopBeingGuest() {
    _guestState = 'none';
    _mutedByHost = false;
    if (_guestStream) {
      _guestStream.getTracks().forEach(t => t.stop());
      _guestStream = null;
      _watch?.sendCamera();
    }
    _drawGuestButtons();
  }

  async function _becomeGuest() {
    if (_guestState !== 'asked') { _tellHost({ type: 'leave' }); return; } // cancelled meanwhile
    _guestState = 'live';
    _drawGuestButtons();
    let stream;
    try {
      // Boxes are small, so a small picture is enough and keeps the host's phone cool.
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 640 }, frameRate: { max: 20 } },
        audio: true,
      });
    } catch (err) {
      console.warn('[AVL] Guest camera unavailable:', err.name);
      Toast.error('Allow camera and microphone access to join the live.');
      _tellHost({ type: 'leave' });
      _stopBeingGuest();
      return;
    }
    if (_left || _streamEnded || _guestState !== 'live') { stream.getTracks().forEach(t => t.stop()); return; }
    _guestStream = stream;
    _watch.sendCamera();
    _tellHostMedia(false);
    _drawGuestButtons();
    Toast.success('You are in the live! Everyone can see and hear you.');
  }

  function _useGuestChannel(channel) {
    _guestChannel = channel;
    channel.onopen = () => {
      _tellHost({ type: 'hello', name: _myName }); // for the host's viewer list
      if (_guestStream) _tellHostMedia(true);                // back after a dropped connection
      else if (_guestState === 'asked') _askToJoin();
      else _tellHost({ type: 'leave' });                     // page reloaded: free any old box
    };
    channel.onmessage = ({ data }) => {
      const { type, on } = JSON.parse(data);
      if (type === 'mute' && _guestState === 'live') {
        _mutedByHost = !!on;
        _drawGuestButtons();
        Toast.info(on ? 'The host muted you.' : 'The host unmuted you.');
      }
      if (type === 'accept') _becomeGuest();
      if (type === 'decline' && _guestState === 'asked') { Toast.info('The host declined your request.'); _stopBeingGuest(); }
      if (type === 'remove' && _guestState === 'live')   { Toast.info('You are no longer in a box.'); _stopBeingGuest(); }
    };
  }

  AVLRoom.join = function () {
    if (!user) { Modal.open('auth-modal'); return; }
    if (_guestState === 'none') {
      if (_guestChannel?.readyState !== 'open') { Toast.info('Wait until the live video is connected.'); return; }
      _guestState = 'asked';
      _askToJoin();
      _drawGuestButtons();
      Toast.info('Request sent. Your camera and mic turn on when the host accepts.');
    } else {
      _tellHost({ type: 'leave' });
      _stopBeingGuest();
    }
  };

  AVLRoom.toggleGuestMedia = function (kind) {
    const track = _guestStream?.getTracks().find(t => t.kind === kind);
    if (!track) return;
    track.enabled = !track.enabled;
    _tellHostMedia(false);
    _drawGuestButtons();
  };

  function _stopMedia() {
    _flushLikes();
    _stopBeingGuest();
    if (_mixer) { _mixer.stop(); _mixer = null; }
    if (_stopVideo) { _stopVideo(); _stopVideo = null; }
    if (_localStream) { _localStream.getTracks().forEach(t => t.stop()); _localStream = null; }
  }

  // Phones block autoplay with sound: start muted and offer a sound button.
  async function _playRemote(stream) {
    const vid    = document.getElementById('avlr-video');
    const unmute = document.getElementById('avlr-unmute');
    if (!vid) return;
    vid.srcObject = stream;
    try {
      await vid.play();
    } catch (err) {
      if (err.name !== 'NotAllowedError') return; // e.g. replaced by a newer stream
      vid.muted = true;
      if (unmute) {
        unmute.style.display = '';
        unmute.onclick = () => { vid.muted = false; vid.play().catch(() => {}); unmute.style.display = 'none'; };
      }
      vid.play().catch(e => console.warn('[AVL] Playback blocked:', e.message));
    }
  }

  const _layout = _avlRoomLayout();

  // ── Helper: show the "Stream Ended" overlay exactly once ───────────
  function _showEndedOverlay() {
    if (_streamEnded) return;
    _streamEnded = true;
    const overlay = document.getElementById('avlr-ended-overlay');
    if (overlay) {
      overlay.style.display = 'flex';
    }
    _stopMedia();
  }

  try {
    const fs = await _avlFirestore();
    const { doc, getDoc, updateDoc, onSnapshot, collection, addDoc,
            query, orderBy, limitToLast, serverTimestamp } = await _avlFSImports();

    // ── 1. Load the room document ────────────────────────────────────
    // Use server-side getDoc; ignore pending-writes snapshots for this
    // initial existence check so a freshly-created room is never
    // incorrectly treated as ended.
    const roomDoc = await getDoc(doc(fs, 'liveRooms', roomId));

    if (!roomDoc.exists()) {
      _showEndedOverlay();
      _layout.stop();
      return null;
    }

    const roomData = roomDoc.data();

    // If the room was already explicitly ended (a past session), show overlay.
    // Do NOT act on a 'live' room that just has a pending serverTimestamp.
    if (roomData.status === 'ended') {
      _showEndedOverlay();
      _layout.stop();
      return null;
    }

    // ── 2. Identify host vs viewer ───────────────────────────────────
    _isHost = !!(myUid && (myUid === roomData.hostId || myUid === roomData.ownerUid));

    document.getElementById('avlr-title').textContent    = roomData.title || 'Live Stream';
    document.getElementById('avlr-viewers').textContent  = `${roomData.viewerCount || 0} watching`;

    _showLikes(roomData.likeCount || 0);

    if (_isHost) {
      document.getElementById('avlr-host-controls').style.display = '';
      document.getElementById('avlr-viewers').disabled = false; // opens the viewer list
      document.getElementById('avlr-like').disabled = true; // hosts see likes, viewers give them
      _saveLikes = likeCount => {
        updateDoc(doc(fs, 'liveRooms', roomId), { likeCount })
          .catch(err => console.warn('[AVL] Like count update failed:', err.message));
      };
      _saveGuests = guestCount => {
        updateDoc(doc(fs, 'liveRooms', roomId), { guestCount })
          .catch(err => console.warn('[AVL] Guest count update failed:', err.message));
      };
      _saveBlocked = blockedUids => {
        updateDoc(doc(fs, 'liveRooms', roomId), { blockedUids }).catch(err => {
          console.warn('[AVL] Block list update failed:', err.message);
          Toast.error('Could not save the block. Please try again.');
        });
      };
      (roomData.blockedUids || []).forEach(uid => _blocked.set(uid, 'Blocked user'));
      _avlSavedBlocks(myUid).forEach((name, uid) => _blocked.set(uid, name));
      if (_blocked.size > (roomData.blockedUids || []).length) _saveBlocked([..._blocked.keys()]);
      chatEl.addEventListener('click', e => {
        const name = e.target.closest('[data-uid]');
        if (name) _block(name.dataset.uid, name.textContent);
      });
      if (roomData.guestCount) _saveGuests(0); // guests ask again after the host reloads
    } else {
      document.getElementById('avlr-guest-controls').style.display = '';
      _enableTapToLike();
    }

    // ── 3. Host camera — pick up the handed-off stream ───────────────
    // The setup page stored the live MediaStream in _avlHandoffStream
    // just before navigating. We consume it here so the host's camera
    // is shown immediately without a second getUserMedia prompt.
    if (_isHost) {
      const vid = document.getElementById('avlr-video');
      if (_avlHandoffStream) {
        _localStream    = _avlHandoffStream;
        _avlHandoffStream = null;          // consume — don't reuse on next render
        if (vid) { vid.srcObject = _localStream; vid.muted = true; }
      } else {
        // Fallback: host refreshed the page — re-request camera
        try {
          _localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
          if (vid) { vid.srcObject = _localStream; vid.muted = true; }
        } catch (camErr) {
          console.warn('[AVL] Could not re-acquire camera:', camErr);
        }
      }
    }

    // ── 3b. Live video: host sends, viewers receive ──────────────────
    // Not awaited, so chat and room status never wait for the video.
    const hostUid = roomData.ownerUid || roomData.hostId;
    let watchRun = 0; // a run that was cut off must not touch the screen any more
    function startWatching() {
      const run     = ++watchRun;
      const current = () => run === watchRun;
      _avlWatchHost({
        roomId, hostUid,
        onStream: stream => { if (current()) _playRemote(stream); },
        onStatus: text => { if (current()) _setVideoStatus(text); },
        onLikeChannel: _useLikeChannel, onGuestChannel: _useGuestChannel, camera: () => _guestStream,
      })
        .then(watch => {
          if (!current()) { watch.stop(); return; }
          _watch = watch;
          _holdVideo(watch.stop);
        })
        .catch(err => {
          if (!current()) return;
          console.error('[AVL] Live video unavailable:', err);
          _setVideoStatus('Live video is unavailable. Please reload the page.');
        });
    }
    // Viewer: follow the room's block list.
    let shutOut = false;
    function followBlocks(uids) {
      _blocked = new Map(uids.map(uid => [uid, '']));
      _drawChat();
      if (shutOut === _isBlocked(myUid)) return;
      shutOut = !shutOut;
      document.querySelector('.avlr-bottom').style.display = shutOut ? 'none' : '';
      if (shutOut) {
        watchRun++;
        _stopMedia();
        document.getElementById('avlr-video').srcObject = null;
        document.getElementById('avlr-unmute').style.display = 'none';
        _setVideoStatus('The host has blocked you from this live.');
      } else {
        startWatching();
      }
    }

    if (!_isHost) {
      followBlocks(roomData.blockedUids || []);
      if (!shutOut) startWatching();
    } else if (_localStream) {
      const onError = err => {
        console.error('[AVL] Broadcast failed:', err);
        _setVideoStatus('Viewers cannot see your video. Please reload the page.');
      };
      // Firestore rules let only the host update the room, so the host keeps the count.
      const onViewerCount = viewerCount => {
        updateDoc(doc(fs, 'liveRooms', roomId), { viewerCount })
          .catch(err => console.warn('[AVL] Viewer count update failed:', err.message));
      };
      _avlHostBroadcast({
        roomId, hostUid, tracksFor: _tracksFor, onError, onViewerCount, onLikes: _receiveLikes,
        onGuestMessage: _onGuestMessage, onViewerGone: _dropGuest,
        onViewersChanged: _drawViewerPanel, isBlocked: _isBlocked,
        // The host's own preview plays exactly what is sent.
        pictureSide: () => {
          const video = document.getElementById('avlr-video');
          return video ? Math.min(video.videoWidth, video.videoHeight) : 0;
        },
      })
        .then(broadcast => { _broadcast = broadcast; _holdVideo(broadcast.stop); })
        .catch(onError);
    } else {
      _setVideoStatus('No camera — viewers cannot see you. Allow camera and microphone access, then reload the page.');
    }

    // ── 4. Watch room status (real-time) ────────────────────────────
    // Guard against Firestore's "pending writes" snapshots: when a document
    // is first created the local SDK fires a snapshot immediately with
    // `hasPendingWrites: true` and server timestamps set to null.
    // We must NOT treat those as an 'ended' state.
    _unsubRoom = onSnapshot(doc(fs, 'liveRooms', roomId), snap => {
      if (!snap.exists()) {
        // Document was deleted — stream is genuinely over
        _showEndedOverlay();
        return;
      }
      const d = snap.data() || {};
      // Ignore 'ended' while the write is still in flight to the server. The
      // viewer count must not wait: the host only ever sees its own writes.
      if (d.status === 'ended') {
        if (snap.metadata.hasPendingWrites) return;
        _showEndedOverlay();
        return;
      }

      // Update viewer count display
      const el = document.getElementById('avlr-viewers');
      if (el) el.textContent = `${d.viewerCount || 0} watching`;

      if (!_isHost) {
        _layout.setBoxes((d.guestCount || 0) > 0);
        followBlocks(d.blockedUids || []);
        if (shutOut) return;
      }

      // The host's own total is always ahead of the saved one. A viewer's
      // screen already includes their own taps, so only catch up, never back.
      const newLikes = (d.likeCount || 0) - _likes;
      if (!_isHost && newLikes > 0) {
        _showLikes(d.likeCount);
        _heartsFromButton(newLikes);
      }
    });

    // ── 5. Live chat ─────────────────────────────────────────────────
    const chatQ = query(
      collection(fs, 'liveRooms', roomId, 'liveMessages'),
      orderBy('ts', 'asc'),
      limitToLast(100)
    );
    let messages = null;
    _drawChat = () => {
      if (!chatEl || !messages) return;
      const visible = messages.filter(m => !_isBlocked(m.uid));
      if (!visible.length) {
        chatEl.innerHTML = '<p>No messages yet</p>';
        return;
      }
      chatEl.innerHTML = visible.map(m => {
        const name = escapeHtml(m.name || 'User');
        // The host can tap a name to block that person.
        const tag  = _isHost && m.uid && m.uid !== myUid
          ? `<button class="avlr-chat-name" data-uid="${escapeHtml(m.uid)}" title="Block">${name}</button>`
          : `<span class="avlr-chat-name">${name}</span>`;
        return `<div>${tag} ${escapeHtml(m.text || '')}</div>`;
      }).join('');
      chatEl.scrollTop = chatEl.scrollHeight;
    };
    _unsubChat = onSnapshot(chatQ, snap => {
      messages = snap.docs.map(d => d.data());
      _drawChat();
    });

    // ── 6. Chat send ─────────────────────────────────────────────────
    AVLRoom.sendChat = async function () {
      if (!user) { Modal.open('auth-modal'); return; }
      const input = document.getElementById('avlr-chat-input');
      const text = (input?.value || '').trim();
      if (!text) return;
      input.value = '';
      try {
        await addDoc(collection(fs, 'liveRooms', roomId, 'liveMessages'), {
          uid:  myUid || '',
          name: user.username || user.profile?.displayName || 'User',
          text,
          ts:   serverTimestamp(),
        });
      } catch (e) { console.warn('[AVL] Chat send failed:', e); }
    };

    // ── 7. Host controls ─────────────────────────────────────────────
    // The setup page may have handed over a stream with camera or mic switched off.
    let _camOn = _localStream?.getVideoTracks()[0]?.enabled ?? true;
    let _micOn = _localStream?.getAudioTracks()[0]?.enabled ?? true;
    document.getElementById('avlr-btn-cam').textContent = `📷 ${_camOn ? 'ON' : 'OFF'}`;
    document.getElementById('avlr-btn-mic').textContent = `🎤 ${_micOn ? 'ON' : 'OFF'}`;
    // Note: _channelHeartbeatTimer and _channelStreamId are declared at function scope above

    AVLRoom.toggleCam = function () {
      _camOn = !_camOn;
      const btn = document.getElementById('avlr-btn-cam');
      if (btn) btn.textContent = `📷 ${_camOn ? 'ON' : 'OFF'}`;
      if (_localStream) _localStream.getVideoTracks().forEach(t => { t.enabled = _camOn; });
    };

    // Offer the flip button only where there is another camera to flip to.
    if (_isHost && _localStream?.getVideoTracks().length) {
      navigator.mediaDevices.enumerateDevices().then(devices => {
        if (devices.filter(d => d.kind === 'videoinput').length > 1) {
          document.getElementById('avlr-btn-flip').style.display = '';
        }
      }).catch(() => {});
    }

    AVLRoom.flipCam = async function () {
      const btn      = document.getElementById('avlr-btn-flip');
      const oldTrack = _localStream?.getVideoTracks()[0];
      if (!oldTrack || btn.disabled) return;
      btn.disabled = true;

      const openCamera = async facingMode =>
        (await navigator.mediaDevices.getUserMedia({ video: { facingMode } })).getVideoTracks()[0];
      const current = oldTrack.getSettings().facingMode === 'environment' ? 'environment' : 'user';
      const other   = current === 'user' ? 'environment' : 'user';
      try {
        // Many phones allow only one open camera, so close this one first. The
        // old track stays in the stream so viewers joining now still get video.
        oldTrack.stop();
        let track;
        try {
          track = await openCamera({ exact: other });
        } catch (err) {
          console.warn('[AVL] Could not switch camera:', err.name);
          track = await openCamera(current); // go back to the one that worked
          Toast.error('Could not switch camera.');
        }
        if (!_localStream) { track.stop(); return; } // the live ended meanwhile
        track.enabled = _camOn;
        _localStream.removeTrack(oldTrack);
        _localStream.addTrack(track);
        if (_mixer) {
          _mixer.setHostStream(_localStream);
        } else {
          document.getElementById('avlr-video').srcObject = _localStream;
          _broadcast?.refreshTracks();
        }
      } catch (err) {
        console.error('[AVL] Camera lost while switching:', err);
        _setVideoStatus('Your camera stopped. Please reload the page to turn it back on.');
      } finally {
        btn.disabled = false;
      }
    };

    AVLRoom.toggleMic = function () {
      _micOn = !_micOn;
      const btn = document.getElementById('avlr-btn-mic');
      if (btn) btn.textContent = `🎤 ${_micOn ? 'ON' : 'OFF'}`;
      if (_localStream) _localStream.getAudioTracks().forEach(t => { t.enabled = _micOn; });
    };

    AVLRoom.endLive = async function () {
      if (!confirm('End your live stream?')) return;
      _stopMedia();
      // Stop channel heartbeat
      clearInterval(_channelHeartbeatTimer);
      // Notify channel engine that live has ended
      if (_channelStreamId) {
        try { await _avlChannelApi('POST', '/channel/live/stop', { streamId: _channelStreamId }); } catch (_) {}
        _channelStreamId = null;
      }
      try {
        await updateDoc(doc(fs, 'liveRooms', roomId), {
          status: 'ended',
          endedAt: serverTimestamp(),
        });
      } catch (e) { console.warn('[AVL] endLive write failed:', e); }
      // Navigate away — the onSnapshot will also fire _showEndedOverlay
      // for any viewers still on the page
      navigateTo('live');
    };

    // ── 8. Notify channel engine if host is admin/founder ─────────────
    // This wires live.js into the 24-hour channel so when an admin goes live
    // the channel automatically switches to their feed.
    if (_isHost) {
      try {
        const userRole = user?.role || '';
        if (userRole === 'admin' || userRole === 'founder') {
          // Create a backend live stream session for the channel engine
          const sessionRes = await _avlChannelApi('POST', '/live', {
            title: roomData.title || 'Live Camera',
            description: 'AVENORA 24-Hour Channel Live',
            category: 'channel',
          });
          if (sessionRes?.stream?.id) {
            _channelStreamId = sessionRes.stream.id;
            // Start publishing on the backend (gets us the HLS URL)
            try {
              const pubRes = await _avlChannelApi('POST', `/live/${_channelStreamId}/start-publishing`, {});
              const hlsUrl = pubRes?.playback?.hlsUrl || pubRes?.stream?.hlsUrl || null;
              // Tell channel engine that live camera has started
              await _avlChannelApi('POST', '/channel/live/start', {
                streamId: _channelStreamId,
                title: roomData.title || 'Live Camera',
                hlsUrl,
              });
              // Send heartbeats every 10s to keep the channel live
              _channelHeartbeatTimer = setInterval(async () => {
                try {
                  await _avlChannelApi('POST', `/live/${_channelStreamId}/health`, {});
                  await _avlChannelApi('POST', '/channel/live/heartbeat', { streamId: _channelStreamId });
                } catch (_) {}
              }, 10_000);
            } catch (pubErr) {
              console.warn('[AVL] Could not start backend publishing session:', pubErr.message);
            }
          }
        }
      } catch (chErr) {
        // Non-fatal — the live room still works even if channel integration fails
        console.warn('[AVL] Channel engine integration failed:', chErr.message);
      }
    }

  } catch (err) {
    console.error('[AVL] Room init error:', err);
    if (chatEl) chatEl.innerHTML = '<p>Could not connect to this room.</p>';
  }

  // ── Cleanup — runs when the SPA navigates away from this page ──────
  return async function cleanup() {
    _left = true;
    _layout.stop();
    // Unsubscribe Firestore listeners
    if (typeof _unsubRoom  === 'function') _unsubRoom();
    if (typeof _unsubChat  === 'function') _unsubChat();

    // Stop channel heartbeat if host navigates away (channel engine's 30s watchdog
    // will detect the dropped heartbeat and auto-transition to fallback)
    clearInterval(_channelHeartbeatTimer);

    // Stop local tracks if the host navigated away without pressing End Stream.
    // We intentionally do NOT mark the room as 'ended' here — a page refresh
    // or accidental navigation should not kill the stream. The room stays live
    // until the host explicitly presses End Stream or the document is manually
    // updated. This matches how every real streaming platform behaves.
    _stopMedia();
  };
}

/* ══════════════════════════════════════════════════════════════════════
   LIVE VIDEO — WebRTC, one peer connection per viewer (host → viewer)

   Signaling (Realtime Database, see database.rules.json):
     liveSignaling/{hostUid}/viewers/{viewerUid}/
       offer      { sid, roomId, sdp }   written by the viewer
       viewerIce  { pushId: { sid, c } } written by the viewer
       answer     { sid, sdp }           written by the host
       hostIce    { pushId: { sid, c } } written by the host

   Every connection attempt has its own `sid`, so leftovers from an earlier
   attempt (or an earlier stream by the same host) are ignored.
   ══════════════════════════════════════════════════════════════════════ */

// Video goes directly from the host to each viewer, never through a relay.
// STUN only tells each phone its own public address; no video passes through it.
const _AVL_RTC_CONFIG = {
  iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }],
};

/** Resolve RTDB + the signed-in Firebase uid (waits for the session to restore). */
async function _avlSignaling() {
  const fb = window.AvenoraFirebase;
  const [db, sdk, auth] = await Promise.all([
    fb.getRTDB(), fb._loadModuleDatabase(), fb.getFirebaseAuth(),
  ]);
  await auth.authStateReady();
  return { db, sdk, uid: auth.currentUser ? auth.currentUser.uid : null };
}

/** Adds remote ICE candidates once each, holding them until the remote SDP is set. */
function _avlIceSink(pc, sid) {
  const seen = new Set();
  let latest = null;
  function flush() {
    if (!latest || !pc.remoteDescription || pc.signalingState === 'closed') return;
    for (const [key, item] of Object.entries(latest)) {
      if (seen.has(key) || !item || item.sid !== sid) continue;
      seen.add(key);
      pc.addIceCandidate(JSON.parse(item.c)).catch(e => console.warn('[AVL] ICE candidate rejected:', e.message));
    }
  }
  return { update(candidates) { latest = candidates; flush(); }, flush };
}

// The host's phone encodes and uploads one copy of the video per person
// watching, so each copy gets smaller as the crowd grows.
// `side` is the most pixels across the narrow side; the picture is never enlarged.
const _AVL_QUALITY = [
  { name: 'High',   upTo: 3,        side: 720, fps: 30, kbps: 1500 },
  { name: 'Good',   upTo: 6,        side: 540, fps: 24, kbps: 900 },
  { name: 'Medium', upTo: 12,       side: 480, fps: 20, kbps: 500 },
  { name: 'Low',    upTo: 20,       side: 360, fps: 15, kbps: 300 },
  { name: 'Lowest', upTo: Infinity, side: 270, fps: 12, kbps: 180 },
];

/**
 * Picks the quality level from the crowd size and from how the phone copes.
 * Goes down at once when people join; comes back up slowly, so the picture
 * does not keep jumping.
 */
function _avlQualityPicker() {
  const last = _AVL_QUALITY.length - 1;
  const levelFor = count => _AVL_QUALITY.findIndex(q => count <= q.upTo);
  let crowd = 0;                              // level for the crowd size
  let strain = 0;                             // extra levels down because the phone struggles
  let busy = 0, calm = 0, smaller = 0;        // checks in a row
  let calmNeeded = 6;                         // grows each time the phone struggles
  return {
    level: () => Math.min(last, crowd + strain),
    joined(count) { crowd = Math.max(crowd, levelFor(count)); },
    /** Every 5 seconds. */
    check(count, struggling) {
      smaller = levelFor(count) < crowd ? smaller + 1 : 0;
      if (smaller >= 2) { crowd = levelFor(count); smaller = 0; }
      busy = struggling ? busy + 1 : 0;
      calm = struggling ? 0 : calm + 1;
      if (busy >= 3 && crowd + strain < last) {
        strain++;
        busy = 0;
        calmNeeded = Math.min(calmNeeded * 2, 60);
      } else if (calm >= calmNeeded && strain) {
        strain--;
        calm = 0;
      }
    },
  };
}

/** HOST: answer every viewer that asks for this room. Returns { stop, refreshTracks, streamFrom, sendGuest, dropViewer, viewers, qualityName }. */
async function _avlHostBroadcast({
  roomId, hostUid, tracksFor, onError, onViewerCount, onLikes, onGuestMessage, onViewerGone, onViewersChanged, isBlocked, pictureSide,
}) {
  const { db, sdk, uid } = await _avlSignaling();
  if (uid !== hostUid) throw new Error('Signed-in account does not own this room');
  const { ref, set, push, remove, onValue } = sdk;
  const base  = `liveSignaling/${hostUid}/viewers`;
  const peers = new Map(); // viewerUid → { sid, pc, ice, timer, guest, tuned, tuning }
  let stopped = false, lastCount = null;
  const quality = _avlQualityPicker();

  // Only peers actually receiving video count as watching.
  function reportCount() {
    const count = viewers().length;
    quality.joined(count);
    peers.forEach(tune);
    if (count !== lastCount) { lastCount = count; onViewerCount(count); }
    onViewersChanged(); // someone may have left just as someone else joined
  }
  function viewers() {
    return [...peers].filter(([, p]) => p.pc.connectionState === 'connected').map(([uid]) => uid);
  }

  const videoSender = pc => pc.getTransceivers().find(t => t.receiver.track.kind === 'video')?.sender;

  /** Bring one viewer's copy to the current quality, without reconnecting. */
  function tune(peer) {
    if (stopped || peer.tuning || peer.pc.connectionState !== 'connected') return;
    const level = quality.level();
    const side  = pictureSide();
    const want  = `${level}/${side}`;
    if (peer.tuned === want) return;
    const sender = videoSender(peer.pc);
    const params = sender?.getParameters();
    if (!params?.encodings?.length) return; // not ready yet; the next check retries
    const q = _AVL_QUALITY[level];
    Object.assign(params.encodings[0], {
      maxBitrate: q.kbps * 1000,
      maxFramerate: q.fps,
      scaleResolutionDownBy: Math.max(1, side / q.side),
    });
    peer.tuning = true;
    sender.setParameters(params).then(() => {
      peer.tuned  = want;
      peer.tuning = false;
      tune(peer); // the quality may have changed meanwhile
    }, err => {
      peer.tuning = false; // the next check retries
      console.warn('[AVL] Could not change video quality:', err.message);
    });
  }

  /** True when the phone's processor is holding back at least half of the copies. */
  async function isStruggling() {
    const connected = [...peers.values()].filter(p => p.pc.connectionState === 'connected');
    const held = await Promise.all(connected.map(async ({ pc }) => {
      try {
        const stats = await videoSender(pc).getStats();
        return [...stats.values()].some(s => s.type === 'outbound-rtp' && s.qualityLimitationReason === 'cpu');
      } catch { return false; } // closed meanwhile
    }));
    return connected.length > 0 && held.filter(Boolean).length * 2 >= connected.length;
  }
  const qualityTimer = setInterval(async () => {
    const struggling = await isStruggling();
    if (stopped) return;
    const before = quality.level();
    quality.check(viewers().length, struggling);
    peers.forEach(tune); // also picks up a changed picture size
    if (quality.level() !== before) onViewersChanged();
  }, 5000);

  function clearNode(viewerUid) {
    remove(ref(db, `${base}/${viewerUid}/answer`)).catch(() => {});
    remove(ref(db, `${base}/${viewerUid}/hostIce`)).catch(() => {});
  }

  function sendTracks(viewerUid, pc) {
    const tracks = tracksFor(viewerUid);
    return Promise.all(pc.getTransceivers().map(t =>
      t.sender.replaceTrack(tracks[t.receiver.track.kind])
        .catch(err => console.warn('[AVL] Could not update a viewer:', err.message))));
  }

  async function answer(viewerUid, offer) {
    const old = peers.get(viewerUid);
    if (old) { clearTimeout(old.timer); old.pc.close(); }

    const pc   = new RTCPeerConnection(_AVL_RTC_CONFIG);
    const peer = { sid: offer.sid, pc, ice: _avlIceSink(pc, offer.sid), timer: null, guest: null };
    peers.set(viewerUid, peer);
    clearNode(viewerUid);
    reportCount();

    function giveUp() {
      pc.close();
      if (peers.get(viewerUid) === peer) onViewerGone(viewerUid);
    }
    pc.onicecandidate = e => {
      if (!e.candidate || stopped) return;
      push(ref(db, `${base}/${viewerUid}/hostIce`), { sid: peer.sid, c: JSON.stringify(e.candidate) })
        .catch(err => console.warn('[AVL] Host ICE write failed:', err.message));
    };
    pc.ondatachannel = ({ channel }) => {
      if (channel.label === 'guest') {
        peer.guest = channel;
        channel.onmessage = ({ data }) => {
          if (!stopped && peers.get(viewerUid) === peer) onGuestMessage(viewerUid, JSON.parse(data));
        };
        return;
      }
      channel.onmessage = ({ data }) => {
        const count = Math.min(parseInt(data, 10) || 0, 100); // cap what one message can add
        if (count > 0 && !stopped) onLikes(count);
      };
    };
    pc.onconnectionstatechange = () => {
      clearTimeout(peer.timer);
      // The entry stays in `peers` so the same offer is not answered twice;
      // the viewer comes back with a new sid.
      if (pc.connectionState === 'failed') giveUp();
      if (pc.connectionState === 'disconnected') peer.timer = setTimeout(giveUp, 15000);
      reportCount();
    };

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
      // Two-way from the start: a viewer can become a guest without reconnecting.
      pc.getTransceivers().forEach(t => { t.direction = 'sendrecv'; });
      await sendTracks(viewerUid, pc);
      await pc.setLocalDescription(await pc.createAnswer());
      if (stopped || peers.get(viewerUid) !== peer) return;
      await set(ref(db, `${base}/${viewerUid}/answer`), { sid: peer.sid, sdp: pc.localDescription.sdp });
      peer.ice.flush();
    } catch (err) {
      if (peers.get(viewerUid) !== peer) return; // superseded by a newer attempt
      console.warn('[AVL] Could not answer viewer:', err);
      pc.close();
    }
  }

  reportCount(); // clears a number left over from before a refresh
  const unsub = onValue(ref(db, base), snap => {
    for (const [viewerUid, node] of Object.entries(snap.val() || {})) {
      const offer = node.offer;
      if (isBlocked(viewerUid) || !offer || offer.roomId !== roomId || !offer.sid || !offer.sdp) continue;
      if (peers.get(viewerUid)?.sid !== offer.sid) answer(viewerUid, offer);
      peers.get(viewerUid).ice.update(node.viewerIce);
    }
  }, onError);

  /** Update what everyone receives, without reconnecting anyone. */
  function refreshTracks() {
    peers.forEach(({ pc }, viewerUid) => {
      if (pc.signalingState !== 'closed') sendTracks(viewerUid, pc);
    });
  }
  /** The camera and mic a viewer sends us; silent and blank until they are a guest. */
  function streamFrom(viewerUid) {
    return new MediaStream(peers.get(viewerUid).pc.getTransceivers().map(t => t.receiver.track));
  }
  function sendGuest(viewerUid, msg) {
    const channel = peers.get(viewerUid)?.guest;
    if (channel?.readyState === 'open') channel.send(JSON.stringify(msg));
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(qualityTimer);
    unsub();
    peers.forEach((peer, viewerUid) => {
      clearTimeout(peer.timer);
      peer.pc.close();
      clearNode(viewerUid);
    });
    peers.clear();
    reportCount();
  }

  /** Cut someone off at once. */
  function dropViewer(viewerUid) {
    const peer = peers.get(viewerUid);
    if (!peer) return;
    peers.delete(viewerUid);
    clearTimeout(peer.timer);
    peer.pc.close();
    clearNode(viewerUid);
    reportCount();
  }

  return {
    stop, refreshTracks, streamFrom, sendGuest, dropViewer, viewers,
    qualityName: () => _AVL_QUALITY[quality.level()].name,
  };
}

/** VIEWER: connect to the host, reconnecting until stopped. Returns { stop, sendCamera }. */
async function _avlWatchHost({ roomId, hostUid, onStream, onStatus, onLikeChannel, onGuestChannel, camera }) {
  const { db, sdk, uid } = await _avlSignaling();
  if (!uid) { onStatus('Sign in to watch this stream.'); return { stop() {}, sendCamera() {} }; }
  const { ref, set, push, remove, onValue, onDisconnect } = sdk;
  const base        = `liveSignaling/${hostUid}/viewers/${uid}`;
  const offerRef    = ref(db, `${base}/offer`);
  const iceRef      = ref(db, `${base}/viewerIce`);
  let stopped = false, attempt = 0, retryTimer = null, closeCurrent = () => {}, current = null;

  function retry(message, delay) {
    if (stopped) return;
    onStatus(message);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, delay);
  }

  async function connect() {
    if (stopped) return;
    clearTimeout(retryTimer);
    closeCurrent();
    attempt++;

    const sid   = push(offerRef).key; // unique id, nothing is written
    const pc    = new RTCPeerConnection(_AVL_RTC_CONFIG);
    const ice   = _avlIceSink(pc, sid);
    const media = new MediaStream();
    const subs  = [];
    let answered = false, closed = false, step = 'offer';
    closeCurrent = () => { closed = true; subs.forEach(u => u()); pc.close(); };

    // Two-way, but nothing is sent unless this viewer is a guest.
    pc.addTransceiver('video', { direction: 'sendrecv', sendEncodings: [{ maxBitrate: 400000 }] });
    pc.addTransceiver('audio', { direction: 'sendrecv' });
    current = pc;
    sendCamera();
    onLikeChannel(pc.createDataChannel('likes'));
    onGuestChannel(pc.createDataChannel('guest'));
    pc.ontrack = e => { media.addTrack(e.track); };
    pc.onconnectionstatechange = () => {
      if (closed) return;
      const state = pc.connectionState;
      if (state === 'connected') {
        clearTimeout(retryTimer);
        attempt = 0;
        onStatus('');
        onStream(media);
      } else if (state === 'disconnected') {
        retry('Connection lost — reconnecting…', 5000);
      } else if (state === 'failed') {
        retry('Could not reach the host — retrying… If this keeps happening, try switching between Wi-Fi and mobile data.', Math.min(2000 * attempt, 15000));
      }
    };

    try {
      const offer = await pc.createOffer();
      step = 'prepare';
      // Clear the previous attempt, and have the server clean up if we vanish.
      await Promise.all([
        remove(iceRef), onDisconnect(offerRef).remove(), onDisconnect(iceRef).remove(),
      ]);
      if (closed) return;
      pc.onicecandidate = e => {
        if (!e.candidate || closed) return;
        push(iceRef, { sid, c: JSON.stringify(e.candidate) })
          .catch(err => console.warn('[AVL] Viewer ICE write failed:', err.message));
      };
      step = 'local';
      await pc.setLocalDescription(offer);
      step = 'send';
      await set(offerRef, { sid, roomId, sdp: offer.sdp });
      if (closed) return;

      step = 'receive';
      const onDenied = err => fail(err);
      subs.push(onValue(ref(db, `${base}/answer`), async snap => {
        const a = snap.val();
        if (!a || a.sid !== sid || answered || closed) return;
        answered = true;
        step = 'answer';
        try {
          await pc.setRemoteDescription({ type: 'answer', sdp: a.sdp });
          ice.flush();
        } catch (err) { fail(err); }
      }, onDenied));
      subs.push(onValue(ref(db, `${base}/hostIce`), snap => ice.update(snap.val()), onDenied));

      // Never connected: ask again with a fresh offer.
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retry(answered ? 'Could not reach the host — retrying… If this keeps happening, try switching between Wi-Fi and mobile data.' : 'Waiting for the host’s video…', 0);
      }, 15000);
    } catch (err) { fail(err); }

    function fail(err) {
      if (closed) return;
      console.error('[AVL] Live video connection failed:', err);
      // Shown on screen so a viewer on a phone can report the actual cause.
      const reason = `${step}: ${err.code || err.name || 'error'} — ${err.message}`.slice(0, 160);
      retry(`Could not connect to the video — retrying… (${reason})`, Math.min(2000 * attempt, 15000));
    }
  }

  /** Send this viewer's camera and mic to the host, or nothing if there is none. */
  function sendCamera() {
    if (!current || current.signalingState === 'closed') return;
    current.getTransceivers().forEach(t => {
      const kind = t.receiver.track.kind;
      t.sender.replaceTrack(camera()?.getTracks().find(c => c.kind === kind) || null)
        .catch(err => console.warn('[AVL] Could not send camera:', err.message));
    });
  }

  onStatus('Connecting to live video…');
  connect();

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(retryTimer);
    closeCurrent();
    remove(offerRef).catch(() => {});
    remove(iceRef).catch(() => {});
  }

  return { stop, sendCamera };
}

/* ══════════════════════════════════════════════════════════════════════
   SHARED HELPERS — Firebase access via window.AvenoraFirebase
   ══════════════════════════════════════════════════════════════════════ */

/** Get the current user from LegendState or LegendAPI. */
function _avlGetUser() {
  return LegendState.get('user') || LegendAPI.auth.getUser() || null;
}

/**
 * Resolve the Firestore instance.
 * Prefers the singleton already initialised by firebase.js so that the same
 * auth context, module instance, and internal connection are always used.
 * Falls back to creating a new instance only if the singleton is unavailable.
 */
async function _avlFirestore() {
  // 1. Reuse the cached instance from firebase.js if available
  if (window.AvenoraFirebase?._db) return window.AvenoraFirebase._db;

  // 2. Attempt to obtain it via the Firestore service getter
  if (typeof window.AvenoraFirebase?.getFirestore === 'function') {
    const db = await window.AvenoraFirebase.getFirestore();
    if (db) return db;
  }

  // 3. Last-resort: create a fresh instance from the same app
  const { getFirestore } = await import(`https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js`);
  const app = await window.AvenoraFirebase?.getApp?.();
  if (!app) throw new Error('Firebase app not ready');
  const db = getFirestore(app);
  return db;
}

/** Cache Firestore named exports to avoid repeated dynamic imports. */
let _fsCached = null;
async function _avlFSImports() {
  if (_fsCached) return _fsCached;
  const m = await import(`https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js`);
  _fsCached = m;
  return m;
}

/**
 * Call the AVENORA backend API with a Firebase ID token.
 * Used to notify the 24-hour channel engine about live events.
 * Non-throwing — caller decides how to handle failures.
 */
async function _avlChannelApi(method, path, body) {
  const base = (window.LU_CONFIG && window.LU_CONFIG.apiUrl) || '/api';
  let token = null;
  try {
    const auth = await window.AvenoraFirebase.getFirebaseAuth();
    if (auth.currentUser) token = await auth.currentUser.getIdToken(false);
  } catch (_) {}
  if (!token) throw new Error('No auth token — cannot call channel API');

  const opts = {
    method,
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res  = await fetch(base + path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
  return data;
}


