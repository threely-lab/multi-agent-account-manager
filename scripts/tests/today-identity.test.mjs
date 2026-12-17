import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../../src-tauri/src/session_manager/today_identity.js', import.meta.url), 'utf8');
const user = { id: 'user-1', email: 'alice@example.com', name: 'Alice', image: 'https://cdn.today.ai/avatar.png' };
const flush = () => new Promise(setImmediate);

function browser(host, initialBody = null, protocol = 'https:') {
  let body = initialBody;
  let status = 200;
  let clock = 10000;
  let failure = false;
  const requests = [];
  const context = vm.createContext({
    location: { hostname: host, protocol },
    document: { readyState: 'complete' },
    AbortController, setTimeout, clearTimeout,
    Date: { now: () => clock },
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (failure) throw new Error('Network error');
      return { status, ok: status >= 200 && status < 300, json: async () => body };
    },
  });
  context.window = context;
  context.top = context;
  vm.runInContext(script, context);
  return {
    context, requests,
    probe: () => JSON.parse(context.__maamProbeToday('typed@example.com')),
    reply: (value, code = 200) => { body = value; status = code; },
    advance: () => { clock += 8001; },
    fail: () => { failure = true; },
  };
}

for (const host of ['today.ai', 'todayai.cn', 'www.today.ai', 'www.todayai.cn']) {
  test(`${host}: session validation, throttling, and logout`, async () => {
    const b = browser(host, { user, session: { token: 'must-not-leak' } });
    assert.equal(b.probe().auth, false);
    assert.equal(b.probe().loggedOut, false);
    await flush();
    const result = b.probe();
    assert.equal(result.auth, true);
    assert.equal(result.email, user.email);
    assert.equal(result.displayName, user.name);
    assert.equal(result.avatar, user.image);
    assert.equal(result.quotaText, '');
    assert.equal(result.quotaPct, null);
    assert.equal(result.quotaDetail, null);
    assert.equal(JSON.stringify(result).includes('must-not-leak'), false);
    assert.equal(b.requests.length, 1);
    assert.equal(b.requests[0].url, '/api/auth/get-session');
    assert.equal(b.requests[0].options.credentials, 'include');
    assert.equal(b.requests[0].options.cache, 'no-store');
    assert.equal(b.requests[0].options.headers.Accept, 'application/json');

    b.reply(null);
    b.advance();
    b.probe();
    await flush();
    assert.equal(b.probe().loggedOut, true);
    assert.equal(b.probe().auth, false);
    assert.equal(b.probe().email, '');
    assert.equal(b.probe().avatar, '');
  });
}

test('401/403 indicate logout; malformed and server error responses remain unknown', async () => {
  for (const [body, code, loggedOut] of [[null, 401, true], [null, 403, true], [{ error: 'unavailable' }, 500, false], [{}, 200, false]]) {
    const b = browser('today.ai', body);
    b.reply(body, code);
    b.probe();
    await flush();
    assert.equal(b.probe().auth, false);
    assert.equal(b.probe().loggedOut, loggedOut);
  }
});

test('network failures clear stale identity without falsely reporting logout', async () => {
  const b = browser('todayai.cn', { user });
  b.probe();
  await flush();
  assert.equal(b.probe().auth, true);
  b.fail();
  b.advance();
  b.probe();
  await flush();
  assert.equal(b.probe().auth, false);
  assert.equal(b.probe().loggedOut, false);
  assert.equal(b.probe().email, '');
});

test('phone-only accounts, unsafe avatar URLs, and hotkeys', async () => {
  const b = browser('todayai.cn', { user: { id: 'phone-1', phoneNumber: '+8613800000000', image: 'javascript:alert(1)' } });
  b.probe();
  await flush();
  assert.equal(b.probe().auth, true);
  assert.equal(b.probe().typed, '+8613800000000');
  assert.equal(b.probe().avatar, '');
  assert.equal(JSON.parse(b.context.__maamProbeToday('', 'next')).pendingHotkey, 'next');
});

test('auth pages are not app sessions and never trigger API requests', () => {
  for (const host of ['auth.today.ai', 'auth.todayai.cn']) {
    const b = browser(host, { user });
    assert.equal(b.probe().auth, false);
    assert.equal(b.probe().loggedOut, true);
    assert.equal(b.requests.length, 0);
  }
});

test('unrelated hosts, lookalikes, HTTP, and subframes are untouched', () => {
  for (const host of ['muse.ai', 'today.ai.example.com', 'nottoday.ai', 'api.todayai.cn']) {
    assert.equal(browser(host).context.__maamProbeToday, undefined);
  }
  assert.equal(browser('today.ai', null, 'http:').context.__maamProbeToday, undefined);
  const context = vm.createContext({ window: { top: {} }, location: { hostname: 'today.ai', protocol: 'https:' } });
  vm.runInContext(script, context);
  assert.equal(context.window.__maamProbeToday, undefined);
});

test('reinjection preserves the checker; loading documents do not fetch', () => {
  const b = browser('today.ai');
  const probe = b.context.__maamProbeToday;
  vm.runInContext(script, b.context);
  assert.equal(b.context.__maamProbeToday, probe);
  b.context.document.readyState = 'loading';
  assert.equal(b.probe().auth, false);
  assert.equal(b.requests.length, 0);
});
