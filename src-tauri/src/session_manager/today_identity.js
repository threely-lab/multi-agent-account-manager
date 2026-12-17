(() => {
  const host = location.hostname.toLowerCase();
  const isApp = ['today.ai', 'www.today.ai', 'todayai.cn', 'www.todayai.cn'].includes(host);
  const isAuth = ['auth.today.ai', 'auth.todayai.cn'].includes(host);
  if (window !== window.top || location.protocol !== 'https:' || (!isApp && !isAuth)) return;
  if (window.__maamProbeToday) return;

  // Better Auth's same-origin session endpoint is used by both official web clients.
  // Keep only display metadata, never the session token or the full response.
  const state = { status: 'unknown', checkedAt: 0, inflight: false, user: null };
  window.__maamProbeToday = (typed = '', pendingHotkey = null) => {
    if (isApp && document.readyState !== 'loading' && !state.inflight &&
        (!state.checkedAt || Date.now() - state.checkedAt >= 8000)) {
      state.inflight = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      const fetchFn = window.__maamOrigFetch || window.fetch;
      Promise.resolve().then(() => fetchFn.call(window, '/api/auth/get-session', {
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })).then(async (response) => {
        if (response.status === 401 || response.status === 403) return null;
        if (!response.ok) throw new Error('Today session unavailable');
        return response.json();
      }).then((session) => {
        if (session === null) {
          state.status = 'logged_out';
          state.user = null;
          return;
        }
        const user = session && session.user;
        if (!user || typeof user.id !== 'string' || !user.id.trim()) {
          throw new Error('Invalid Today session response');
        }
        const text = (value) => typeof value === 'string' ? value.trim() : '';
        state.user = {
          email: text(user.email),
          name: text(user.name),
          phone: text(user.phoneNumber),
          avatar: /^https:\/\//i.test(text(user.image)) ? text(user.image) : '',
        };
        state.status = 'authenticated';
      }).catch(() => {
        // Network/HTML/error responses are not evidence of a logged-out session.
        state.status = 'unknown';
        state.user = null;
      }).finally(() => {
        clearTimeout(timeout);
        state.checkedAt = Date.now();
        state.inflight = false;
      });
    }
    const user = state.user;
    return JSON.stringify({
      auth: state.status === 'authenticated',
      loggedOut: isAuth || state.status === 'logged_out',
      staleSession: false,
      typed: user ? user.email || user.phone || user.name || typed : typed,
      email: user ? user.email : '',
      displayName: user ? user.name : '',
      avatar: user ? user.avatar : '',
      pageError: '',
      quotaText: '',
      quotaPct: null,
      quotaDetail: null,
      pendingHotkey,
    });
  };
})();
