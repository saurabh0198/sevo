// ============================================================
// SEVO — MULTI-AGENT ARCHITECTURE v2.1
// Built by Saurabh Raj 🗿
// Agents: Memory · Search · YouTube · PC · Chat · Voice
//         + File · Clipboard · Reminder · Battery · AppSwitch
// Coordinator routes everything. Nobody does someone else's job.
// ============================================================

// ─── CORE CONFIG ────────────────────────────────────────────
const CONFIG = {
  assistantName: localStorage.getItem('assistant_name') || 'SEVO',
  vercelUrl: 'https://sevo-backend.onrender.com',
  elevenLabsVoice: '21m00Tcm4TlvDq8ikWAM',
  city: 'Siliguri',
  groqModel: 'llama-3.3-70b-versatile',
  supabaseUrl: 'https://rwursqisimkcwdwvcbdw.supabase.co',
  supabaseAnonKey: 'sb_publishable_0tTcZ9epPdBuuhG3iQmRTA_42UgVydP',
  // FLAG: password-reset emails link back to this fixed URL regardless of
  // which platform (PWA or Electron) requested the reset, since the email
  // is always opened in a real browser. Must be confirmed as the actual
  // live GitHub Pages URL before password reset works correctly in
  // production — this session surfaced real ambiguity between
  // saurabh0198.github.io/sevo and saurabh041-web.github.io/sevo.
  appUrl: 'https://saurabh041-web.github.io/sevo/',
};

const USER_PROFILE = {
  fullName: 'Saurabh Raj',
  nickname: 'Sevo',
  location: 'Siliguri, India',
  context: 'Final year BBA student, building SEVO AI assistant, wants MS Business Analytics abroad (UK/Canada), future Product Manager, single, early 20s, loves AI and tech, learning Python'
};

// ─── SHARED STATE ───────────────────────────────────────────
const STATE = {
  gentleMode: false, // Phase 7 Spec 7 — user-triggered only, no auto-detection
  // Personality Presets — loaded once per session (PersonalityUI.load(),
  // called from bootApp), cached here, sent with each companion /api/chat
  // call. Never re-fetched per message; only refreshed on explicit save.
  tonePreset: 'balanced',
  addressName: '',
  voiceOutput: true,
  isRecording: false,
  recognition: null,
  wakeWordRecognition: null,
  wakeWordActive: false,
  currentWeather: '',
  elevenLabsAvailable: true,
  messageCount: 0,
  reminders: JSON.parse(localStorage.getItem('sevo_reminders') || '[]'),
  currentMood: 'neutral',
  moodOverridden: false,
  absenceTier: 'none',
  hoursSinceLastSession: null,
  previousEmotionalSummary: null,
  previousKeyTopics: null,
  // First-Time Greeting — set from /api/session/open's is_first_time
  // field (MoodAgent.logSessionOpen). Separate from absenceTier/the
  // returning-user greeting path entirely.
  isFirstTimeUser: false,
};

// ============================================================
// AUTH AGENT — Supabase Auth (direct client-side, standard pattern)
// Phase 7 Spec 2. Nothing else in this app talks to Supabase directly
// (everything else proxies through the Render backend) — Auth is the
// one deliberate exception, since that's Supabase's own designed
// pattern and the anon/publishable key is safe to expose client-side.
// ============================================================
const AuthAgent = {
  client: null,
  session: null,

  init() {
    // PKCE (not the default implicit flow): Google's redirect in Electron is
    // caught by a plain local http server, which can only ever see query
    // params, never the URL fragment implicit-flow tokens arrive in.
    this.client = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey, {
      auth: { flowType: 'pkce' }
    });
    this.client.auth.onAuthStateChange((event, session) => {
      this.session = session;
      if (event === 'PASSWORD_RECOVERY') {
        AuthUI.showPanel('reset');
      }
    });
  },

  async getSession() {
    const { data } = await this.client.auth.getSession();
    this.session = data.session;
    return this.session;
  },

  // Phase 7 Spec 3 — fetches fresh each call (rather than trusting the
  // cached this.session) so a call right after token refresh never sends
  // a stale/expired token. getSession() itself handles the refresh-if-
  // needed check internally, per Supabase's own client contract.
  async getAccessToken() {
    if (!this.client) return null;
    const { data } = await this.client.auth.getSession();
    return data.session?.access_token ?? null;
  },

  // Drop-in replacement for fetch() that adds Authorization: Bearer <token>
  // when a session exists — used for every call that touches the real
  // memories/conversations/mood_sessions tables, so the backend can scope
  // reads/writes to the authenticated user (Phase 7 Spec 3).
  async authFetch(url, options = {}) {
    const token = await this.getAccessToken();
    const headers = { ...(options.headers || {}) };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return fetch(url, { ...options, headers });
  },

  async signUp(email, password) {
    return await this.client.auth.signUp({ email, password });
  },

  async signIn(email, password) {
    return await this.client.auth.signInWithPassword({ email, password });
  },

  async signOut() {
    return await this.client.auth.signOut();
  },

  async resetPassword(email) {
    return await this.client.auth.resetPasswordForEmail(email, { redirectTo: CONFIG.appUrl });
  },

  async updatePassword(newPassword) {
    return await this.client.auth.updateUser({ password: newPassword });
  },

  // PWA/browser: standard full-page redirect, no custom handling needed —
  // detectSessionInUrl picks the session up automatically on return.
  async signInWithGoogleWeb() {
    return await this.client.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: CONFIG.appUrl }
    });
  },

  // Electron: skipBrowserRedirect so the SDK just hands back the URL
  // instead of navigating this window — main.js opens it externally.
  async getGoogleOAuthUrl() {
    return await this.client.auth.signInWithOAuth({
      provider: 'google',
      options: { skipBrowserRedirect: true, redirectTo: 'http://localhost:8766' }
    });
  },

  async exchangeCodeForSession(code) {
    return await this.client.auth.exchangeCodeForSession(code);
  }
};

// ============================================================
// AUTH UI — signup/login/reset panel handling
// Repurposes the #setup overlay, which was already the app's
// full-screen ice-blue shell but had been fully dead code on master
// (the old "enter your Groq API key" flow, unconditionally hidden
// every boot since the switch to the backend proxy).
// ============================================================
const AuthUI = {
  showPanel(name) {
    document.getElementById('setup').style.display = 'flex';
    ['signin', 'signup', 'forgot', 'reset'].forEach((p) => {
      document.getElementById(`authPanel${p.charAt(0).toUpperCase()}${p.slice(1)}`).style.display = p === name ? 'block' : 'none';
    });
    this.clearMessage();
  },

  showMessage(text, type = 'error') {
    const el = document.getElementById('authMessage');
    el.textContent = text;
    el.className = `auth-message ${type}`;
    el.style.display = 'block';
  },

  clearMessage() {
    const el = document.getElementById('authMessage');
    el.style.display = 'none';
    el.textContent = '';
  },

  async handleSignIn() {
    const email = document.getElementById('signinEmail').value.trim();
    const password = document.getElementById('signinPassword').value;
    if (!email || !password) return this.showMessage('Enter your email and password.');

    const { data, error } = await AuthAgent.signIn(email, password);
    if (error) return this.showMessage(error.message);

    document.getElementById('setup').style.display = 'none';
    await bootApp();
  },

  async handleGoogleSignIn() {
    this.clearMessage();
    const isElectron = !!window.electronAPI?.startGoogleAuth;
    console.log('[AuthUI] handleGoogleSignIn — Electron path:', isElectron);

    if (isElectron) {
      // Electron: get the auth URL without navigating this window, open it
      // in the system browser, wait for main.js's local server to catch the
      // redirect and hand back the code, then finish the PKCE exchange here.
      const { data, error } = await AuthAgent.getGoogleOAuthUrl();
      console.log('[AuthUI] getGoogleOAuthUrl ->', { url: data?.url, error });
      if (error) return this.showMessage(error.message);

      let code;
      try {
        console.log('[AuthUI] Calling electronAPI.startGoogleAuth, waiting on main process...');
        code = await window.electronAPI.startGoogleAuth(data.url);
        console.log('[AuthUI] startGoogleAuth resolved with code (first 10 chars):', code ? code.slice(0, 10) + '...' : code);
      } catch (e) {
        console.error('[AuthUI] startGoogleAuth rejected:', e);
        return this.showMessage(e.message || 'Google sign-in failed.');
      }

      const { data: exchangeData, error: exchangeError } = await AuthAgent.exchangeCodeForSession(code);
      console.log('[AuthUI] exchangeCodeForSession ->', { session: !!exchangeData?.session, error: exchangeError });
      if (exchangeError) return this.showMessage(exchangeError.message);

      console.log('[AuthUI] Google sign-in complete, booting app');
      document.getElementById('setup').style.display = 'none';
      await bootApp();
    } else {
      // PWA/browser: full-page redirect to Google, then back — nothing
      // further to do here, window.onload picks up the session on return.
      const { error } = await AuthAgent.signInWithGoogleWeb();
      console.log('[AuthUI] signInWithGoogleWeb ->', { error });
      if (error) return this.showMessage(error.message);
    }
  },

  async handleSignUp() {
    const email = document.getElementById('signupEmail').value.trim();
    const password = document.getElementById('signupPassword').value;
    if (!email || !password) return this.showMessage('Enter an email and password.');
    if (password.length < 6) return this.showMessage('Password must be at least 6 characters.');

    const { data, error } = await AuthAgent.signUp(email, password);
    if (error) return this.showMessage(error.message);

    if (data.session) {
      // Email confirmation is disabled on this project — signup logs in immediately
      document.getElementById('setup').style.display = 'none';
      await bootApp();
      return;
    }
    // Email confirmation is enabled — no session yet, user must confirm first
    this.showPanel('signin');
    this.showMessage('Account created. Check your email to confirm, then sign in.', 'success');
  },

  async handleForgotPassword() {
    const email = document.getElementById('forgotEmail').value.trim();
    if (!email) return this.showMessage('Enter your email.');

    const { error } = await AuthAgent.resetPassword(email);
    if (error) return this.showMessage(error.message);

    this.showMessage('Reset link sent — check your email.', 'success');
  },

  async handleSetNewPassword() {
    const password = document.getElementById('resetPassword').value;
    const confirm = document.getElementById('resetPasswordConfirm').value;
    if (!password || password.length < 6) return this.showMessage('Password must be at least 6 characters.');
    if (password !== confirm) return this.showMessage('Passwords do not match.');

    const { error } = await AuthAgent.updatePassword(password);
    if (error) return this.showMessage(error.message);

    document.getElementById('setup').style.display = 'none';
    await bootApp();
  },

  async logout() {
    await AuthAgent.signOut();
    location.reload();
  },

  togglePasswordVisibility(inputId, btn) {
    const input = document.getElementById(inputId);
    const isHidden = input.type === 'password';
    input.type = isHidden ? 'text' : 'password';
    btn.textContent = isHidden ? '🙈' : '👁';
    const label = isHidden ? 'Hide password' : 'Show password';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
};

// ============================================================
// ACCOUNT UI — Phase 7 Spec 6 — settings panel + account deletion.
// Deliberately gated behind the settings gear (not one click from the
// main chat flow), and deletion itself requires opening the danger
// zone AND typing "DELETE" AND clicking confirm — three deliberate
// steps, never an accidental single click.
// ============================================================
const AccountUI = {
  openSettings() {
    document.getElementById('settingsPanel').style.display = 'flex';
    document.getElementById('settingsEmail').textContent = AuthAgent.session?.user?.email || '';
    document.getElementById('deleteStep1').style.display = 'block';
    document.getElementById('deleteStep2').style.display = 'none';
    document.getElementById('deleteConfirmInput').value = '';
    this.clearMessage();
    PersonalityUI.populateForm();
    MemoryInspectorUI.load();
  },

  closeSettings() {
    document.getElementById('settingsPanel').style.display = 'none';
  },

  // Same behavior the old resetSetup() button had — kept, just moved
  // behind the settings panel instead of being one accidental gear-icon
  // click away from wiping local state.
  resetLocalData() {
    localStorage.clear();
    location.reload();
  },

  showDeleteConfirm() {
    document.getElementById('deleteStep1').style.display = 'none';
    document.getElementById('deleteStep2').style.display = 'block';
    this.clearMessage();
  },

  cancelDelete() {
    document.getElementById('deleteStep1').style.display = 'block';
    document.getElementById('deleteStep2').style.display = 'none';
    document.getElementById('deleteConfirmInput').value = '';
    this.clearMessage();
  },

  showMessage(text, type = 'error') {
    const el = document.getElementById('deleteMessage');
    el.textContent = text;
    el.className = `auth-message ${type}`;
    el.style.display = 'block';
  },

  clearMessage() {
    const el = document.getElementById('deleteMessage');
    el.style.display = 'none';
    el.textContent = '';
  },

  async confirmDelete() {
    const typed = document.getElementById('deleteConfirmInput').value.trim();
    if (typed !== 'DELETE') {
      return this.showMessage('Type DELETE exactly (all caps) to confirm.');
    }

    this.showMessage('Deleting your account…', 'success');

    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/account`, { method: 'DELETE' });
      if (!res.ok) {
        let detail = '';
        try { const d = await res.json(); detail = (typeof d?.detail === 'string') ? d.detail : ''; } catch (e) { /* not JSON */ }
        return this.showMessage(detail || 'Account deletion failed. Please try again or contact Saurabh.');
      }
    } catch (e) {
      return this.showMessage('Deletion failed — could not reach the server. Please try again.');
    }

    // Success — clear everything and drop back to the login screen.
    // No broken app state pointing at data that no longer exists.
    localStorage.clear();
    await AuthAgent.signOut();
    location.reload();
  }
};

// ============================================================
// MEMORY INSPECTOR — AGI Roadmap Phase 1: Deep Memory, deliverable 4.
// Read-only list (capped server-side at 50 most recent) + delete-all
// only, per explicit v1 scope — no per-memory edit/delete. Delete-all
// uses the same three-deliberate-steps pattern as account deletion
// above (open confirm, type DELETE, click confirm), separate id
// namespace so the two flows coexist on the same settings panel
// without colliding.
// ============================================================
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

const MemoryInspectorUI = {
  async load() {
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/memories`);
      const data = await res.json();
      this.render(data.memories || []);
    } catch (e) {
      this.render([]);
    }
  },

  render(memories) {
    const list = document.getElementById('memoryList');
    const empty = document.getElementById('memoryEmpty');
    if (memories.length === 0) {
      list.innerHTML = '';
      empty.style.display = 'block';
      return;
    }
    empty.style.display = 'none';
    list.innerHTML = memories.map(m => {
      const date = new Date(m.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
      return `<div class="memory-item">
        <span class="memory-type-badge">${escapeHtml(m.memory_type)}</span>
        <p class="memory-content">${escapeHtml(m.content)}</p>
        <span class="memory-date">${date}</span>
      </div>`;
    }).join('');
  },

  showDeleteConfirm() {
    document.getElementById('memoryDeleteStep1').style.display = 'none';
    document.getElementById('memoryDeleteStep2').style.display = 'block';
    this.clearMessage();
  },

  cancelDelete() {
    document.getElementById('memoryDeleteStep1').style.display = 'block';
    document.getElementById('memoryDeleteStep2').style.display = 'none';
    document.getElementById('memoryDeleteConfirmInput').value = '';
    this.clearMessage();
  },

  showMessage(text, type = 'error') {
    const el = document.getElementById('memoryMessage');
    el.textContent = text;
    el.className = `auth-message ${type}`;
    el.style.display = 'block';
  },

  clearMessage() {
    const el = document.getElementById('memoryMessage');
    el.style.display = 'none';
    el.textContent = '';
  },

  async confirmDeleteAll() {
    const typed = document.getElementById('memoryDeleteConfirmInput').value.trim();
    if (typed !== 'DELETE') {
      return this.showMessage('Type DELETE exactly (all caps) to confirm.');
    }

    this.showMessage('Deleting all memories…', 'success');

    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/memories`, { method: 'DELETE' });
      if (!res.ok) return this.showMessage('Could not delete memories. Please try again.');
    } catch (e) {
      return this.showMessage('Deletion failed — could not reach the server.');
    }

    document.getElementById('memoryDeleteStep1').style.display = 'block';
    document.getElementById('memoryDeleteStep2').style.display = 'none';
    document.getElementById('memoryDeleteConfirmInput').value = '';
    this.showMessage('All memories deleted.', 'success');
    await this.load();
  }
};

// ============================================================
// PERSONALITY PRESETS — user-configurable tone + address name.
// Loaded once per session (bootApp calls load()), cached on STATE,
// sent with every companion /api/chat call via ChatAgent.respond.
// Never re-fetched per message — only refreshed on explicit save here.
// ============================================================
const TONE_LABELS = { casual: 'Casual', balanced: 'Balanced', professional: 'Professional' };

const PersonalityUI = {
  async load() {
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/personality`);
      if (res.ok) {
        const data = await res.json();
        STATE.tonePreset = data.tone_preset || 'balanced';
        STATE.addressName = data.address_name || '';
      }
      // Failure here just means we keep STATE's defaults (balanced,
      // empty name) — same fail-open approach as other session-init
      // loads in bootApp, no reason to block boot over this.
    } catch (e) { /* keep defaults */ }
    this.updateHeaderLabel();
  },

  // Gentle Mode takes full precedence over the tone label here too —
  // the underlying tonePreset stays stored/cached, just suspended from
  // display (and from the backend prompt) while gentle mode is active.
  updateHeaderLabel() {
    const label = document.getElementById('personalityLabel');
    if (!label) return;
    const name = STATE.addressName;
    let text;
    if (STATE.gentleMode) {
      text = name ? `Gentle · ${name}` : 'Gentle';
    } else {
      const toneLabel = TONE_LABELS[STATE.tonePreset] || 'Balanced';
      text = name ? `${toneLabel} · ${name}` : toneLabel;
    }
    label.textContent = text;
    label.setAttribute('aria-label', `Current tone: ${text} — tap to change personality settings`);
  },

  // Tapping the header label is a shortcut into the same settings
  // panel's Personality section — not a separate control.
  openFromLabel() {
    AccountUI.openSettings();
    const section = document.getElementById('personalitySection');
    if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },

  // Called by AccountUI.openSettings() so the form always reflects
  // the current cached values, regardless of which entry point (gear
  // icon or header label) opened the panel.
  populateForm() {
    const input = document.getElementById('addressNameInput');
    if (input) input.value = STATE.addressName;
    this.setActiveToneButton(STATE.tonePreset);
  },

  setActiveToneButton(tone) {
    Object.keys(TONE_LABELS).forEach((t) => {
      const btn = document.getElementById(`toneBtn${t.charAt(0).toUpperCase()}${t.slice(1)}`);
      if (!btn) return;
      const isActive = t === tone;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  },

  // Tone buttons save immediately on tap — matches Gentle Mode's own
  // immediate-toggle pattern, no separate confirm step needed for a
  // non-destructive preference.
  async selectTone(tone) {
    this.setActiveToneButton(tone);
    const nameInput = document.getElementById('addressNameInput');
    await this.save(tone, nameInput ? nameInput.value.trim() : STATE.addressName);
  },

  // Address name saves on blur instead of per-keystroke — a text
  // field getting a network call on every character would be wasteful.
  async saveName() {
    const nameInput = document.getElementById('addressNameInput');
    const name = nameInput ? nameInput.value.trim() : '';
    if (name === STATE.addressName) return; // nothing changed, skip the call
    await this.save(STATE.tonePreset, name);
  },

  async save(tone, name) {
    const msgEl = document.getElementById('personalityMessage');
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/personality`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tone_preset: tone, address_name: name })
      });
      if (!res.ok) throw new Error('save failed');
      const data = await res.json();
      STATE.tonePreset = data.tone_preset;
      STATE.addressName = data.address_name;
      this.updateHeaderLabel();
      this.setActiveToneButton(STATE.tonePreset);
      const nameInput = document.getElementById('addressNameInput');
      // Backend may have sanitized the name further than the client-side
      // stripping already did (e.g. an injection-pattern match) — reflect
      // whatever actually got saved, not just what was typed.
      if (nameInput) nameInput.value = STATE.addressName;
      if (msgEl) msgEl.style.display = 'none';
    } catch (e) {
      if (msgEl) {
        msgEl.textContent = "Couldn't save that — try again.";
        msgEl.className = 'auth-message error';
        msgEl.style.display = 'block';
      }
    }
  }
};

// Live character/length stripping as the user types — matches the
// backend's sanitize_address_name() allowed-character set, so typing
// something invalid corrects immediately instead of silently changing
// after save. The backend's injection-pattern rejection is NOT
// duplicated here (hard to do smoothly as-you-type) — that stays the
// authoritative security boundary server-side.
function sanitizeAddressNameInput(el) {
  const cleaned = el.value.replace(/[^A-Za-z0-9 '\-]/g, '').slice(0, 30);
  if (cleaned !== el.value) el.value = cleaned;
}

// ============================================================
// GENTLE MODE — Phase 7 Spec 7. User-triggered only, both directions —
// entering and exiting are always an explicit click, never automatic
// (no mood-based auto-detection, no timeout). STATE.gentleMode gates
// ChatAgent.respond's `mode` field, which main.py uses to swap in a
// calmer, more spacious system prompt for companion replies.
// ============================================================
const GentleModeUI = {
  // Real usability finding from testing: entering used the heart icon,
  // exiting used the mode pill — two different, non-obvious controls.
  // toggle() is the entry point for the heart icon, so the same control
  // works both ways as users naturally expect. The mode-pill-as-exit-
  // control stays too — a redundant second way to exit is fine, having
  // only ONE inconsistent way to enter/exit was the actual problem.
  // (The redundant "Gentle mode" quick-chip that used to also call this
  // was removed — the heart icon alone covers it.)
  toggle() {
    if (STATE.gentleMode) this.exit();
    else this.enter();
  },

  enter() {
    if (STATE.gentleMode) return;
    STATE.gentleMode = true;

    const pill = document.getElementById('modePill');
    document.getElementById('modePillText').textContent = 'gentle mode';
    pill.setAttribute('aria-label', 'Currently in gentle mode — activate to exit');
    pill.setAttribute('role', 'button');
    pill.setAttribute('tabindex', '0');
    pill.classList.add('exitable');
    pill.onclick = () => GentleModeUI.exit();
    pill.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); GentleModeUI.exit(); } };

    const heartBtn = document.getElementById('gentleModeHeartBtn');
    if (heartBtn) heartBtn.setAttribute('aria-label', 'Exit gentle mode');

    document.getElementById('userInput').placeholder = "I'm listening...";
    const stateLine = document.querySelector('.composer-wrap .state-line');
    if (stateLine) stateLine.textContent = 'no jokes, no hype — just listening. This space is yours.';

    // Personality Presets — Gentle Mode takes over the header label
    // display too, per spec (tone stays cached/stored, just suspended
    // from display and from the backend prompt while active).
    PersonalityUI.updateHeaderLabel();

    UI.addMessage('ai', "I'm here. Take your time — what's going on?");
  },

  exit() {
    if (!STATE.gentleMode) return;
    STATE.gentleMode = false;

    const pill = document.getElementById('modePill');
    document.getElementById('modePillText').textContent = 'online';
    pill.setAttribute('aria-label', 'Current mode: online');
    pill.removeAttribute('role');
    pill.removeAttribute('tabindex');
    pill.classList.remove('exitable');
    pill.onclick = null;
    pill.onkeydown = null;

    const heartBtn = document.getElementById('gentleModeHeartBtn');
    if (heartBtn) heartBtn.setAttribute('aria-label', 'Enter gentle mode');

    document.getElementById('userInput').placeholder = 'Talk to me...';
    const stateLine = document.querySelector('.composer-wrap .state-line');
    if (stateLine) stateLine.textContent = 'enter to send · shift+enter for new line';

    PersonalityUI.updateHeaderLabel();
  },

  // Placeholder only, per explicit scope — real message-drafting is a
  // separate, later spec due to its sensitivity.
  messageAFriend() {
    UI.addMessage('ai', "Message drafting is coming soon — I'm not quite ready to help write that yet. For now, it might help to reach out to them directly. 💙");
  },

  stayHere() {
    document.getElementById('userInput').focus();
  }
};

// ─── UTILS ──────────────────────────────────────────────────
function getCurrentDateTime() {
  const now = new Date();
  const options = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
  const date = now.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', ...options });
  const time = now.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
  return `${date}, ${time} (IST)`;
}

// YYYY-MM-DD in IST (not UTC) — plain Date().toISOString() is always UTC,
// which is up to 5.5h behind IST's calendar day around midnight-5:30am IST.
// Used anywhere a "which calendar day is it, for this India-based user"
// comparison is needed (e.g. once-per-day gating).
function getISTDateString() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

// "YOU · 1:14 AM" / "SEVO · 1:14 AM" — the reference's msg-tag format.
function formatMsgTag(role) {
  const label = role === 'ai' ? 'SEVO' : 'YOU';
  const time = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
  return `${label} · ${time}`;
}

async function detectMood(text) {
  try {
    const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        call_type: 'utility',
        system: `You are an emotional state classifier. Classify the user's message into exactly ONE of these six states:
stressed — overwhelmed, anxious, under pressure, too much going on
hyped — excited, energetic, celebrating, motivated
low — sad, tired, lonely, empty, disconnected
neutral — normal, nothing notable emotionally
focused — in work mode, task-oriented, wants efficiency
frustrated — annoyed, something isn't working, irritated

Respond with ONLY the single word. No explanation. No punctuation. Just the word.`,
        messages: [{ role: 'user', content: text }]
      })
    });
    const data = await res.json();
    const raw = (parseBackendResponse(data) || '').trim().toLowerCase();
    const valid = ['stressed', 'hyped', 'low', 'neutral', 'focused', 'frustrated'];
    return valid.includes(raw) ? raw : 'neutral';
  } catch(e) {
    return 'neutral';
  }
}

function detectMoodOverride(text) {
  const lower = text.toLowerCase();
  const overrideSignals = [
    "i'm fine", "im fine", "i am fine", "not stressed", "just busy",
    "not sad", "i'm good", "im good", "i am good", "actually good",
    "don't worry", "dont worry", "i'm okay", "im okay", "i am okay"
  ];
  return overrideSignals.some(signal => lower.includes(signal));
}

// Safe backend response parser — handles both Groq format and custom backend format
function parseBackendResponse(data) {
  if (!data) return null;
  return data?.choices?.[0]?.message?.content
    || data?.response
    || data?.content
    || data?.reply
    || data?.message
    || null;
}


// ============================================================
// AGENT 1 — MEMORY AGENT
// ============================================================
const MemoryAgent = {
  conversation: [],
  smartMemoryCache: '',
  sessionId: `session_${new Date().toISOString().split('T')[0]}_sevo`,

  async load() {
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/conversation/${this.sessionId}`);
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        this.conversation = data.map(m => ({ role: m.role, content: m.content }));
        return this.conversation;
      }
    } catch(e) {}
    this.conversation = JSON.parse(localStorage.getItem('sevo_memory') || '[]');
    return this.conversation;
  },

  async loadSmartMemory() {
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/memory/smart_memory`);
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        this.smartMemoryCache = data[data.length - 1].content;
        localStorage.setItem('sevo_smart_memory', this.smartMemoryCache);
        return;
      }
    } catch(e) {}
    this.smartMemoryCache = localStorage.getItem('sevo_smart_memory') || '';
  },

  async push(role, content) {
    this.conversation.push({ role, content });
    if (this.conversation.length > 40) this.conversation = this.conversation.slice(-40);
    localStorage.setItem('sevo_memory', JSON.stringify(this.conversation));
    AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/conversation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: this.sessionId, role, content })
    }).catch(() => {});
  },

  async save() {
    localStorage.setItem('sevo_memory', JSON.stringify(this.conversation));
  },

  getRecent(n = 20) {
    return this.conversation.slice(-n);
  },

  getSmartMemory() {
    return this.smartMemoryCache || localStorage.getItem('sevo_smart_memory') || '';
  },

  async updateSmartMemory(userMessage, aiReply) {
    try {
      const existing = this.getSmartMemory();
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          call_type: 'utility',
          system: `You are SEVO's memory manager. Maintain a permanent, organized memory about ${USER_PROFILE.fullName} (goes by ${USER_PROFILE.nickname}).
RULES:
- NEVER delete existing memories unless ${USER_PROFILE.nickname} explicitly says to forget something
- ALWAYS append new important information
- Categories: 🎯 Goals & Plans, 📅 Important Dates, ❤️ Preferences & Personality, ⚠️ Problems & Challenges, 🏆 Achievements & Wins, 🧠 Patterns & Habits
- Extract ONLY meaningful long-term facts — ignore small talk
- If nothing new to add, return existing memory UNCHANGED

Current memory:
 ${existing}

New conversation:
User: ${userMessage}
SEVO: ${aiReply}

Return the COMPLETE updated memory.`,
          messages: [{ role: 'user', content: 'Update memory now' }]
        })
      });
      const data = await res.json();
      const newMemory = parseBackendResponse(data);
      if (!newMemory) return;
      this.smartMemoryCache = newMemory;
      localStorage.setItem('sevo_smart_memory', newMemory);
      AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/memory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: 'smart_memory', content: newMemory })
      }).catch(() => {});
    } catch(e) {}
  },

  clear() {
    this.conversation = [];
    this.smartMemoryCache = '';
    localStorage.removeItem('sevo_memory');
    AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/conversation/${this.sessionId}`, { method: 'DELETE' }).catch(() => {});
  }
};


// ============================================================
// MOOD AGENT — Emotional memory and proactive check-ins
// ============================================================
const MoodAgent = {
  sessionMoods: [],
  checkInFired: false,
  awaitingCheckInResponse: false,

  trackMood(mood) {
    this.sessionMoods.push(mood);
  },

  getDominantMood() {
    if (this.sessionMoods.length === 0) return 'neutral';
    const counts = {};
    this.sessionMoods.forEach(m => counts[m] = (counts[m] || 0) + 1);
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  },

  async generateSessionSummary() {
    if (MemoryAgent.conversation.length < 4) return null;
    try {
      const transcript = MemoryAgent.conversation.map(m => `${m.role}: ${m.content}`).join('\n');
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          call_type: 'utility',
          system: `Analyze this conversation and produce a summary. Format EXACTLY as two labeled lines. No markdown, no extra text.
SUMMARY: [2-3 sentences capturing the emotional tone and what mattered most]
TOPICS: [Comma-separated list of specific topics, tasks, or open questions]`,
          messages: [{ role: 'user', content: transcript }]
        })
      });
      const data = await res.json();
      const raw = parseBackendResponse(data);
      if (!raw) return null;
      
      const summaryMatch = raw.match(/SUMMARY:\s*(.*)/i);
      const topicsMatch = raw.match(/TOPICS:\s*(.*)/i);
      
      if (summaryMatch && topicsMatch) {
        return {
          emotional_summary: summaryMatch[1].trim(),
          key_topics: topicsMatch[1].trim()
        };
      }
      return null;
    } catch(e) {
      return null;
    }
  },

  async saveSession() {
    const dominant = this.getDominantMood();
    const today = new Date().toISOString().split('T')[0];
    const summaryData = await this.generateSessionSummary();
    
    const payload = {
      session_id: MemoryAgent.sessionId,
      date: today,
      dominant_mood: dominant
    };
    
    if (summaryData) {
      payload.emotional_summary = summaryData.emotional_summary;
      payload.key_topics = summaryData.key_topics;
    }
    
    try {
      await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/mood`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch(e) {}
  },

  async logSessionOpen() {
    const today = new Date().toISOString().split('T')[0];
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/session/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: MemoryAgent.sessionId, date: today })
      });
      const data = await res.json();
      STATE.absenceTier = data.tier || 'none';
      STATE.hoursSinceLastSession = data.gap_hours;
      STATE.previousEmotionalSummary = data.emotional_summary || null;
      STATE.previousKeyTopics = data.key_topics || null;
      STATE.isFirstTimeUser = !!data.is_first_time;
    } catch(e) {
      STATE.absenceTier = 'none';
      STATE.previousEmotionalSummary = null;
      STATE.previousKeyTopics = null;
      STATE.isFirstTimeUser = false;
    }
  },

  async shouldCheckIn() {
    if (this.checkInFired) return false;
    const today = new Date().toISOString().split('T')[0];
    const lastCheckin = localStorage.getItem('sevo_last_checkin');
    if (lastCheckin === today) return false;
    
    const dismissedDate = localStorage.getItem('sevo_checkin_dismissed_date');
    if (dismissedDate) {
      try {
        const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/mood/recent`);
        const data = await res.json();
        if (Array.isArray(data)) {
          const sessionsSinceDismissal = data.filter(d => d.date > dismissedDate).length;
          if (sessionsSinceDismissal < 3) return false;
        }
      } catch(e) { return false; }
    }
    
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/mood/recent`);
      const data = await res.json();
      if (!Array.isArray(data) || data.length < 3) return false;
      const last3 = data.slice(-3);
      const allNegative = last3.every(d => d.dominant_mood === 'low' || d.dominant_mood === 'stressed');
      return allNegative;
    } catch(e) { return false; }
  },

  async maybeCheckIn() {
    const should = await this.shouldCheckIn();
    if (!should) return;
    this.checkInFired = true;
    this.awaitingCheckInResponse = true;
    localStorage.setItem('sevo_last_checkin', new Date().toISOString().split('T')[0]);
    const message = "You've seemed a bit off lately. Everything good?";
    UI.addMessage('ai', message);
    if (STATE.voiceOutput) VoiceAgent.speak(message);
  },

  async classifyTopicUrgency() {
    if (!STATE.previousKeyTopics) return 'NONE';
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          call_type: 'utility',
          system: `Given this list of topics from a previous conversation: ${STATE.previousKeyTopics}\n\nDetermine if any single topic reads as time-sensitive or unresolved (a deadline, pending task, open question, something with a "still need to..." quality). Casual mentions don't count.\n\nRespond with ONLY the single word NONE (if nothing is urgent), or the specific short topic phrase worth raising (e.g. "the MS application deadline"). No markdown, no explanation.`,
          messages: [{ role: 'user', content: 'Evaluate topics now' }]
        })
      });
      const data = await res.json();
      const raw = (parseBackendResponse(data) || '').trim();
      if (!raw || raw.toUpperCase() === 'NONE') return 'NONE';
      return raw;
    } catch(e) {
      return 'NONE';
    }
  },

  async shouldTopicCheckIn() {
    if (this.checkInFired) return null;
    const today = new Date().toISOString().split('T')[0];
    const lastCheckin = localStorage.getItem('sevo_last_checkin');
    if (lastCheckin === today) return null;
    
    const dismissedDate = localStorage.getItem('sevo_checkin_dismissed_date');
    if (dismissedDate) {
      try {
        const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/mood/recent`);
        const data = await res.json();
        if (Array.isArray(data)) {
          const sessionsSinceDismissal = data.filter(d => d.date > dismissedDate).length;
          if (sessionsSinceDismissal < 3) return null;
        }
      } catch(e) { return null; }
    }
    
    const topic = await this.classifyTopicUrgency();
    return topic !== 'NONE' ? topic : null;
  },

  async runProactiveCheckIn() {
    // 1. Guard: Never fire if the user has already started chatting this session
    if (MemoryAgent.conversation.length > 0) return;

    // 2. Try mood-based first
    const shouldMood = await this.shouldCheckIn();
    if (shouldMood) {
      this.checkInFired = true;
      this.awaitingCheckInResponse = true;
      localStorage.setItem('sevo_last_checkin', new Date().toISOString().split('T')[0]);
      const message = "You've seemed a bit off lately. Everything good?";
      UI.addMessage('ai', message);
      if (STATE.voiceOutput) VoiceAgent.speak(message);
      return;
    }

    // 3. Else try topic-based
    const topic = await this.shouldTopicCheckIn();
    if (topic) {
      this.checkInFired = true;
      this.awaitingCheckInResponse = true;
      localStorage.setItem('sevo_last_checkin', new Date().toISOString().split('T')[0]);
      
      try {
        const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            call_type: 'companion',
            system: `Bring up the topic naturally, briefly, like a friend following up on something mentioned last time — under 2 sentences.`,
            context_blocks: [{ type: 'inferred', label: 'Topic to raise', content: topic }],
            messages: [{ role: 'user', content: 'Check in with me about this.' }]
          })
        });
        const data = await res.json();
        const message = parseBackendResponse(data) || `Hey, were you able to figure out ${topic}?`;
        UI.addMessage('ai', message);
        if (STATE.voiceOutput) VoiceAgent.speak(message);
      } catch(e) {
        const fallbackMsg = `Hey, thinking about ${topic} — any updates?`;
        UI.addMessage('ai', fallbackMsg);
        if (STATE.voiceOutput) VoiceAgent.speak(fallbackMsg);
      }
    }
  },

  dismiss() {
    this.checkInFired = true;
    this.awaitingCheckInResponse = false;
    localStorage.setItem('sevo_checkin_dismissed_date', new Date().toISOString().split('T')[0]);
  }
};


// ============================================================
// WORLD AGENT — Morning briefing, market data, watchlist
// ============================================================
const WorldAgent = {
  watchlist: { crypto: [], stocks: [] },
  briefingFired: false,

  async loadWatchlist() {
    try {
      const res = await fetch(`${CONFIG.vercelUrl}/api/watchlist`);
      const data = await res.json();
      this.watchlist = JSON.parse(data.watchlist || '{"crypto":[],"stocks":[]}');
    } catch(e) {
      this.watchlist = { crypto: [], stocks: [] };
    }
  },

  async saveWatchlist() {
    try {
      await fetch(`${CONFIG.vercelUrl}/api/watchlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: JSON.stringify(this.watchlist) })
      });
    } catch(e) {}
  },

  async addToWatchlist(type, item) {
    const normalized = item.toLowerCase().trim();
    if (!this.watchlist[type].includes(normalized)) {
      this.watchlist[type].push(normalized);
      await this.saveWatchlist();
      return `Added ${item} to your watchlist ✅`;
    }
    return `${item} is already on your watchlist`;
  },

  async removeFromWatchlist(type, item) {
    const normalized = item.toLowerCase().trim();
    const before = this.watchlist[type].length;
    this.watchlist[type] = this.watchlist[type].filter(i => i !== normalized);
    if (this.watchlist[type].length < before) {
      await this.saveWatchlist();
      return `Removed ${item} from your watchlist ✅`;
    }
    return `${item} wasn't on your watchlist`;
  },

  async fetchCrypto() {
    try {
      const defaultCoins = ['bitcoin', 'ethereum'];
      const allCoins = [...new Set([...defaultCoins, ...this.watchlist.crypto])];
      const res = await fetch(`${CONFIG.vercelUrl}/api/crypto?coins=${allCoins.join(',')}`);
      const data = await res.json();
      return { success: true, data };
    } catch(e) {
      return { success: false, data: null };
    }
  },

  async fetchMarket() {
    try {
      const defaultStocks = ['XAU/USD', 'LMT', 'NOC', 'HAL'];
      const watchStocks = this.watchlist.stocks.map(s => s.toUpperCase());
      const allSymbols = [...new Set([...defaultStocks, ...watchStocks])];
      const res = await fetch(`${CONFIG.vercelUrl}/api/market?symbols=${allSymbols.join(',')}`);
      const data = await res.json();
      return { success: true, data };
    } catch(e) {
      return { success: false, data: null };
    }
  },

  async fetchNews() {
    try {
      const res = await fetch(`${CONFIG.vercelUrl}/api/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'top global news today last 24 hours' })
      });
      const data = await res.json();
      if (data.results && data.results.length > 0) {
        return { success: true, data: data.results.slice(0, 3) };
      }
      return { success: false, data: null };
    } catch(e) {
      return { success: false, data: null };
    }
  },

  formatCrypto(data) {
    if (!data) return 'Crypto data unavailable right now.';
    const lines = [];
    const names = { bitcoin: 'Bitcoin', ethereum: 'Ethereum' };
    for (const [coin, info] of Object.entries(data)) {
      const price = info.usd?.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) || 'N/A';
      const change = info.usd_24h_change?.toFixed(2);
      const arrow = change > 0 ? '▲' : '▼';
      const label = names[coin] || coin.charAt(0).toUpperCase() + coin.slice(1);
      lines.push(`${label}: ${price} ${arrow} ${Math.abs(change)}% (24h)`);
    }
    return lines.join(' · ');
  },

  formatMarket(data) {
    if (!data) return 'Market data unavailable right now.';
    const lines = [];
    const labels = { 'XAU/USD': 'Gold', 'LMT': 'Lockheed Martin', 'NOC': 'Northrop Grumman', 'HAL': 'HAL' };
    for (const [symbol, info] of Object.entries(data)) {
      if (info.status === 'error' || !info.close) {
        const label = labels[symbol] || symbol;
        lines.push(`${label}: data unavailable`);
        continue;
      }
      const price = parseFloat(info.close).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
      const change = parseFloat(info.percent_change);
      const arrow = change >= 0 ? '▲' : '▼';
      const label = labels[symbol] || symbol;
      const isDelayed = info.is_market_closed ? ' (market closed)' : '';
      lines.push(`${label}: ${price} ${arrow} ${Math.abs(change).toFixed(2)}%${isDelayed}`);
    }
    return lines.join(' · ');
  },

  formatNews(results) {
    if (!results || results.length === 0) return 'No news results available right now.';
    return results.map((r, i) => `${i + 1}. ${r.title}`).join(' | ');
  },

  shouldFireBriefing() {
    const today = getISTDateString();
    const lastBriefing = localStorage.getItem('sevo_last_briefing');
    return lastBriefing !== today && !this.briefingFired;
  },

  async deliverBriefing(forced = false) {
    if (!forced && !this.shouldFireBriefing()) return;

    const mood = STATE.currentMood;
    if (mood === 'frustrated' && !forced) return;

    const today = getISTDateString();
    localStorage.setItem('sevo_last_briefing', today);
    this.briefingFired = true;

    UI.setStatus('loading world briefing...');

    // Market/crypto content is opt-in: only fetched automatically if the
    // user has explicit watchlist entries (already an existing signal
    // they want this tracked) — an explicit user-requested briefing
    // (forced=true) still gets everything regardless of watchlist state.
    const hasWatchlistOptIn = this.watchlist.stocks.length > 0 || this.watchlist.crypto.length > 0;
    const includeMarketData = forced || hasWatchlistOptIn;

    const [cryptoResult, marketResult, newsResult] = await Promise.all([
      includeMarketData ? this.fetchCrypto() : Promise.resolve({ success: false, data: null }),
      includeMarketData ? this.fetchMarket() : Promise.resolve({ success: false, data: null }),
      this.fetchNews()
    ]);

    const newsText = this.formatNews(newsResult.data);

    const contextBlocks = [
      { type: 'confirmed', label: 'News', content: newsText }
    ];
    if (includeMarketData) {
      contextBlocks.push({ type: 'confirmed', label: 'Crypto', content: this.formatCrypto(cryptoResult.data) });
      contextBlocks.push({ type: 'confirmed', label: 'Market', content: this.formatMarket(marketResult.data) });
    }

    // Time-aware, not hardcoded to "morning" — this used to unconditionally
    // say "morning world briefing" regardless of when it actually fired.
    const timeContext = `Current date/time: ${getCurrentDateTime()}.`;
    const greetingInstruction = 'Greet him appropriately for the actual current time of day (morning/afternoon/evening/night) based on the date/time above — never assume it\'s morning.';

    const isShortBriefing = mood === 'low' || mood === 'stressed';
    const briefingPrompt = isShortBriefing
      ? `${timeContext} Deliver a SHORT world briefing to ${USER_PROFILE.nickname}. ${greetingInstruction} He seems ${mood} today so keep it brief and soft. Lead with one news headline only.${includeMarketData ? ' Mention market/crypto only if something major moved.' : ''} End naturally.`
      : `${timeContext} Deliver a natural, conversational world briefing to ${USER_PROFILE.nickname}. ${greetingInstruction} Cover global news (top 2-3 stories)${includeMarketData ? ', then crypto (Bitcoin and Ethereum), gold, then defence stocks (HAL, Lockheed Martin, Northrop Grumman)' : ''}. Sound like a well-informed friend catching him up, not a data terminal. End with one line handing control back naturally — something like "That's the world right now. What do you want to tackle first?" Never say "End of briefing". Mood is ${mood} — match energy accordingly.`;

    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          call_type: 'companion',
          system: briefingPrompt,
          context_blocks: contextBlocks,
          messages: [{ role: 'user', content: 'Deliver my briefing' }]
        })
      });
      const data = await res.json();
      const briefing = parseBackendResponse(data);
      if (briefing) {
        UI.addMessage('ai', briefing);
        if (STATE.voiceOutput) VoiceAgent.speak(briefing);
      }
    } catch(e) {
      UI.addMessage('ai', "Couldn't reach the outside world right now. I'll try again when you ask.");
    }

    UI.setStatus('SYSTEM ONLINE');
  },

  async execute(text) {
    const lower = text.toLowerCase();

    const addCryptoMatch = text.match(/add\s+(\w+)\s+(?:to|on)\s+(?:my\s+)?(?:watchlist|briefing)/i);
    const addStockMatch = text.match(/track\s+(.+?)\s+(?:for me|on watchlist|in briefing)/i);

    if (addCryptoMatch) {
      const item = addCryptoMatch[1].toLowerCase();
      const cryptoNames = ['bitcoin', 'ethereum', 'solana', 'dogecoin', 'ripple', 'cardano', 'bnb', 'xrp'];
      const type = cryptoNames.includes(item) ? 'crypto' : 'stocks';
      return await this.addToWatchlist(type, item);
    }

    if (addStockMatch) {
      return await this.addToWatchlist('stocks', addStockMatch[1].trim());
    }

    const removeMatch = text.match(/remove\s+(.+?)\s+(?:from|off)\s+(?:my\s+)?(?:watchlist|briefing)/i);
    if (removeMatch) {
      const item = removeMatch[1].trim().toLowerCase();
      const cryptoResult = await this.removeFromWatchlist('crypto', item);
      if (cryptoResult.includes("wasn't")) {
        return await this.removeFromWatchlist('stocks', item);
      }
      return cryptoResult;
    }

    if (lower.includes('briefing') || lower.includes('world update') || lower.includes("what's happening") || lower.includes('news')) {
      await this.deliverBriefing(true);
      return null;
    }

    if (lower.includes('bitcoin') || lower.includes('ethereum') || lower.includes('crypto') || lower.includes('btc') || lower.includes('eth')) {
      const result = await this.fetchCrypto();
      return result.success ? this.formatCrypto(result.data) : 'Crypto data unavailable right now.';
    }

    if (lower.includes('gold') || lower.includes('xau')) {
      const result = await this.fetchMarket();
      if (result.success && result.data['XAU/USD']) {
        return this.formatMarket({ 'XAU/USD': result.data['XAU/USD'] });
      }
      return 'Gold data unavailable right now.';
    }

    const stockMap = {
      'hal': 'HAL', 'lockheed': 'LMT', 'lmt': 'LMT',
      'northrop': 'NOC', 'noc': 'NOC', 'grumman': 'NOC'
    };
    for (const [keyword, symbol] of Object.entries(stockMap)) {
      if (lower.includes(keyword)) {
        const result = await this.fetchMarket();
        if (result.success && result.data[symbol]) {
          return this.formatMarket({ [symbol]: result.data[symbol] });
        }
        return `${symbol} data unavailable right now.`;
      }
    }

    return null;
  }
};


// ============================================================
// EMAIL AGENT — Gmail read, summarise, mark as read
// ============================================================
const EmailAgent = {
  lastFetchedEmails: null,
  isAuthenticated: false,

  async ensureAuth() {
    try {
      const res = await fetch(`${CONFIG.vercelUrl}/api/gmail/emails?max_results=1`)
      if (res.status === 401) {
        UI.addMessage('ai', "I need to connect to your Gmail first. Opening Google sign-in...")
        if (STATE.voiceOutput) VoiceAgent.speak("Opening Google sign-in for Gmail.")
        await window.electronAPI.startGmailAuth()
        UI.addMessage('ai', "Gmail connected. Try your email command again.")
        if (STATE.voiceOutput) VoiceAgent.speak("Gmail connected. Try again.")
        this.isAuthenticated = true
        return false
      }
      this.isAuthenticated = true
      return true
    } catch(e) {
      return false
    }
  },

  async fetchEmails() {
    UI.setStatus('checking emails...')
    try {
      const res = await fetch(`${CONFIG.vercelUrl}/api/gmail/emails`)
      if (res.status === 401) {
        await this.ensureAuth()
        return null
      }
      const data = await res.json()
      this.lastFetchedEmails = data
      return data
    } catch(e) {
      return null
    }
  },

  async markRead(emailIds) {
    try {
      await fetch(`${CONFIG.vercelUrl}/api/gmail/mark-read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email_ids: emailIds })
      })
      return true
    } catch(e) { return false }
  },

  async execute(text) {
    const lower = text.toLowerCase()

    if (lower.includes('mark') && lower.includes('read')) {
      if (!this.lastFetchedEmails) {
        return "No emails loaded yet. Ask me to check your emails first."
      }
      const cats = this.lastFetchedEmails.categories || {}
      if (lower.includes('promotional')) {
        const promoIds = (cats.Promotional || []).map(e => e.id)
        await this.markRead(promoIds)
        return `Marked ${promoIds.length} promotional emails as read ✅`
      }
      const allIds = Object.values(cats).flat().map(e => e.id).filter(Boolean)
      await this.markRead(allIds)
      return `Marked ${allIds.length} emails as read ✅`
    }

    if (lower.includes('email') || lower.includes('inbox') || lower.includes('gmail') || lower.includes('mail')) {
      const authOk = await this.ensureAuth()
      if (!authOk) return null

      const data = await this.fetchEmails()
      if (!data) return "Couldn't reach Gmail right now. Try again in a moment."

      if (data.summary === 'inbox_clear' || !data.total) {
        return "Inbox is clear. Nothing unread right now. 📭"
      }

      const mood = STATE.currentMood
      let response = data.summary

      if (mood === 'stressed') {
        response = "Let me filter the noise for you. " + response
      } else if (mood === 'low') {
        response = "You sure you want to deal with emails right now? Here's what's there: " + response
      }

      const cats = data.categories || {}
      const breakdown = []
      if (cats.Important?.length) breakdown.push(`${cats.Important.length} important`)
      if (cats.College?.length) breakdown.push(`${cats.College.length} from college`)
      if (cats.GitHub?.length) breakdown.push(`${cats.GitHub.length} from GitHub`)
      if (cats.Promotional?.length) breakdown.push(`${cats.Promotional.length} promotional`)
      if (cats.Notifications?.length) breakdown.push(`${cats.Notifications.length} notifications`)

      if (breakdown.length > 0) {
        response += ` — ${breakdown.join(', ')}.`
      }

      response += " Want me to read the important ones?"
      return response
    }

    return null
  }
};


// ============================================================
// YT PLAYER AGENT — YouTube IFrame Player API (mobile only)
// Mobile has no OS-level automation channel the way desktop's
// PCAgent/SendKeys path does, so playback is controlled directly
// through YouTube's own JS player methods instead.
// ============================================================
const YTPlayerAgent = {
  player: null,
  apiReadyPromise: null,
  currentVolume: 70,

  loadApi() {
    if (this.apiReadyPromise) return this.apiReadyPromise;
    this.apiReadyPromise = new Promise((resolve) => {
      if (window.YT && window.YT.Player) { resolve(); return; }
      window.onYouTubeIframeAPIReady = resolve;
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(tag);
    });
    return this.apiReadyPromise;
  },

  async ensurePlayer() {
    await this.loadApi();
    if (this.player) return this.player;
    return new Promise((resolve) => {
      this.player = new YT.Player('ytPlayerFrame', {
        height: '220',
        width: '220',
        playerVars: { enablejsapi: 1, playsinline: 1, controls: 1 },
        events: {
          onReady: () => resolve(this.player),
          onError: (e) => this.handleError(e)
        }
      });
    });
  },

  handleError(e) {
    // 101/150 = video owner has disabled embedded playback — muting won't
    // help here, it's a different failure mode than an autoplay block.
    const restricted = [101, 150].includes(e.data);
    const msg = restricted
      ? "That track's blocked from playing embedded — probably the artist's call. Want me to try another one?"
      : "Had trouble loading that track. Try again in a sec?";
    UI.addMessage('ai', msg);
  },

  showWidget() {
    const el = document.getElementById('ytPlayerWidget');
    if (el) el.style.display = 'block';
  },

  showUnmuteOverlay() {
    const btn = document.getElementById('ytUnmuteBtn');
    if (btn) btn.style.display = 'flex';
  },

  hideUnmuteOverlay() {
    const btn = document.getElementById('ytUnmuteBtn');
    if (btn) btn.style.display = 'none';
  },

  unmute() {
    if (!this.player) return;
    this.player.unMute();
    this.player.setVolume(this.currentVolume);
    this.hideUnmuteOverlay();
  },

  async loadTrack(videoId) {
    await this.ensurePlayer();
    this.showWidget();
    this.hideUnmuteOverlay();
    this.player.unMute();
    this.player.setVolume(this.currentVolume);
    this.player.loadVideoById(videoId);

    // Mobile browsers block unmuted autoplay unless the play() call chains
    // directly off a user gesture — by the time the chat round-trip finishes,
    // that chain is broken. Check shortly after whether playback actually
    // started; if not, fall back to muted autoplay + a tap-to-unmute prompt.
    setTimeout(() => {
      if (!this.player) return;
      const state = this.player.getPlayerState();
      const started = state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING;
      if (!started) {
        this.player.mute();
        this.player.playVideo();
        this.showUnmuteOverlay();
        UI.addMessage('ai', "Looks like your phone's blocking autoplay — tap the player to unmute 🔇");
      }
    }, 1400);
  },

  async pause() {
    await this.ensurePlayer();
    this.player.pauseVideo();
  },

  async resume() {
    await this.ensurePlayer();
    this.player.playVideo();
  },

  async stop() {
    if (!this.player) return;
    this.player.stopVideo();
    const el = document.getElementById('ytPlayerWidget');
    if (el) el.style.display = 'none';
    this.hideUnmuteOverlay();
  },

  async setVolumeDelta(delta) {
    await this.ensurePlayer();
    const current = this.player.getVolume?.() ?? this.currentVolume;
    this.currentVolume = Math.max(0, Math.min(100, current + delta));
    this.player.setVolume(this.currentVolume);
    if (this.player.isMuted()) this.player.unMute();
  },

  async mute() {
    await this.ensurePlayer();
    this.player.mute();
  }
};


// ============================================================
// MUSIC AGENT — YouTube Music Control
// ============================================================
const MusicAgent = {
  queue: { results: [], currentIndex: -1, hasTabOpen: false },
  awaitingMoodResponse: false,

  async execute(text) {
    const lower = text.toLowerCase();

    if (lower.includes('skip') || lower.includes('next song') || lower.includes('next track')) {
      return await this.skip();
    }
    // Broadened from exact-string matching (only caught "stop" / "stop
    // music" / "stop the music" verbatim) to word-boundary keyword
    // detection, so phrasings like "stop playing anything on YouTube
    // until I ask" actually register as a stop command instead of
    // silently falling through to a no-op. Guarded against messages
    // that start with "play" (e.g. a song titled "Don't Stop
    // Believin'") so those still play instead of stopping.
    if (!/^play\b/i.test(text.trim()) && /\bstop\b/.test(lower)) {
      return await this.stop();
    }
    if (lower.includes('what are you playing') || lower.includes('what was that song') || lower.includes('last played') || lower.includes('what song')) {
      return this.lastPlayed();
    }
    if (lower === 'pause' || lower === 'pause music' || lower === 'pause the music') {
      return await this.pause();
    }
    if (lower === 'resume' || lower === 'resume music' || lower === 'play') {
      return await this.resume();
    }
    if (isMobileDevice() && (lower.includes('volume up') || lower.includes('louder'))) {
      return await this.volumeUp();
    }
    if (isMobileDevice() && (lower.includes('volume down') || lower.includes('quieter'))) {
      return await this.volumeDown();
    }
    if (isMobileDevice() && lower.includes('mute') && !lower.includes('unmute')) {
      return await this.muteTrack();
    }

    if (lower.startsWith('play')) {
      let query = text.replace(/^play\s+/i, '').trim();
      
      const isBareRequest = query === 'something' || query === 'music' || query === '';

      if (isBareRequest) {
        const mood = STATE.currentMood;
        if (mood === 'low' || mood === 'stressed') {
          this.awaitingMoodResponse = true;
          return "What kind of mood are you in?";
        } else if (mood === 'hyped') {
          query = 'upbeat hype music';
        } else if (mood === 'focused') {
          query = 'lofi beats';
        }
      }
      return await this.play(query);
    }

    return null;
  },

  async handleMoodResponse(text) {
    this.awaitingMoodResponse = false;
    const trimmed = text.trim();
    const isMeaningfulAnswer = trimmed.length > 2 && !/^(no|nah|nothing|idk|i don'?t know)$/i.test(trimmed);
    const query = isMeaningfulAnswer ? trimmed : 'calm relaxing music';
    return await this.play(query);
  },

  async play(query) {
    try {
      if (!isMobileDevice() && this.queue.hasTabOpen) {
        await PCAgent.tools.browser_focus();
        await PCAgent.tools.browser_close_tab();
      }

      const res = await fetch(`${CONFIG.vercelUrl}/api/youtube?q=${encodeURIComponent(query)}`);
      const data = await res.json();
      if (!data.items || data.items.length === 0) {
        return `Couldn't find anything for "${query}". Try something else?`;
      }

      this.queue.results = data.items.slice(0, 5).map(video => ({
        videoId: video.id.videoId,
        title: video.snippet.title,
        channel: video.snippet.channelTitle,
        url: `https://www.youtube.com/watch?v=${video.id.videoId}`
      }));
      this.queue.currentIndex = 0;

      const current = this.queue.results[0];
      if (isMobileDevice()) {
        await YTPlayerAgent.loadTrack(current.videoId);
      } else {
        await PCAgent.tools.browser_open_url(current.url);
        this.queue.hasTabOpen = true;
      }

      return `Playing ${current.title} 🎵`;
    } catch (e) {
      return `Had trouble playing that. Try again in a moment.`;
    }
  },

  async focusVideoAndToggle() {
    if (!window.electronAPI?.runAction) return;
    await window.electronAPI.runAction('browser.action', { command: 'toggle_video' });
  },

  async pause() {
    if (isMobileDevice()) {
      if (this.queue.currentIndex === -1) return "Nothing is playing right now, buddy.";
      await YTPlayerAgent.pause();
      return 'Paused ⏸️';
    }
    if (!this.queue.hasTabOpen) {
      return "Nothing is playing right now, buddy. You might need to pause it manually if a tab is open.";
    }
    try {
      await this.focusVideoAndToggle();
      return 'Paused ⏸️';
    } catch (e) {
      return "Couldn't pause automatically. You might need to hit space manually.";
    }
  },

  async resume() {
    if (isMobileDevice()) {
      if (this.queue.currentIndex === -1) return "Nothing is playing right now, buddy.";
      await YTPlayerAgent.resume();
      return 'Resumed ▶️';
    }
    if (!this.queue.hasTabOpen) {
      return "Nothing is playing right now, buddy.";
    }
    try {
      await this.focusVideoAndToggle();
      return 'Resumed ▶️';
    } catch (e) {
      return "Couldn't resume automatically. You might need to hit space manually.";
    }
  },

  async volumeUp() {
    if (this.queue.currentIndex === -1) return "Nothing's playing to adjust, buddy.";
    await YTPlayerAgent.setVolumeDelta(10);
    return 'Volume up 🔊';
  },

  async volumeDown() {
    if (this.queue.currentIndex === -1) return "Nothing's playing to adjust, buddy.";
    await YTPlayerAgent.setVolumeDelta(-10);
    return 'Volume down 🔉';
  },

  async muteTrack() {
    if (this.queue.currentIndex === -1) return "Nothing's playing to mute, buddy.";
    await YTPlayerAgent.mute();
    return 'Muted 🔇';
  },

  async skip() {
    if (this.queue.currentIndex + 1 >= this.queue.results.length) {
      return "That was the last one in the queue. Want me to find something else?";
    }
    if (isMobileDevice()) {
      this.queue.currentIndex++;
      const current = this.queue.results[this.queue.currentIndex];
      await YTPlayerAgent.loadTrack(current.videoId);
      return `Next up: ${current.title} ⏭️`;
    }
    try {
      await PCAgent.tools.browser_focus();
      await PCAgent.tools.browser_close_tab();
      this.queue.currentIndex++;
      const current = this.queue.results[this.queue.currentIndex];
      await PCAgent.tools.browser_open_url(current.url);
      return `Next up: ${current.title} ⏭️`;
    } catch (e) {
      if (this.queue.currentIndex + 1 < this.queue.results.length) {
        this.queue.currentIndex++;
        const next = this.queue.results[this.queue.currentIndex];
        try {
          await PCAgent.tools.browser_open_url(next.url);
          return `Skipped ahead to: ${next.title} ⏭️`;
        } catch (e2) {
          return "Couldn't skip to the next track. You might need to click manually.";
        }
      }
      return "Couldn't skip to the next track. You might need to click manually.";
    }
  },

  async stop() {
    if (isMobileDevice()) {
      await YTPlayerAgent.stop();
      this.queue = { results: [], currentIndex: -1, hasTabOpen: false };
      return 'Music stopped 🔇';
    }
    if (this.queue.hasTabOpen) {
      await PCAgent.tools.browser_focus();
      await PCAgent.tools.browser_close_tab();
    }
    this.queue = { results: [], currentIndex: -1, hasTabOpen: false };
    return 'Music stopped 🔇';
  },

  lastPlayed() {
    if (this.queue.currentIndex === -1 || this.queue.results.length === 0) {
      return "Nothing has been played this session.";
    }
    const current = this.queue.results[this.queue.currentIndex];
    return `Last thing I played was "${current.title}" by ${current.channel} 🎵`;
  }
};


// ============================================================
// AGENT 2 — SEARCH AGENT
// ============================================================
const SearchAgent = {
  async search(query) {
    try {
      const res = await fetch(`${CONFIG.vercelUrl}/api/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query })
      });
      const data = await res.json();
      if (data.results && data.results.length > 0) {
        return data.results.map(r => `${r.title}: ${r.content}`).join('\n\n');
      }
      return null;
    } catch(e) { return null; }
  }
};


// ============================================================
// AGENT 3 — YOUTUBE AGENT
// ============================================================
const YouTubeAgent = {
  async search(query) {
    try {
      const res = await fetch(`${CONFIG.vercelUrl}/api/youtube?q=${encodeURIComponent(query)}`);
      const data = await res.json();
      if (data.items && data.items.length > 0) {
        const video = data.items[0];
        return {
          videoId: video.id.videoId,
          title: video.snippet.title,
          url: `https://www.youtube.com/watch?v=${video.id.videoId}`
        };
      }
      return null;
    } catch(e) { return null; }
  },

  async play(text) {
    // Never fall back to searching the raw sentence when there's no
    // clear "play X" pattern — that previously meant any message routed
    // to the 'youtube' category without matching this regex (e.g. a
    // stop command that happens to mention "YouTube") would get its
    // entire text used as a search query and silently open whatever
    // video YouTube returned. Do nothing instead of guessing.
    const match = text.match(/play (.+)/i);
    if (!match) return null;
    const query = match[1];
    const result = await this.search(query);
    if (result) {
      window.open(result.url, '_blank');
      return `Playing "${result.title}" on YouTube 🎵`;
    }
    return null;
  }
};


// ============================================================
// AGENT 4 — PC AGENT
// ============================================================
const PCAgent = {
  tools: {
    open_youtube:    () => { window.open('https://youtube.com', '_blank'); return 'Opening YouTube 🎬'; },
    open_google:     () => { window.open('https://google.com', '_blank'); return 'Opening Google 🔍'; },
    open_spotify:    () => { window.open('https://open.spotify.com', '_blank'); return 'Opening Spotify 🎵'; },
    open_whatsapp:   () => { window.open('https://web.whatsapp.com', '_blank'); return 'Opening WhatsApp 💬'; },
    open_instagram:  () => { window.open('https://instagram.com', '_blank'); return 'Opening Instagram 📸'; },
    open_gmail:      () => { window.open('https://mail.google.com', '_blank'); return 'Opening Gmail 📧'; },
    open_github:     () => { window.open('https://github.com/saurabh0198', '_blank'); return 'Opening your GitHub 💻'; },
    open_linkedin:   () => { window.open('https://linkedin.com', '_blank'); return 'Opening LinkedIn 💼'; },
    search_youtube:  (q) => { window.open(`https://youtube.com/results?search_query=${encodeURIComponent(q)}`, '_blank'); return `Searching YouTube for "${q}" 🎬`; },
    search_google:   (q) => { window.open(`https://google.com/search?q=${encodeURIComponent(q)}`, '_blank'); return `Searching Google for "${q}" 🔍`; },
    play_music:      (q) => { window.open(`https://open.spotify.com/search/${encodeURIComponent(q)}`, '_blank'); return `Playing "${q}" on Spotify 🎵`; },
    open_notepad:    async () => {
      if (!window.electronAPI?.runAction) return 'Opening apps requires the desktop app.';
      const res = await window.electronAPI.runAction('app.open', { app: 'notepad' });
      if (!res?.success) return res?.error || 'Blocked: could not open Notepad.';
      return 'Opening Notepad 📝';
    },
    open_calculator: async () => {
      if (!window.electronAPI?.runAction) return 'Opening apps requires the desktop app.';
      const res = await window.electronAPI.runAction('app.open', { app: 'calculator' });
      if (!res?.success) return res?.error || 'Blocked: could not open Calculator.';
      return 'Opening Calculator 🧮';
    },
    open_explorer:   async () => {
      if (!window.electronAPI?.runAction) return 'Opening apps requires the desktop app.';
      const res = await window.electronAPI.runAction('app.open', { app: 'explorer' });
      if (!res?.success) return res?.error || 'Blocked: could not open File Explorer.';
      return 'Opening File Explorer 📁';
    },
    open_vscode:     async () => {
      if (!window.electronAPI?.runAction) return 'Opening apps requires the desktop app.';
      const res = await window.electronAPI.runAction('app.open', { app: 'vscode' });
      if (!res?.success) return res?.error || 'Blocked: could not open VS Code.';
      return 'Opening VS Code 💻';
    },
    open_chrome:     async () => {
      if (!window.electronAPI?.runAction) return 'Opening apps requires the desktop app.';
      const res = await window.electronAPI.runAction('app.open', { app: 'chrome' });
      if (!res?.success) return res?.error || 'Blocked: could not open Chrome.';
      return 'Opening Chrome 🌐';
    },
    open_task_manager: async () => {
      if (!window.electronAPI?.runAction) return 'Opening apps requires the desktop app.';
      const res = await window.electronAPI.runAction('app.open', { app: 'task_manager' });
      if (!res?.success) return res?.error || 'Blocked: could not open Task Manager.';
      return 'Opening Task Manager ⚙️';
    },
    shutdown:        async () => {
      if (!window.electronAPI?.runAction) return 'Power actions require the desktop app.';
      const res = await window.electronAPI.runAction('power.shutdown', {});
      if (!res?.success) return res?.error || 'Shutdown cancelled.';
      return 'Shutting down in 30 seconds ⚠️';
    },
    restart:         async () => {
      if (!window.electronAPI?.runAction) return 'Power actions require the desktop app.';
      const res = await window.electronAPI.runAction('power.restart', {});
      if (!res?.success) return res?.error || 'Restart cancelled.';
      return 'Restarting in 30 seconds 🔄';
    },
    cancel_shutdown: async () => {
      if (!window.electronAPI?.runAction) return 'Power actions require the desktop app.';
      const res = await window.electronAPI.runAction('power.cancel_shutdown', {});
      if (!res?.success) return res?.error || 'Could not cancel shutdown.';
      return 'Shutdown cancelled ✅';
    },
    take_screenshot: async () => { await window.electronAPI?.takeScreenshot(); return 'Screenshot taken 📸'; },
    system_info: async () => {
      const info = await window.electronAPI?.getSystemInfo();
      if (info) return `💻 ${info.hostname} | RAM: ${info.freeMemory} free of ${info.totalMemory} | Uptime: ${info.uptime}`;
      return 'Getting system info...';
    },
    volume_up: async () => {
      if (!window.electronAPI?.runAction) return 'Volume control requires the desktop app.';
      const res = await window.electronAPI.runAction('volume.adjust', { direction: 'up' });
      if (!res?.success) return res?.error || 'Could not adjust volume.';
      return 'Volume up 🔊';
    },
    volume_down: async () => {
      if (!window.electronAPI?.runAction) return 'Volume control requires the desktop app.';
      const res = await window.electronAPI.runAction('volume.adjust', { direction: 'down' });
      if (!res?.success) return res?.error || 'Could not adjust volume.';
      return 'Volume down 🔉';
    },
    mute: async () => {
      if (!window.electronAPI?.runAction) return 'Volume control requires the desktop app.';
      const res = await window.electronAPI.runAction('volume.adjust', { direction: 'mute' });
      if (!res?.success) return res?.error || 'Could not mute.';
      return 'Muted 🔇';
    },

    // ── Browser Control Tools ────────────────────────────────
    browser_open_url: async (url) => {
      const resolved = PCAgent.resolveUrl(url);
      if (!window.electronAPI?.runAction) return 'Browser open requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.open_url', { url: resolved });
      if (!res?.success) return res?.error || 'Blocked: could not open URL.';
      return `Opening ${res.output} 🌐`;
    },

    browser_new_tab: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'new_tab' });
      if (!res?.success) return res?.error || 'Could not open new tab.';
      return 'New tab opened 🔖';
    },

    browser_close_tab: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'close_tab' });
      if (!res?.success) return res?.error || 'Could not close tab.';
      return 'Tab closed ✅';
    },

    browser_next_tab: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'next_tab' });
      if (!res?.success) return res?.error || 'Could not switch tab.';
      return 'Switched to next tab 🔀';
    },

    browser_prev_tab: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'prev_tab' });
      if (!res?.success) return res?.error || 'Could not switch tab.';
      return 'Switched to previous tab 🔀';
    },

    browser_tab_1: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'tab_1' });
      if (!res?.success) return res?.error || 'Could not switch to tab 1.';
      return 'Switched to tab 1 🔀';
    },

    browser_tab_2: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'tab_2' });
      if (!res?.success) return res?.error || 'Could not switch to tab 2.';
      return 'Switched to tab 2 🔀';
    },

    browser_tab_3: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'tab_3' });
      if (!res?.success) return res?.error || 'Could not switch to tab 3.';
      return 'Switched to tab 3 🔀';
    },

    browser_search_google: async (query) => {
      const url = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
      if (!window.electronAPI?.runAction) return 'Browser search requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.open_url', { url });
      if (!res?.success) return res?.error || 'Blocked: could not open search.';
      return `Searching Google for "${query}" 🔍`;
    },

    browser_scroll_down: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'scroll_down' });
      if (!res?.success) return res?.error || 'Could not scroll down.';
      return 'Scrolled down 👇';
    },

    browser_scroll_up: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'scroll_up' });
      if (!res?.success) return res?.error || 'Could not scroll up.';
      return 'Scrolled up 👆';
    },

    browser_scroll_top: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'scroll_top' });
      if (!res?.success) return res?.error || 'Could not scroll to top.';
      return 'Scrolled to top ⬆️';
    },

    browser_scroll_bottom: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'scroll_bottom' });
      if (!res?.success) return res?.error || 'Could not scroll to bottom.';
      return 'Scrolled to bottom ⬇️';
    },

    browser_focus: async () => {
      if (!window.electronAPI?.runAction) return 'Browser control requires the desktop app.';
      const res = await window.electronAPI.runAction('browser.action', { command: 'focus' });
      if (!res?.success) return res?.error || 'Could not focus Chrome.';
      return 'Focused Chrome 🌐';
    },
  },

  resolveUrl(input) {
    const siteMap = {
      'youtube': 'https://youtube.com',
      'google': 'https://google.com',
      'github': 'https://github.com/saurabh0198',
      'gmail': 'https://mail.google.com',
      'netflix': 'https://netflix.com',
      'twitter': 'https://twitter.com',
      'x': 'https://x.com',
      'instagram': 'https://instagram.com',
      'whatsapp': 'https://web.whatsapp.com',
      'linkedin': 'https://linkedin.com',
      'spotify': 'https://open.spotify.com',
      'reddit': 'https://reddit.com',
      'chatgpt': 'https://chat.openai.com',
      'claude': 'https://claude.ai',
      'notion': 'https://notion.so',
      'figma': 'https://figma.com',
      'vercel': 'https://vercel.com',
      'render': 'https://render.com',
      'supabase': 'https://supabase.com',
    };
    const lower = input.toLowerCase().trim();
    if (siteMap[lower]) return siteMap[lower];
    if (lower.startsWith('http://') || lower.startsWith('https://')) return input.trim();
    if (/^[a-z][a-z0-9+-]*:/i.test(lower) || /^[a-z][a-z0-9+.-]*:\/\//i.test(lower)) return input.trim();
    if (lower.includes('.')) return `https://${lower}`;
    return `https://www.google.com/search?q=${encodeURIComponent(input)}`;
  },

  async execute(text) {
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          call_type: 'utility',
          system: `You are a PC tool detector. Respond with ONLY a JSON array of actions like:
[{"tool": "open_youtube"}, {"tool": "search_youtube", "query": "lofi beats"}]
Available tools: open_youtube, open_google, open_spotify, open_whatsapp, open_instagram, open_gmail, open_github, open_linkedin, search_youtube, search_google, play_music, open_notepad, open_calculator, open_explorer, open_vscode, open_chrome, open_task_manager, shutdown, restart, cancel_shutdown, take_screenshot, system_info, volume_up, volume_down, mute, browser_open_url (needs query: the URL or site name), browser_new_tab, browser_close_tab, browser_next_tab, browser_prev_tab, browser_tab_1, browser_tab_2, browser_tab_3, browser_search_google (needs query: the search term), browser_scroll_down, browser_scroll_up, browser_scroll_top, browser_scroll_bottom, browser_focus.
If no tool matches, respond with [{"tool": "none"}].`,
          messages: [{ role: 'user', content: text }]
        })
      });
      const data = await res.json();
      const raw = parseBackendResponse(data);
      if (!raw) return null;
      const actions = JSON.parse(raw.replace(/```json|```/g, '').trim());
      if (!actions.length || actions[0].tool === 'none') return null;

      const results = [];
      for (const action of actions) {
        if (this.tools[action.tool]) {
          const result = await this.tools[action.tool](action.query || '');
          if (result) results.push(result);
        }
      }
      return results.length > 0 ? results.join(' · ') : null;
    } catch(e) { return null; }
  }
};


// ============================================================
// AGENT 7 — FILE AGENT (NEW)
// Create, read, list files via Electron
// ============================================================
const FileAgent = {
  toolMap: {
    open_downloads: async () => {
      if (!window.electronAPI?.runAction) return 'Opening folders requires the desktop app.';
      const res = await window.electronAPI.runAction('folder.open', { folder: 'downloads' });
      if (!res?.success) return res?.error || 'Blocked: could not open Downloads folder.';
      return 'Opening Downloads folder 📁';
    },
    open_desktop:   async () => {
      if (!window.electronAPI?.runAction) return 'Opening folders requires the desktop app.';
      const res = await window.electronAPI.runAction('folder.open', { folder: 'desktop' });
      if (!res?.success) return res?.error || 'Blocked: could not open Desktop folder.';
      return 'Opening Desktop folder 🖥️';
    },
    open_documents: async () => {
      if (!window.electronAPI?.runAction) return 'Opening folders requires the desktop app.';
      const res = await window.electronAPI.runAction('folder.open', { folder: 'documents' });
      if (!res?.success) return res?.error || 'Blocked: could not open Documents folder.';
      return 'Opening Documents folder 📂';
    },
    open_project:   async () => {
      if (!window.electronAPI?.runAction) return 'Opening folders requires the desktop app.';
      const res = await window.electronAPI.runAction('folder.open', { folder: 'project' });
      if (!res?.success) return res?.error || 'Blocked: could not open SEVO project folder.';
      return 'Opening SEVO project folder 🚀';
    },
    create_file:    async (args = {}) => {
      const filename = args.filename || `sevo_note_${Date.now()}.txt`;
      const content = args.content || '';
      if (!window.electronAPI?.runAction) return 'File creation requires the desktop app.';
      const res = await window.electronAPI.runAction('file.create', { filename, content });
      if (!res?.success) return res?.error || 'Blocked: file could not be created.';
      return `Created file "${res.output}" on your Desktop 📄`;
    }
  },

  async execute(text) {
    try {
      const lower = text.toLowerCase();

      // Create file
      if (lower.includes('create') || lower.includes('make') || lower.includes('new file')) {
        const nameMatch = text.match(/(?:called|named|file)\s+["']?([a-zA-Z0-9_\-. ]+)["']?/i);
        const contentMatch = text.match(/(?:with content|write|containing)\s+["']?(.+)["']?$/i);
        const filename = nameMatch ? nameMatch[1].trim() : `sevo_note_${Date.now()}.txt`;
        const content = contentMatch ? contentMatch[1].trim() : '';
        if (!window.electronAPI?.runAction) return 'File creation requires the desktop app.';
        const res = await window.electronAPI.runAction('file.create', { filename, content });
        if (!res?.success) return res?.error || 'Blocked: file could not be created.';
        return `Created file "${res.output}" on your Desktop 📄`;
      }

      // Open downloads
      if (lower.includes('download')) {
        if (!window.electronAPI?.runAction) return 'Opening folders requires the desktop app.';
        const res = await window.electronAPI.runAction('folder.open', { folder: 'downloads' });
        if (!res?.success) return res?.error || 'Blocked: could not open Downloads folder.';
        return 'Opening Downloads folder 📁';
      }

      // Open desktop
      if (lower.includes('desktop')) {
        if (!window.electronAPI?.runAction) return 'Opening folders requires the desktop app.';
        const res = await window.electronAPI.runAction('folder.open', { folder: 'desktop' });
        if (!res?.success) return res?.error || 'Blocked: could not open Desktop folder.';
        return 'Opening Desktop folder 🖥️';
      }

      // Open documents
      if (lower.includes('document')) {
        if (!window.electronAPI?.runAction) return 'Opening folders requires the desktop app.';
        const res = await window.electronAPI.runAction('folder.open', { folder: 'documents' });
        if (!res?.success) return res?.error || 'Blocked: could not open Documents folder.';
        return 'Opening Documents folder 📂';
      }

      // Open MyAssistant folder
      if (lower.includes('sevo') || lower.includes('myassistant') || lower.includes('project')) {
        if (!window.electronAPI?.runAction) return 'Opening folders requires the desktop app.';
        const res = await window.electronAPI.runAction('folder.open', { folder: 'project' });
        if (!res?.success) return res?.error || 'Blocked: could not open SEVO project folder.';
        return 'Opening SEVO project folder 🚀';
      }

      return null;
    } catch(e) { return `File operation failed: ${e.message}`; }
  }
};


// ============================================================
// AGENT 8 — CLIPBOARD AGENT (NEW)
// Copy text to clipboard, read clipboard
// ============================================================
const ClipboardAgent = {
  async execute(text) {
    try {
      const lower = text.toLowerCase();

      // Copy something specific
      const copyMatch = text.match(/copy\s+["']?(.+?)["']?\s*(?:to clipboard)?$/i);
      if (copyMatch) {
        const toCopy = copyMatch[1].trim();
        await navigator.clipboard.writeText(toCopy);
        return `Copied to clipboard: "${toCopy}" 📋`;
      }

      // Read clipboard
      if (lower.includes('read clipboard') || lower.includes('what\'s in clipboard') || lower.includes('clipboard content')) {
        const content = await navigator.clipboard.readText();
        return content ? `Clipboard contains: "${content.slice(0, 200)}"` : 'Clipboard is empty';
      }

      // Clear clipboard
      if (lower.includes('clear clipboard')) {
        await navigator.clipboard.writeText('');
        return 'Clipboard cleared 🗑️';
      }

      return null;
    } catch(e) { return 'Clipboard access failed — try granting permissions'; }
  }
};


// ============================================================
// AGENT 9 — REMINDER AGENT (NEW)
// Set, list, delete reminders
// ============================================================
const ReminderAgent = {
  reminders: JSON.parse(localStorage.getItem('sevo_reminders') || '[]'),
  checkInterval: null,

  init() {
    // Hotfix: was 30000ms — against a 60-second reminder (a common real
    // test case) that's up to 50% worst-case timing error. 5s tightens
    // that substantially. Doesn't fix full background-tab suspension
    // (see checkReminders' notification comment) — just precision while
    // the tab is actually alive and running.
    this.checkInterval = setInterval(() => this.checkReminders(), 5000);
    this.checkReminders();
  },

  // Only prompts once real reminder-setting actually happens, not
  // proactively at boot — no unsolicited permission prompt on every load.
  async requestNotificationPermission() {
    if (!('Notification' in window)) return false;
    if (Notification.permission === 'granted') return true;
    if (Notification.permission === 'denied') return false;
    try {
      const perm = await Notification.requestPermission();
      return perm === 'granted';
    } catch(e) { return false; }
  },

  parseTime(text) {
    const now = new Date();
    // "at 6pm", "at 18:00"
    const atMatch = text.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (atMatch) {
      let hours = parseInt(atMatch[1]);
      const minutes = parseInt(atMatch[2] || '0');
      const ampm = atMatch[3]?.toLowerCase();
      if (ampm === 'pm' && hours < 12) hours += 12;
      if (ampm === 'am' && hours === 12) hours = 0;
      const target = new Date();
      target.setHours(hours, minutes, 0, 0);
      if (target < now) target.setDate(target.getDate() + 1);
      return target;
    }
    // Hotfix: was rigidly "in X minutes/hours" only — rejected real
    // phrasings like "after 1 min", "of 1 min", and a bare "5 min" with
    // no preposition at all. The preposition is now optional and widened
    // to in/after/of, so all four forms parse the same way.
    const durationMatch = text.match(/(?:\b(?:in|after|of)\s+)?(\d+)\s*(minutes?|hours?|mins?|hrs?)\b/i);
    if (durationMatch) {
      const val = parseInt(durationMatch[1]);
      const unit = durationMatch[2].toLowerCase();
      const ms = unit.startsWith('h') ? val * 3600000 : val * 60000;
      return new Date(now.getTime() + ms);
    }
    return null;
  },

  async execute(text) {
    const lower = text.toLowerCase();

    // List reminders
    if (lower.includes('list reminder') || lower.includes('my reminder') || lower.includes('show reminder')) {
      if (this.reminders.length === 0) return 'No reminders set bro ⏰';
      const list = this.reminders.map((r, i) =>
        `${i+1}. "${r.message}" at ${new Date(r.time).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}`
      ).join('\n');
      return `Your reminders:\n${list}`;
    }

    // Delete reminder
    if (lower.includes('delete reminder') || lower.includes('remove reminder') || lower.includes('cancel reminder')) {
      this.reminders = [];
      localStorage.setItem('sevo_reminders', JSON.stringify(this.reminders));
      return 'All reminders cleared ✅';
    }

    // Set reminder
    if (lower.includes('remind') || lower.includes('reminder')) {
      const time = this.parseTime(text);
      if (!time) return 'I need a time bro — try "remind me to eat at 7pm", "remind me in 30 minutes", or "remind me after 5 min"';

      // Hotfix: message extraction used to be a lazy stop-word regex that
      // broke down whenever there was no real task text before the time
      // phrase (e.g. "remind me after 1 min" captured "after 1 min" as
      // the literal message). Now: strip out whichever time-phrase form
      // actually matched, then strip the leading "remind"/"set a
      // reminder" scaffolding — whatever's left is the real task,
      // regardless of which phrasing was used.
      const rest = text
        .replace(/\bat\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?/i, '')
        .replace(/\b(?:in|after|of)?\s*\d+\s*(?:minutes?|hours?|mins?|hrs?)\b/i, '')
        .replace(/^\s*set\s+(?:a\s+)?remind(?:er)?\s*/i, '')
        .replace(/^\s*remind(?:\s+me)?\s*(?:to\s+)?/i, '')
        .replace(/^\s*(?:of|at|in|after)\s+/i, '')
        .trim();
      const message = rest || 'Check this';

      const reminder = { id: Date.now(), message, time: time.getTime() };
      this.reminders.push(reminder);
      localStorage.setItem('sevo_reminders', JSON.stringify(this.reminders));
      this.requestNotificationPermission(); // fire-and-forget, doesn't block the confirmation reply
      return `Reminder set: "${message}" at ${time.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })} ⏰`;
    }

    return null;
  },

  checkReminders() {
    const now = Date.now();
    const due = this.reminders.filter(r => r.time <= now);
    due.forEach(r => {
      UI.addMessage('ai', `⏰ Reminder: ${r.message}`);
      if (STATE.voiceOutput) VoiceAgent.speak(`Hey bro, reminder: ${r.message}`);
      // Hotfix: previously ONLY an in-chat message — invisible unless the
      // tab is actively open and visible. A real OS-level notification at
      // least survives the tab being minimized/unfocused (not fully
      // backgrounded/suspended, which mobile browsers can still throttle
      // — that needs real Web Push + a server-side scheduler, a much
      // bigger build than this fix; flagged separately, not done here).
      if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification('SEVO Reminder', { body: r.message, icon: './icon-192.png' }); } catch(e) {}
      }
    });
    if (due.length > 0) {
      this.reminders = this.reminders.filter(r => r.time > now);
      localStorage.setItem('sevo_reminders', JSON.stringify(this.reminders));
    }
  }
};


// ============================================================
// AGENT 10 — BATTERY + SYSTEM STATS AGENT (NEW)
// ============================================================
const BatteryAgent = {
  async execute(text) {
    try {
      const lower = text.toLowerCase();
      if (!lower.includes('battery') && !lower.includes('power') && !lower.includes('charge')) return null;

      if ('getBattery' in navigator) {
        const battery = await navigator.getBattery();
        const pct = Math.round(battery.level * 100);
        const charging = battery.charging;
        const timeLeft = charging
          ? battery.chargingTime === Infinity ? '' : ` · Full in ${Math.round(battery.chargingTime / 60)} min`
          : battery.dischargingTime === Infinity ? '' : ` · ${Math.round(battery.dischargingTime / 60)} min left`;
        const emoji = pct > 60 ? '🔋' : pct > 20 ? '🪫' : '⚠️';
        return `${emoji} Battery: ${pct}% ${charging ? '⚡ Charging' : 'Not charging'}${timeLeft}`;
      }

      // Fallback via safe main-process action
      const res = await window.electronAPI?.runAction('system.battery', {});
      return res?.success && res.output ? `🔋 Battery: ~${res.output.trim()}%` : 'Could not read battery info';
    } catch(e) { return 'Battery info unavailable'; }
  }
};


// ============================================================
// AGENT 11 — APP SWITCHER AGENT (NEW)
// Switch between open windows
// ============================================================
const AppSwitchAgent = {
  appMap: {
    'chrome': 'chrome',
    'vscode': 'code',
    'vs code': 'code',
    'visual studio': 'code',
    'notepad': 'notepad',
    'explorer': 'explorer',
    'file explorer': 'explorer',
    'task manager': 'taskmgr',
    'calculator': 'calc',
    'whatsapp': 'WhatsApp',
    'spotify': 'Spotify',
  },

  async execute(text) {
    try {
      const lower = text.toLowerCase();
      if (!lower.includes('switch') && !lower.includes('focus') && !lower.includes('bring up')) return null;

      for (const [keyword, process] of Object.entries(this.appMap)) {
        if (lower.includes(keyword)) {
          if (!window.electronAPI?.runAction) return 'Switching apps requires the desktop app.';
          const res = await window.electronAPI.runAction('app.focus', { app: process });
          if (!res?.success) return res?.error || `Could not switch to ${keyword}.`;
          return `Switched to ${keyword} 🔀`;
        }
      }
      return null;
    } catch(e) { return null; }
  }
};


// ============================================================
// AGENT 12 — SMART ERROR HANDLER (NEW)
// Gives human-readable errors instead of silent crashes
// ============================================================
const ErrorAgent = {
  diagnose(error, context) {
    const msg = error?.message || String(error);
    if (msg.includes('fetch') || msg.includes('network') || msg.includes('Failed to fetch')) {
      return `Backend is sleeping (Render free tier). Give it 30 seconds and try again ⏳`;
    }
    if (msg.includes('undefined') || msg.includes('null')) {
      return `Got an unexpected response from the backend. Try again in a moment 🔄`;
    }
    if (msg.includes('JSON')) {
      return `Backend sent something weird. Probably waking up — try again in 10 seconds ⚡`;
    }
    return `Something broke in ${context}: ${msg}`;
  }
};


// ============================================================
// AGENT 5 — CHAT AGENT
// ============================================================
const ChatAgent = {
  buildSystemPrompt(mood) {
    return `Current date and time: ${getCurrentDateTime()}

About him: ${USER_PROFILE.context}. He's from ${USER_PROFILE.location}. His nickname is ${USER_PROFILE.nickname} — use it naturally.

Current weather in Siliguri: ${STATE.currentWeather}.

His current mood signal: ${mood}

ADAPT YOUR RESPONSE TONE BASED ON HIS MOOD:
- stressed → calm, reassuring, shorter responses, no overwhelming information, be his anchor
- hyped → match his energy, punchy responses, celebrate with him
- low → warm, soft, present, no task-pushing, just be there for him, gentle
- neutral → standard SEVO personality, no adjustment needed
- focused → sharp, efficient, minimal personality, just get things done fast
- frustrated → patient, acknowledge what's wrong first then help, zero lecturing, never dismissive

CAPABILITIES: You can control ${USER_PROFILE.nickname}'s PC — open apps, websites, control volume, take screenshots, create files, set reminders, check battery, switch apps. When asked to do these, confirm confidently that you're doing it. Never say you "can't access the computer".`;
  },

  buildContextBlocks(searchContext = '') {
    const blocks = [];
    const smartMemory = MemoryAgent.getSmartMemory();
    if (smartMemory) {
      blocks.push({ type: 'confirmed', label: 'What you remember about him', content: smartMemory });
    }
    if (searchContext) {
      blocks.push({ type: 'confirmed', label: 'Real-time web search results', content: searchContext });
    }
    if (STATE.previousEmotionalSummary) {
      blocks.push({
        type: 'inferred',
        label: 'Last session summary',
        content: `${STATE.previousEmotionalSummary} Topics that may still be open: ${STATE.previousKeyTopics}.`
      });
    }
    return blocks;
  },

  async respond(userMessage, searchContext = '', mood = 'neutral') {
    const systemPrompt = this.buildSystemPrompt(mood);
    const contextBlocks = this.buildContextBlocks(searchContext);

    let res;
    try {
      res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          call_type: 'companion',
          mode: STATE.gentleMode ? 'gentle' : 'normal',
          tone: STATE.tonePreset,
          address_name: STATE.addressName,
          system: systemPrompt,
          context_blocks: contextBlocks,
          messages: MemoryAgent.getRecent(20)
        })
      });
    } catch (e) {
      throw new Error('SEVO_OFFLINE');
    }
    if (!res.ok) {
      // Phase 7 Spec 5 — structured rate-limit/abuse responses carry a
      // typed `detail` object; anything else falls through to the
      // existing generic offline handling unchanged.
      let detail = null;
      try { detail = (await res.json())?.detail; } catch (e) { /* not JSON, ignore */ }
      if (detail && typeof detail === 'object') {
        if (detail.type === 'rate_limit_cap') {
          const err = new Error('SEVO_RATE_LIMITED');
          err.capResetAt = detail.cap_reset_at;
          throw err;
        }
        if (detail.type === 'blocked') {
          throw new Error('SEVO_BLOCKED');
        }
        if (detail.type === 'system_overload') {
          throw new Error('SEVO_OVERLOADED');
        }
      }
      throw new Error('SEVO_OFFLINE');
    }
    const data = await res.json();
    if (data.error) throw new Error(data.error.message || 'Backend error');
    const reply = parseBackendResponse(data);
    if (!reply) throw new Error('Empty response from backend');
    // Phase 7 Spec 7 — gentle-mode responses may signal the support-card
    // should appear alongside this message (backend's judgment call, not
    // shown on every message — see main.py's gentle-mode instruction).
    return { content: reply, showSupportCard: data?.show_support_card === true };
  }
};


// ============================================================
// AGENT 6 — VOICE AGENT
// ============================================================
const VoiceAgent = {
  async speakElevenLabs(text) {
    try {
      const clean = text.replace(/[#*`]/g, '').replace(/<[^>]*>/g, '').slice(0, 500);
      if (window.electronAPI?.speakElevenLabs) {
        document.getElementById('mainAvatar').classList.add('speaking');
        UI.setStatus('speaking...');
        const result = await window.electronAPI.speakElevenLabs({ text: clean });
        
        if (result && result.audio) {
          const audioBytes = Uint8Array.from(atob(result.audio), c => c.charCodeAt(0));
          const blob = new Blob([audioBytes], { type: result.content_type });
          const audioUrl = URL.createObjectURL(blob);
          const audio = new Audio(audioUrl);
          audio.onplay = () => { document.getElementById('mainAvatar').classList.add('speaking'); UI.setStatus('speaking...'); };
          audio.onended = () => { document.getElementById('mainAvatar').classList.remove('speaking'); UI.setStatus('SYSTEM ONLINE'); URL.revokeObjectURL(audioUrl); };
          await audio.play();
          return true;
        } else if (result === 'done' || (result && !result.audio)) {
          // Fallback handled playback itself
          document.getElementById('mainAvatar').classList.remove('speaking');
          UI.setStatus('SYSTEM ONLINE');
          return true;
        }
        document.getElementById('mainAvatar').classList.remove('speaking');
        UI.setStatus('SYSTEM ONLINE');
        return false;
      } else {
        const res = await fetch(`${CONFIG.vercelUrl}/api/speak`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: clean })
        });
        if (!res.ok) throw new Error('ElevenLabs failed');
        const json = await res.json();
        const audioBytes = Uint8Array.from(atob(json.audio), c => c.charCodeAt(0));
        const blob = new Blob([audioBytes], { type: json.content_type });
        const audioUrl = URL.createObjectURL(blob);
        const audio = new Audio(audioUrl);
        audio.onplay = () => { document.getElementById('mainAvatar').classList.add('speaking'); UI.setStatus('speaking...'); };
        audio.onended = () => { document.getElementById('mainAvatar').classList.remove('speaking'); UI.setStatus('SYSTEM ONLINE'); URL.revokeObjectURL(audioUrl); };
        await audio.play();
        return true;
      }
    } catch(e) { STATE.elevenLabsAvailable = false; return false; }
  },

  speakGoogle(text) {
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const clean = text.replace(/[#*`]/g, '').replace(/<[^>]*>/g, '');
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.lang = 'en-US';
    utterance.rate = 0.95;
    utterance.pitch = 1.4;
    const voices = window.speechSynthesis.getVoices();
    const preferred = voices.find(v => v.lang.includes('en') && v.name.includes('Google') && v.name.toLowerCase().includes('female'));
    const fallback = voices.find(v => v.lang.includes('en') && v.name.includes('Google'));
    if (preferred) utterance.voice = preferred;
    else if (fallback) utterance.voice = fallback;
    utterance.onstart = () => { document.getElementById('mainAvatar').classList.add('speaking'); UI.setStatus('speaking...'); };
    utterance.onend = () => { document.getElementById('mainAvatar').classList.remove('speaking'); UI.setStatus('SYSTEM ONLINE'); };
    window.speechSynthesis.speak(utterance);
  },

  async speak(text) {
    if (STATE.elevenLabsAvailable) {
      const success = await this.speakElevenLabs(text);
      if (!success) this.speakGoogle(text);
    } else {
      this.speakGoogle(text);
    }
  }
};


// ============================================================
// COORDINATOR — Routes intents to agents
// ============================================================
const Coordinator = {

  async classify(text) {
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          call_type: 'utility',
          system: `You are a message router. A message can have MULTIPLE intents. Respond with ONLY a comma-separated list of applicable categories, nothing else.

Categories:
"chat" — general conversation, opinions, AI knowledge, questions
"search" — needs real-time internet data: live news, current prices, today's weather, live scores, recent events
"youtube" — user wants to OPEN YouTube and browse or search, NOT to play/control a specific song, artist, or genre (use "music" for anything about playing, pausing, resuming, skipping, or stopping music/songs — "music" takes priority over "youtube" whenever the request is about playing something to listen to)
"pc" — user wants to control the computer: open apps/sites, volume, screenshot, shutdown, system info, switch apps
"file" — user wants to create, open, or manage files/folders
"clipboard" — user wants to copy text or read clipboard
"reminder" — user wants to set, list or delete a reminder
"battery" — user wants battery or power info
"appswitch" — user wants to switch to or focus an already-open app window
"world" — user wants market prices, crypto, gold, stocks, news, briefing, or watchlist updates
"email" — user wants to check, summarise, or manage emails
"music" — user wants to play, pause, resume, skip, stop, or query music

Examples:
"open notepad" → pc
"remind me to eat at 7pm" → reminder
"create a file called notes.txt" → file
"copy this to clipboard: hello world" → clipboard
"what's my battery level" → battery
"switch to chrome" → appswitch
"play lofi music" → music
"play believer by imagine dragons" → music
"open youtube" → youtube
"pause" → music
"skip song" → music
"what are you playing" → music
"what is quantum computing" → chat
"what's the weather" → search
"what's the weather tomorrow" → weather
"weather this weekend" → weather
"will it rain on friday" → weather
"what's bitcoin at" → world
"how's gold doing" → world
"check HAL stock" → world
"what's ethereum at" → world
"any defence stocks moving" → world
"what's the news today" → world
"any news today" → world
"open youtube in browser" → pc
"go to github.com" → pc
"new tab" → pc
"close this tab" → pc
"search google for lofi music" → pc
"scroll down" → pc
"switch to next tab" → pc
"check my emails" → email
"what's in my inbox" → email
"read my gmail" → email
"mark emails as read" → email
"summarise my emails" → email`,
          messages: [{ role: 'user', content: text }]
        })
      });
      const data = await res.json();
      const raw = (parseBackendResponse(data) || '').trim().toLowerCase().replace(/[^a-z,]/g, '');
      const valid = ['chat', 'search', 'youtube', 'pc', 'file', 'clipboard', 'reminder', 'battery', 'appswitch', 'world', 'email', 'music', 'weather'];
      const routes = raw.split(',').map(r => r.trim()).filter(r => valid.includes(r));
      return routes.length > 0 ? [...new Set(routes)] : ['chat'];
    } catch(e) { return ['chat']; }
  },

  async handle(text) {
    UI.setStatus('thinking...');

    // Check-in dismissal logic
    if (MoodAgent.awaitingCheckInResponse) {
      MoodAgent.awaitingCheckInResponse = false;
      const lower = text.toLowerCase();
      const dismissSignals = ["no", "nah", "i'm fine", "im fine", "not now", "later", "nothing", "i'm good", "im good"];
      if (dismissSignals.some(signal => lower.includes(signal))) {
        MoodAgent.dismiss();
      }
    }

    if (MusicAgent.awaitingMoodResponse) {
      await MemoryAgent.push('user', text);
      const result = await MusicAgent.handleMoodResponse(text);
      if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
      UI.setStatus('SYSTEM ONLINE');
      return;
    }

    let routes;
    let detectedMood = STATE.currentMood;

    try {
      const [routeResult, moodResult] = await Promise.all([
        this.classify(text),
        STATE.moodOverridden ? Promise.resolve(STATE.currentMood) : detectMood(text)
      ]);
      routes = routeResult;
      detectedMood = moodResult;
    } catch(e) {
      routes = ['chat'];
    }

    if (detectMoodOverride(text)) {
      STATE.moodOverridden = true;
      STATE.currentMood = 'neutral';
      detectedMood = 'neutral';
    } else if (!STATE.moodOverridden) {
      STATE.currentMood = detectedMood;
    }

    MoodAgent.trackMood(detectedMood);

    await MemoryAgent.push('user', text);

    const needsAck = (detectedMood === 'low' || detectedMood === 'stressed') && routes.length === 1 && routes[0] !== 'chat';
    if (needsAck) {
      const acks = {
        low: ["Got you.", "On it.", "I'm here."],
        stressed: ["On it.", "Got it.", "I've got you."]
      };
      const ackList = acks[detectedMood];
      const ack = ackList[Math.floor(Math.random() * ackList.length)];
      UI.addMessage('ai', ack);
      if (STATE.voiceOutput) VoiceAgent.speak(ack);
    }

    if (routes.length === 1) {
      if (routes[0] === 'pc') {
        UI.setStatus('executing...');
        const result = await PCAgent.execute(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        else UI.addMessage('ai', ErrorAgent.diagnose(new Error('No matching tool'), 'PC'));
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
      if (routes[0] === 'youtube') {
        UI.setStatus('searching YouTube...');
        const result = await YouTubeAgent.play(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
      if (routes[0] === 'file') {
        UI.setStatus('accessing files...');
        const result = await FileAgent.execute(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
      if (routes[0] === 'clipboard') {
        const result = await ClipboardAgent.execute(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
      if (routes[0] === 'reminder') {
        UI.setStatus('setting reminder...');
        const result = await ReminderAgent.execute(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
      if (routes[0] === 'battery') {
        const result = await BatteryAgent.execute(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
      if (routes[0] === 'weather') {
        UI.setStatus('checking forecast...');
        const result = await WeatherAgent.execute(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
      if (routes[0] === 'appswitch') {
        UI.setStatus('switching app...');
        const result = await AppSwitchAgent.execute(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        else UI.addMessage('ai', `Couldn't find that app window — is it open?`);
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
      if (routes[0] === 'world') {
        UI.setStatus('checking world data...');
        const result = await WorldAgent.execute(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
      if (routes[0] === 'email') {
        UI.setStatus('checking emails...');
        const result = await EmailAgent.execute(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
      if (routes[0] === 'music') {
        UI.setStatus('handling music...');
        const result = await MusicAgent.execute(text);
        if (result) { UI.addMessage('ai', result); if (STATE.voiceOutput) VoiceAgent.speak(result); }
        UI.setStatus('SYSTEM ONLINE');
        return;
      }
    }

    let pcPromise = null;
    let ytPromise = null;
    let filePromise = null;
    let musicPromise = null;
    if (routes.includes('pc')) pcPromise = PCAgent.execute(text);
    if (routes.includes('youtube')) ytPromise = YouTubeAgent.play(text);
    if (routes.includes('file')) filePromise = FileAgent.execute(text);
    if (routes.includes('music')) musicPromise = MusicAgent.execute(text);

    let searchContext = '';
    if (routes.includes('search')) {
      UI.setStatus('scanning web...');
      const results = await SearchAgent.search(text);
      if (results) searchContext = results;
    }

    UI.addTyping();
    UI.setStatus('processing...');

    try {
      const result = await ChatAgent.respond(text, searchContext, detectedMood);
      const reply = result.content;
      UI.removeTyping();
      await MemoryAgent.push('assistant', reply);
      const replyLi = UI.addMessage('ai', reply);
      if (result.showSupportCard) UI.appendSupportCard(replyLi);
      UI.playTypeSound();
      UI.setStatus('SYSTEM ONLINE');
      if (STATE.voiceOutput) VoiceAgent.speak(reply);
      MemoryAgent.updateSmartMemory(text, reply);

      if (pcPromise) {
        const pcResult = await pcPromise;
        if (pcResult) UI.addMessage('ai', `⚡ ${pcResult}`);
      }
      if (ytPromise) {
        const ytResult = await ytPromise;
        if (ytResult) UI.addMessage('ai', `⚡ ${ytResult}`);
      }
      if (filePromise) {
        const fileResult = await filePromise;
        if (fileResult) UI.addMessage('ai', `⚡ ${fileResult}`);
      }
      if (musicPromise) {
        const musicResult = await musicPromise;
        if (musicResult) UI.addMessage('ai', `⚡ ${musicResult}`);
      }

    } catch(err) {
      UI.removeTyping();
      if (err?.message === 'SEVO_OFFLINE') {
        const fallback = "I'm having trouble reaching my brain right now. Try again in a sec.";
        UI.addMessage('ai', fallback);
        if (STATE.voiceOutput) VoiceAgent.speak(fallback);
        UI.setStatus('SYSTEM ONLINE');
      } else if (err?.message === 'SEVO_RATE_LIMITED') {
        // Phase 7 Spec 5 — no silent rejection: a real bubble with a
        // live-ticking countdown to the user's personal cap_reset_at.
        UI.addCountdownMessage('ai', err.capResetAt);
        UI.setStatus('SYSTEM ONLINE');
      } else if (err?.message === 'SEVO_BLOCKED') {
        const fallback = "Your account's been flagged for unusual activity — message Saurabh directly to get this reviewed.";
        UI.addMessage('ai', fallback);
        UI.setStatus('SYSTEM ONLINE');
      } else if (err?.message === 'SEVO_OVERLOADED') {
        const fallback = "SEVO's handling a lot of requests right now. Give it a moment and try again.";
        UI.addMessage('ai', fallback);
        if (STATE.voiceOutput) VoiceAgent.speak(fallback);
        UI.setStatus('SYSTEM ONLINE');
      } else {
        const friendly = ErrorAgent.diagnose(err, 'Chat');
        UI.addMessage('ai', `❌ ${friendly}`);
        UI.setStatus('ERROR — try again');
        setTimeout(() => UI.setStatus('SYSTEM ONLINE'), 4000);
      }
    }
  }
};


// ============================================================
// UI LAYER
// ============================================================
const UI = {
  setStatus(text) {
    document.getElementById('statusText').textContent = text;
  },

  addMessage(role, text) {
    const welcome = document.getElementById('welcome');
    if (welcome) welcome.remove();
    const chat = document.getElementById('chat');
    const li = document.createElement('li');
    li.className = `msg ${role === 'ai' ? 'sevo' : 'user'}`;
    const time = document.createElement('time');
    time.className = 'msg-tag';
    time.setAttribute('datetime', new Date().toISOString());
    time.textContent = formatMsgTag(role);

    const body = document.createElement('div');
    body.className = 'msg-body';
    String(text ?? '').split('\n').forEach((line, i) => {
      if (i > 0) body.appendChild(document.createElement('br'));
      body.appendChild(document.createTextNode(line));
    });

    li.appendChild(time);
    li.appendChild(body);
    chat.appendChild(li);
    chat.scrollTop = chat.scrollHeight;
    return li;
  },

  // Phase 7 Spec 5 — live countdown to a user's personal cap_reset_at,
  // recalculated client-side on each tick against the server-provided
  // timestamp (not repeated polling), per the PRD's explicit requirement.
  addCountdownMessage(role, resetAtIso) {
    const welcome = document.getElementById('welcome');
    if (welcome) welcome.remove();
    const chat = document.getElementById('chat');
    const li = document.createElement('li');
    li.className = `msg ${role === 'ai' ? 'sevo' : 'user'}`;
    const countdownId = `countdown-${Date.now()}`;
    li.innerHTML = `<time class="msg-tag" datetime="${new Date().toISOString()}">${formatMsgTag(role)}</time><div class="msg-body">You've hit your daily limit. Resets in <span id="${countdownId}">calculating...</span>.</div>`;
    chat.appendChild(li);
    chat.scrollTop = chat.scrollHeight;

    const resetAt = new Date(resetAtIso).getTime();
    let intervalId = null;
    const tick = () => {
      const span = document.getElementById(countdownId);
      if (!span) { if (intervalId) clearInterval(intervalId); return; }
      const remaining = resetAt - Date.now();
      if (remaining <= 0) {
        span.textContent = 'now — try again!';
        if (intervalId) clearInterval(intervalId);
        return;
      }
      const totalMinutes = Math.floor(remaining / 60000);
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;
      span.textContent = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
    };
    tick();
    intervalId = setInterval(tick, 60000);
    return li;
  },

  // Calm and understated per the redesign — small text + a single quiet
  // pulsing dot, not a bouncing "thinking..." animation.
  addTyping() {
    const chat = document.getElementById('chat');
    const li = document.createElement('li');
    li.className = 'msg sevo typing';
    li.id = 'typing';
    li.innerHTML = `<div class="msg-body"><span class="typing-dot" aria-hidden="true"></span>Sevo is typing</div>`;
    chat.appendChild(li);
    chat.scrollTop = chat.scrollHeight;
  },

  removeTyping() {
    const t = document.getElementById('typing');
    if (t) t.remove();
  },

  // Phase 7 Spec 7 — reusable support-card pattern (not just Gentle
  // Mode), reference's exact copy/structure. Appended as a child of the
  // triggering SEVO message, matching how the reference nests it inside
  // .msg.sevo rather than as a separate standalone element.
  appendSupportCard(li) {
    if (!li) return;
    const card = document.createElement('div');
    card.className = 'support-card';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Support options');
    card.innerHTML = `
      <div class="support-card-label">YOU DON'T HAVE TO DO THIS ALONE</div>
      <button class="support-option" type="button" onclick="GentleModeUI.messageAFriend()">
        <span><b>Message a friend</b> — I can help you write it</span>
        <span class="go" aria-hidden="true">open →</span>
      </button>
      <button class="support-option" type="button" onclick="GentleModeUI.stayHere()">
        <span>Just keep talking to me</span>
        <span class="go" aria-hidden="true">stay →</span>
      </button>
    `;
    li.appendChild(card);
    const chat = document.getElementById('chat');
    chat.scrollTop = chat.scrollHeight;
  },

  playTypeSound() {
    try {
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(520, audioCtx.currentTime);
      oscillator.frequency.exponentialRampToValueAtTime(300, audioCtx.currentTime + 0.1);
      gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.1);
      oscillator.start(audioCtx.currentTime);
      oscillator.stop(audioCtx.currentTime + 0.1);
    } catch(e) {}
  },

  loadChatHistory() {
    const welcome = document.getElementById('welcome');
    const history = MemoryAgent.conversation;
    if (history.length > 0 && welcome) welcome.remove();
    const chat = document.getElementById('chat');
    chat.innerHTML = '';
    history.forEach(msg => {
      if (msg.role === 'user' || msg.role === 'assistant') {
        const role = msg.role === 'assistant' ? 'ai' : 'user';
        const li = document.createElement('li');
        li.className = `msg ${role === 'ai' ? 'sevo' : 'user'}`;
        // Rehydrated history has no per-message timestamp stored — the tag
        // shows load time as a rough marker, same limitation the old
        // avatar-only rendering had (no timestamp at all).
        const time = document.createElement('time');
        time.className = 'msg-tag';
        time.textContent = formatMsgTag(role);

        const body = document.createElement('div');
        body.className = 'msg-body';
        String(msg.content ?? '').split('\n').forEach((line, i) => {
          if (i > 0) body.appendChild(document.createElement('br'));
          body.appendChild(document.createTextNode(line));
        });

        li.appendChild(time);
        li.appendChild(body);
        chat.appendChild(li);
      }
    });
    chat.scrollTop = chat.scrollHeight;
  }
};


// ============================================================
// WAKE WORD + VOICE INPUT
// ============================================================
function isMobileDevice() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

// Scopes mobile-only CSS (touch targets, keyboard-aware viewport) without
// relying on width-based media queries, which could misfire on a resized
// Electron desktop window. Runs synchronously before first paint.
if (isMobileDevice()) document.body.classList.add('is-mobile');

function startWakeWord() {
  // Wake word is not available on mobile in this phase (PRD, Phase 6) — mobile
  // Chrome ends `continuous` SpeechRecognition sessions far more aggressively
  // than desktop, which turned the onend auto-restart below into a rapid
  // start/stop loop (mic indicator flicker + notification sound, see P0 fix).
  if (isMobileDevice()) return;
  if (!('webkitSpeechRecognition' in window) && !('SpeechRecognition' in window)) return;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  STATE.wakeWordRecognition = new SpeechRecognition();
  STATE.wakeWordRecognition.lang = 'en-IN';
  STATE.wakeWordRecognition.continuous = true;
  STATE.wakeWordRecognition.interimResults = true;
  STATE.wakeWordRecognition.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const transcript = e.results[i][0].transcript.toLowerCase().trim();
      if (transcript.includes('hey sevo') || transcript.includes('hey seva') || transcript.includes('hey servo')) {
        wakeWordDetected();
      }
    }
  };
  STATE.wakeWordRecognition.onend = () => {
    if (!STATE.isRecording) { try { STATE.wakeWordRecognition.start(); } catch(e) {} }
  };
  try { STATE.wakeWordRecognition.start(); } catch(e) {}
}

function wakeWordDetected() {
  if (STATE.wakeWordActive || STATE.isRecording) return;
  STATE.wakeWordActive = true;
  playWakeSound();
  UI.setStatus('listening...');
  document.getElementById('mainAvatar').classList.add('speaking');
  setTimeout(() => {
    STATE.wakeWordActive = false;
    document.getElementById('mainAvatar').classList.remove('speaking');
    toggleVoice();
  }, 800);
}

function playWakeSound() {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const oscillator = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();
    oscillator.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(800, audioCtx.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(1200, audioCtx.currentTime + 0.15);
    gainNode.gain.setValueAtTime(0.15, audioCtx.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.15);
    oscillator.start(audioCtx.currentTime);
    oscillator.stop(audioCtx.currentTime + 0.15);
  } catch(e) {}
}

function resetRecordingUI() {
  STATE.isRecording = false;
  const btn = document.getElementById('voiceBtn');
  btn.classList.remove('recording');
  btn.textContent = '🎤';
  btn.setAttribute('aria-label', 'Voice input');
  UI.setStatus('SYSTEM ONLINE');
}

function toggleVoice() {
  if (!('webkitSpeechRecognition' in window) && !('SpeechRecognition' in window)) {
    alert('Voice input not supported! Use Chrome browser.');
    return;
  }
  if (STATE.isRecording) { STATE.recognition?.stop(); return; }
  // Set synchronously (not in onstart) so a fast double-tap before onstart
  // fires can't slip past this guard and spin up a second concurrent session.
  STATE.isRecording = true;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  STATE.recognition = new SpeechRecognition();
  STATE.recognition.lang = 'en-IN';
  STATE.recognition.continuous = false;
  STATE.recognition.interimResults = false;
  STATE.recognition.onstart = () => {
    const btn = document.getElementById('voiceBtn');
    btn.classList.add('recording');
    btn.textContent = '⏹️';
    btn.setAttribute('aria-label', 'Stop recording');
    UI.setStatus('listening...');
  };
  STATE.recognition.onresult = (e) => {
    const transcript = e.results[0][0].transcript;
    document.getElementById('userInput').value = transcript;
    autoResize(document.getElementById('userInput'));
    sendMessage();
  };
  STATE.recognition.onerror = () => resetRecordingUI();
  STATE.recognition.onend = () => resetRecordingUI();
  STATE.recognition.start();
}

function toggleVoiceOutput() {
  STATE.voiceOutput = !STATE.voiceOutput;
  const btn = document.getElementById('speakerBtn');
  btn.textContent = STATE.voiceOutput ? '🔊' : '🔇';
  btn.setAttribute('aria-label', STATE.voiceOutput ? 'Voice output on — tap to mute' : 'Voice output off — tap to unmute');
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  if (!STATE.voiceOutput) document.getElementById('mainAvatar').classList.remove('speaking');
}


// ============================================================
// WEATHER FORECAST AGENT — hotfix. Date-relative queries ("tomorrow",
// "this weekend") used to silently get today's live temperature back,
// since there was no forecast call anywhere and buildSystemPrompt()
// unconditionally injects CURRENT weather into every companion message
// regardless of what was actually asked. This bypasses the AI entirely
// for these specific queries — deterministic date math against real
// forecast data via /api/weather/forecast, not an LLM guess. Bare
// "what's the weather" (no date) is untouched — that already worked
// correctly and still goes through the existing search-routed path.
// ============================================================
const WeatherAgent = {
  // Returns a local-midnight-anchored target Date, or null if the text
  // has no date-relative phrase at all (caller falls through to the
  // existing "current weather" handling in that case).
  parseTargetDate(text) {
    const lower = text.toLowerCase();
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    if (lower.includes('day after tomorrow')) {
      return new Date(startOfToday.getTime() + 2 * 86400000);
    }
    if (lower.includes('tomorrow')) {
      return new Date(startOfToday.getTime() + 86400000);
    }

    const inDaysMatch = lower.match(/in\s+(\d+)\s+days?/);
    if (inDaysMatch) {
      return new Date(startOfToday.getTime() + parseInt(inDaysMatch[1]) * 86400000);
    }

    if (lower.includes('this weekend') || lower.includes('the weekend')) {
      const todayIdx = startOfToday.getDay(); // 0=Sun..6=Sat
      const daysUntilSat = todayIdx === 0 ? 6 : (6 - todayIdx + 7) % 7;
      return new Date(startOfToday.getTime() + daysUntilSat * 86400000);
    }

    const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    for (let i = 0; i < weekdays.length; i++) {
      if (lower.includes(weekdays[i])) {
        const todayIdx = startOfToday.getDay();
        let diff = (i - todayIdx + 7) % 7;
        if (diff === 0) diff = 7; // naming today's own weekday means NEXT week's, not today
        return new Date(startOfToday.getTime() + diff * 86400000);
      }
    }
    return null;
  },

  formatDayLabel(targetDate, originalText) {
    const lower = originalText.toLowerCase();
    if (lower.includes('day after tomorrow')) return 'Day after tomorrow';
    if (lower.includes('tomorrow')) return 'Tomorrow';
    const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    return weekdayNames[targetDate.getDay()];
  },

  async execute(text) {
    const targetDate = this.parseTargetDate(text);
    if (!targetDate) return null;

    const targetDateStr = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, '0')}-${String(targetDate.getDate()).padStart(2, '0')}`;

    try {
      const res = await fetch(`${CONFIG.vercelUrl}/api/weather/forecast?city=${encodeURIComponent(CONFIG.city)}`);
      const data = await res.json();
      if (!data.list || data.list.length === 0) return "Couldn't reach the forecast service right now — try again in a bit.";

      const dayEntries = data.list.filter(entry => entry.dt_txt.startsWith(targetDateStr));
      if (dayEntries.length === 0) {
        return "I can only see about 5 days ahead with the free forecast — that date's outside that window.";
      }

      const temps = dayEntries.map(e => e.main.temp);
      const min = Math.round(Math.min(...temps));
      const max = Math.round(Math.max(...temps));
      // Prefer the entry closest to 13:00 for the headline description —
      // more representative of "the day" than a 3am reading would be.
      const midday = dayEntries.reduce((best, e) => {
        const hour = parseInt(e.dt_txt.split(' ')[1].split(':')[0]);
        const bestHour = parseInt(best.dt_txt.split(' ')[1].split(':')[0]);
        return Math.abs(hour - 13) < Math.abs(bestHour - 13) ? e : best;
      });
      const desc = midday.weather[0].description;
      const dayLabel = this.formatDayLabel(targetDate, text);

      return `${dayLabel} in ${CONFIG.city}: ${desc}, around ${Math.round(midday.main.temp)}°C (range ${min}–${max}°C).`;
    } catch(e) {
      return "Couldn't reach the forecast service right now — try again in a bit.";
    }
  }
};


// ============================================================
// WEATHER + NEWS
// ============================================================
async function fetchWeather() {
  try {
    const res = await fetch(`${CONFIG.vercelUrl}/api/weather`);
    const data = await res.json();
    const temp = Math.round(data.main.temp);
    const desc = data.weather[0].description;
    const icon = getWeatherIcon(data.weather[0].main);
    STATE.currentWeather = `${temp}°C, ${desc} in ${CONFIG.city}`;
    document.getElementById('weatherWidget').textContent = `${icon} ${temp}°C`;
    document.getElementById('weatherWidget').title = desc;
  } catch(e) {
    document.getElementById('weatherWidget').textContent = '🌡️ --°C';
  }
}

function getWeatherIcon(condition) {
  const icons = {
    'Clear': '☀️', 'Clouds': '☁️', 'Rain': '🌧️', 'Drizzle': '🌦️',
    'Thunderstorm': '⛈️', 'Snow': '❄️', 'Mist': '🌫️', 'Fog': '🌫️', 'Haze': '🌫️'
  };
  return icons[condition] || '🌡️';
}



// ============================================================
// PROACTIVE GREETING
// ============================================================
async function proactiveGreeting() {
  const smartMemory = MemoryAgent.getSmartMemory();
  if (!smartMemory || MemoryAgent.conversation.length > 0) return;

  let absencePrompt = '';
  if (STATE.absenceTier === 'moderate') {
    absencePrompt = ' It has been more than a day since he last opened SEVO — acknowledge this warmly, briefly.';
  } else if (STATE.absenceTier === 'significant') {
    absencePrompt = ' It has been more than 3 days since he last opened SEVO — acknowledge this warmly and with a bit more concern, briefly.';
  }

  const contextBlocks = [
    { type: 'confirmed', label: 'What you remember about him', content: smartMemory }
  ];
  if (STATE.previousEmotionalSummary) {
    contextBlocks.push({
      type: 'inferred',
      label: 'Last session summary',
      content: `${STATE.previousEmotionalSummary} Open topics: ${STATE.previousKeyTopics}.`
    });
  }

  try {
    const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        call_type: 'companion',
        system: `Current date/time: ${getCurrentDateTime()}. Send ONE short proactive message to start the conversation — a reminder, check-in, or acknowledgment of something important. Under 2 sentences.${absencePrompt} Use the context provided to pick up where you left off naturally if it makes sense.`,
        context_blocks: contextBlocks,
        messages: [{ role: 'user', content: 'Start the conversation proactively' }]
      })
    });
    const data = await res.json();
    const greeting = parseBackendResponse(data);
    if (!greeting) return;
    UI.addMessage('ai', greeting);
    if (STATE.voiceOutput) VoiceAgent.speak(greeting);
  } catch(e) {}
}


// ============================================================
// FIRST-TIME GREETING — deliberately separate from proactiveGreeting()
// above, not the same "absence tier" path. Fires once, only when
// STATE.isFirstTimeUser is true (set by MoodAgent.logSessionOpen from
// /api/session/open's is_first_time field). A brand-new user has no
// memories, no mood history, no prior session — this greeting never
// references any of that, unlike the returning-user path.
// ============================================================
async function firstTimeGreeting() {
  const systemPrompt = `Current date/time: ${getCurrentDateTime()}. This is this person's very first-ever message from you — they are brand new to SEVO and don't know what it is yet. Send ONE short first greeting:
1. Open with a time-appropriate greeting for the actual current time of day above (Good morning/afternoon/evening — never assume, check the time given).
2. In one line, warmly introduce what SEVO is in plain, simple terms — a personal AI companion/assistant — the way a real person would introduce themselves meeting someone for the first time. Not a feature list, not a sales pitch.
3. End with a genuine, open conversational invitation — a real question they'd naturally respond to, not a menu of options or a list of commands.
Keep the whole thing under 3 sentences and around 40 words total. Do not reference any prior conversations, memories, or mood history — there are none, this is truly the first message ever. Do not mention stocks, crypto, or markets. Do not mention Gentle Mode or any support/therapy framing — this is a normal, upbeat first hello, nothing more.`;

  try {
    const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        call_type: 'companion',
        mode: 'normal',
        tone: STATE.tonePreset,
        address_name: STATE.addressName,
        system: systemPrompt,
        messages: [{ role: 'user', content: 'Say hello for the first time' }]
      })
    });
    const data = await res.json();
    const greeting = parseBackendResponse(data);
    if (!greeting) return;

    UI.addMessage('ai', greeting);
    if (STATE.voiceOutput) VoiceAgent.speak(greeting);

    await FirstGreetingAgent.persistAndComplete(greeting);
  } catch(e) {}
}

// Distinct from MemoryAgent.push(), which is fire-and-forget and never
// confirms the save actually landed. first_greeting_delivered must only
// flip server-side once the greeting is genuinely confirmed persisted —
// so this awaits the save and checks the response before marking
// anything complete. On any failure (network blip, DB hiccup), it
// deliberately does nothing further: the flag stays false server-side,
// so the greeting correctly retries next session instead of silently
// never showing one at all.
const FirstGreetingAgent = {
  async persistAndComplete(content) {
    try {
      const saveRes = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/conversation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: MemoryAgent.sessionId, role: 'assistant', content })
      });
      if (!saveRes.ok) return;

      MemoryAgent.conversation.push({ role: 'assistant', content });
      if (MemoryAgent.conversation.length > 40) MemoryAgent.conversation = MemoryAgent.conversation.slice(-40);
      localStorage.setItem('sevo_memory', JSON.stringify(MemoryAgent.conversation));

      await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/first-greeting/complete`, { method: 'POST' });
    } catch(e) {}
  }
};


// ============================================================
// UI HELPERS
// ============================================================
function autoResize(el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px'; }
function handleKey(e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } }
function sendSuggestion(el) { document.getElementById('userInput').value = el.textContent; sendMessage(); }

function resetSetup() { localStorage.clear(); location.reload(); }

function updateAssistantName() {
  document.getElementById('assistantTitle').textContent = CONFIG.assistantName.toUpperCase();
  document.getElementById('welcomeSub').textContent = `What's on your mind, ${USER_PROFILE.nickname}?`;
}

async function sendMessage() {
  const input = document.getElementById('userInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  input.style.height = 'auto';
  document.getElementById('sendBtn').disabled = true;
  UI.addMessage('user', text);
  STATE.messageCount++;
  await Coordinator.handle(text);
  document.getElementById('sendBtn').disabled = false;
}

function clearChat() {
  MemoryAgent.clear();
  STATE.messageCount = 0;
  const chat = document.getElementById('chat');
  chat.innerHTML = `<li class="welcome" id="welcome">
    <h2 id="welcomeTitle" class="serif">SEVO</h2>
    <p id="welcomeSub">What's on your mind, ${USER_PROFILE.nickname}?</p>
    <div class="suggestions">
      <button class="suggestion-chip" type="button" onclick="sendSuggestion(this)">What's the weather today?</button>
      <button class="suggestion-chip" type="button" onclick="sendSuggestion(this)">What should I focus on today?</button>
      <button class="suggestion-chip" type="button" onclick="sendSuggestion(this)">Help me with my BBA assignment</button>
      <button class="suggestion-chip" type="button" onclick="sendSuggestion(this)">Roast me a little 😂</button>
    </div>
  </li>`;
  if (window.speechSynthesis) window.speechSynthesis.cancel();
}


// ============================================================
// PWA — Service worker registration (browser/GitHub Pages only;
// harmless no-op in Electron, failure is logged not thrown)
// ============================================================
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sevo/sw.js', { scope: '/sevo/' })
    .catch((e) => console.warn('SEVO: service worker registration failed', e));
}

window.addEventListener('online', () => {
  UI.setStatus('SYSTEM ONLINE');
});

// ============================================================
// INIT — Boot sequence
// ============================================================
async function bootApp() {
  updateAssistantName();
  // Loaded early and awaited (not fire-and-forget) so STATE.tonePreset/
  // addressName are populated before proactiveGreeting or any other
  // companion call could possibly fire.
  await PersonalityUI.load();
  startWakeWord();
  fetchWeather();
  ReminderAgent.init();
  await MemoryAgent.loadSmartMemory();
  const history = await MemoryAgent.load();
  if (history && history.length > 0) UI.loadChatHistory();

  await MoodAgent.logSessionOpen();

  // First-Time Greeting takes over instead of the normal returning-user
  // proactiveGreeting() for exactly this one session — every other boot
  // step above/below (memory, mood check-in, world briefing) is untouched.
  if (STATE.isFirstTimeUser) {
    setTimeout(firstTimeGreeting, 3000);
  } else {
    setTimeout(proactiveGreeting, 3000);
  }
  setTimeout(() => MoodAgent.runProactiveCheckIn(), 5000);
  await WorldAgent.loadWatchlist();
  // Bug fix: deliverBriefing()'s only gate is a local "already shown
  // today" localStorage check, which is always open on a first-ever
  // session — it was firing as an unprompted second message right after
  // the first-time greeting, with no first-time awareness at all. This
  // is a proactive world briefing, not part of onboarding.
  if (!STATE.isFirstTimeUser) {
    setTimeout(() => WorldAgent.deliverBriefing(), 7000);
  }
}

window.onload = async () => {
  AuthAgent.init();
  const session = await AuthAgent.getSession();
  if (session) {
    document.getElementById('setup').style.display = 'none';
    await bootApp();
  } else {
    AuthUI.showPanel('signin');
  }
};

if (window.speechSynthesis) { window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices(); }
setInterval(fetchWeather, 600000);

// ─── RENDER KEEP-ALIVE ───────────────────────────────────────
// Pings backend every 8 minutes so it never sleeps mid-session
async function keepAlive() {
  try {
    await fetch(`${CONFIG.vercelUrl}/api/weather`);
  } catch(e) {}
}
setInterval(keepAlive, 480000); // every 8 minutes


// ============================================================
// BEAST MODE — STEP 1 + STEP 2
// Agent output wrappers + runChain coordinator
// Appended at end of file — all referenced agents/objects
// (PCAgent, FileAgent, ClipboardAgent, ReminderAgent,
// BatteryAgent, YouTubeAgent, ErrorAgent, Coordinator, UI,
// STATE, VoiceAgent) are already declared above by this point.
// ============================================================

// ─── STEP 1: STANDARDIZED RESULT WRAPPERS ──────────────────
const AgentWrappers = {
  // PCAgent — supports DIRECT tool calls (no LLM classification)
  async pc(toolName, args = {}) {
    try {
      const tool = PCAgent.tools[toolName];
      if (!tool) {
        return { success: false, message: `Unknown PC tool: "${toolName}"` };
      }
      const query = args.query || '';
      const result = await tool(query);
      if (result) return { success: true, message: result };
      return { success: false, message: `PC tool "${toolName}" returned nothing` };
    } catch (e) {
      return { success: false, message: ErrorAgent.diagnose(e, 'PC') };
    }
  },

  // FileAgent — no tool map yet, so we feed it a synthetic command string
  async file(toolName, args = {}) {
    try {
      if (FileAgent.toolMap && FileAgent.toolMap[toolName]) {
        const result = await FileAgent.toolMap[toolName](args);
        if (result) return { success: true, message: result };
        return { success: false, message: `File tool "${toolName}" returned nothing` };
      }
      const text = args.text || toolName;
      const result = await FileAgent.execute(text);
      if (result) return { success: true, message: result };
      return { success: false, message: `File action produced no result for: "${text}"` };
    } catch (e) {
      return { success: false, message: ErrorAgent.diagnose(e, 'File') };
    }
  },

  // ClipboardAgent — same synthetic-command approach
  async clipboard(toolName, args = {}) {
    try {
      const text = args.text || toolName;
      const result = await ClipboardAgent.execute(text);
      if (result) return { success: true, message: result };
      return { success: false, message: `Clipboard action produced no result for: "${text}"` };
    } catch (e) {
      return { success: false, message: ErrorAgent.diagnose(e, 'Clipboard') };
    }
  },

  // ReminderAgent — same synthetic-command approach
  async reminder(toolName, args = {}) {
    try {
      const text = args.text || toolName;
      const result = await ReminderAgent.execute(text);
      if (result) return { success: true, message: result };
      return { success: false, message: `Reminder action produced no result for: "${text}"` };
    } catch (e) {
      return { success: false, message: ErrorAgent.diagnose(e, 'Reminder') };
    }
  },

  // BatteryAgent — same synthetic-command approach
  async battery(toolName, args = {}) {
    try {
      const text = args.text || toolName || 'battery';
      const result = await BatteryAgent.execute(text);
      if (result) return { success: true, message: result };
      return { success: false, message: `Battery check produced no result` };
    } catch (e) {
      return { success: false, message: ErrorAgent.diagnose(e, 'Battery') };
    }
  },

  // YouTubeAgent — wraps .play()
  async youtube(toolName, args = {}) {
    try {
      const text = args.text || `play ${args.query || toolName}`;
      const result = await YouTubeAgent.play(text);
      if (result) return { success: true, message: result };
      return { success: false, message: `YouTube search returned nothing` };
    } catch (e) {
      return { success: false, message: ErrorAgent.diagnose(e, 'YouTube') };
    }
  }
};


// ─── STEP 2: RUNCHAIN COORDINATOR ──────────────────────────
Coordinator.runChain = async function(steps) {
  const log = [];

  if (!Array.isArray(steps) || steps.length === 0) {
    return { completed: false, stoppedAt: -1, log: [], message: 'No steps provided' };
  }

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const agentName = (step.agent || '').toLowerCase();
    const toolName = step.tool || '';
    const args = step.args || {};

    const wrapper = AgentWrappers[agentName];
    if (!wrapper) {
      const result = { success: false, message: `Unknown agent: "${step.agent}"` };
      log.push({ step: i, ...step, result });
      return { completed: false, stoppedAt: i, log, message: result.message };
    }

    UI.setStatus(`step ${i + 1}/${steps.length}: ${agentName}.${toolName}`);
    let result = await wrapper(toolName, args);

    if (!result.success) {
      UI.addMessage('ai', `⚠️ Step ${i + 1} failed, retrying in 2 seconds...`);
      await new Promise(resolve => setTimeout(resolve, 2000));
      result = await wrapper(toolName, args);
    }

    log.push({ step: i, ...step, result });

    const icon = result.success ? '✅' : '❌';
    UI.addMessage('ai', `${icon} Step ${i + 1}: ${result.message}`);

    if (!result.success) {
      UI.setStatus('SYSTEM ONLINE');
      if (STATE.voiceOutput) VoiceAgent.speak(`Chain stopped at step ${i + 1}: ${result.message}`);
      return { completed: false, stoppedAt: i, log, message: `Chain stopped at step ${i + 1}` };
    }
  }

  UI.setStatus('SYSTEM ONLINE');
  if (STATE.voiceOutput) VoiceAgent.speak(`Chain complete — all ${steps.length} steps done`);
  return { completed: true, stoppedAt: -1, log, message: `All ${steps.length} steps completed` };
};


// ============================================================
// BEAST MODE — STEP 3: LLM PLANNER
// ============================================================
const PlannerAgent = {
  toolReference: `
AVAILABLE AGENTS AND TOOLS:

agent: "pc"
  tools: open_youtube, open_google, open_spotify, open_whatsapp, open_instagram,
         open_gmail, open_github, open_linkedin, open_notepad, open_calculator,
         open_explorer, open_vscode, open_chrome, open_task_manager, shutdown,
         restart, cancel_shutdown, take_screenshot, system_info, volume_up,
         volume_down, mute, search_youtube (needs args.query), search_google (needs args.query),
         play_music (needs args.query)

agent: "battery"
  tool: "battery" (no args needed, just checks battery)

agent: "file"
  tools: open_downloads, open_desktop, open_documents, open_project,
         create_file (needs args.filename and optional args.content)
  fallback: pass natural language in args.text for anything else

agent: "youtube"
  tool: free text describing what to play, e.g. "play lofi beats" (put it in args.text)

agent: "file", "clipboard", "reminder"
  tool: free text natural language command, e.g. "create a file called notes.txt" (put it in args.text)
`,

  looksMultiStep(text) {
    const connectors = [' and then ', ' then ', ' and also ', ' after that ', ', then ', '; then'];
    const lower = text.toLowerCase();
    return connectors.some(c => lower.includes(c));
  },

  async plan(text) {
    try {
      const res = await AuthAgent.authFetch(`${CONFIG.vercelUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          call_type: 'utility',
          system: `You are SEVO's task planner. Break the user's request into an ORDERED list of steps using ONLY the agents and tools below.

 ${this.toolReference}

RULES:
- Respond with ONLY a raw JSON array, nothing else — no markdown, no explanation, no code fences.
- Each step must look like: { "agent": "pc", "tool": "open_vscode" }
- If a tool needs extra info, add it as: { "agent": "pc", "tool": "search_youtube", "args": { "query": "lofi beats" } }
- For "file", "clipboard", "reminder", "youtube" agents, put the natural language command in args.text, e.g. { "agent": "reminder", "tool": "remind me to eat at 7pm", "args": { "text": "remind me to eat at 7pm" } }
- If the request is a SINGLE action, still return an array with ONE step.
- If you cannot map the request to any tool, return an empty array: []
- NEVER invent tool names that aren't listed above.

Examples:
"open vscode and then open github" → [{"agent":"pc","tool":"open_vscode"},{"agent":"pc","tool":"open_github"}]
"check my battery" → [{"agent":"battery","tool":"battery"}]
"open notepad" → [{"agent":"pc","tool":"open_notepad"}]
"search youtube for lofi beats then check battery" → [{"agent":"pc","tool":"search_youtube","args":{"query":"lofi beats"}},{"agent":"battery","tool":"battery"}]`,
          messages: [{ role: 'user', content: text }]
        })
      });
      const data = await res.json();
      const raw = parseBackendResponse(data);
      if (!raw) return null;

      const cleaned = raw.replace(/```json|```/g, '').trim();
      const steps = JSON.parse(cleaned);

      if (!Array.isArray(steps)) return null;
      return steps;
    } catch (e) {
      return null;
    }
  },

  async planAndRun(text) {
    UI.setStatus('planning...');
    const steps = await this.plan(text);

    if (!steps || steps.length === 0) {
      UI.addMessage('ai', `❌ Couldn't figure out a step-by-step plan for that — try rephrasing.`);
      UI.setStatus('SYSTEM ONLINE');
      return { completed: false, stoppedAt: -1, log: [], message: 'Planning failed' };
    }

    return await Coordinator.runChain(steps);
  }
};


// ─── WIRE PLANNER INTO COORDINATOR.HANDLE() ────────────────
const _originalCoordinatorHandle = Coordinator.handle.bind(Coordinator);

Coordinator.handle = async function(text) {
  if (PlannerAgent.looksMultiStep(text)) {
    await MemoryAgent.push('user', text);
    const result = await PlannerAgent.planAndRun(text);
    return result;
  }
  return await _originalCoordinatorHandle(text);
};

// ─── RELIABLE SHUTDOWN SEQUENCE (Renderer Side) ──────────────
if (window.electronAPI?.onAppClosing) {
  window.electronAPI.onAppClosing(async () => {
    try {
      await MoodAgent.saveSession();
    } catch (err) {
      console.error('Error saving session:', err);
    } finally {
      window.electronAPI.confirmReadyToClose();
    }
  });
} else {
  // Fallback for environments where the main process close hook isn't available
  window.addEventListener('beforeunload', () => {
    MoodAgent.saveSession(); // Fire and forget fallback
  });
}