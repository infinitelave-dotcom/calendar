// ── PC ↔ 휴대폰 동기화 ─────────────────────────────────────────
// 사용자의 GitHub 계정에 '비밀 gist' 하나를 만들어, 일정·캘린더·메모·뽀모도로 기록을 암호화해서 넣어 둔다.
// PC 달력과 휴대폰 앱이 같은 토큰(gist 권한만 있는 GitHub 토큰)으로 그 gist 를 읽고 써서 서로 맞춘다.
// - 암호화: 토큰에서 만든 열쇠(PBKDF2 → AES-GCM). gist 주소를 알아도 토큰이 없으면 내용을 읽을 수 없다.
// - 합치기: 항목마다 id 가 같으면 마지막으로 고친 시각(u)이 더 늦은 쪽을 남긴다. 지운 항목은 deleted 표시로 남는다.
// PC(index.html)와 휴대폰(docs/index.html)이 이 파일 하나를 같이 쓴다.
(function () {
  const KEYS = ['events2', 'calendars', 'memos', 'pomoLog'];
  const DESC = 'desktop-calendar-sync (암호화된 달력 데이터 · 지우지 마세요)';
  const FILE = 'calendar-sync.json';
  const API = 'https://api.github.com';

  const ls = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
  };
  const token = () => (localStorage.getItem('syncToken') || '').trim();

  async function gh(path, opts = {}) {
    const res = await fetch(API + path, {
      ...opts,
      cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token(), Accept: 'application/vnd.github+json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    if (res.status === 401) throw new Error('토큰이 맞지 않아요. 토큰을 다시 넣어 주세요.');
    if (res.status === 403 || res.status === 404) {
      const t = await res.text().catch(() => '');
      if (/rate limit/i.test(t)) throw new Error('잠시 너무 자주 맞췄어요. 몇 분 뒤에 다시 시도해 주세요.');
      throw new Error('토큰에 gist 권한이 없어요. 토큰을 만들 때 gist 에 체크해 주세요.');
    }
    if (!res.ok) throw new Error('GitHub 응답 오류 (' + res.status + ')');
    return res.status === 204 ? null : res.json();
  }

  // ── 암호화 ──
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  let keyCache = null;
  async function cryptoKey() {
    const t = token();
    if (keyCache && keyCache.t === t) return keyCache.k;
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(t), 'PBKDF2', false, ['deriveKey']);
    const k = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: new TextEncoder().encode('desktop-calendar-sync-v1'), iterations: 150000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    keyCache = { t, k };
    return k;
  }
  async function encrypt(obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(), new TextEncoder().encode(JSON.stringify(obj)));
    return JSON.stringify({ app: 'desktop-calendar', v: 1, iv: b64(iv), data: b64(data) });
  }
  async function decrypt(text) {
    const o = JSON.parse(text);
    if (!o || o.app !== 'desktop-calendar' || !o.data) throw new Error('동기화 파일 형식이 달라요.');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv) }, await cryptoKey(), unb64(o.data))
      .catch(() => { throw new Error('동기화 데이터를 풀 수 없어요. 다른 토큰으로 만든 데이터예요.'); });
    return JSON.parse(new TextDecoder().decode(plain));
  }

  // ── 합치기: id 별로 더 늦게 고친 쪽 ──
  function mergeList(local, remote) {
    const map = new Map();
    for (const x of Array.isArray(remote) ? remote : []) if (x && x.id) map.set(x.id, x);
    for (const x of Array.isArray(local) ? local : []) {
      if (!x || !x.id) continue;
      const r = map.get(x.id);
      if (!r || (x.u || 0) >= (r.u || 0)) map.set(x.id, x);
    }
    // 원래 순서(로컬 → 새로 온 것)를 최대한 지킨다
    const order = [...(Array.isArray(local) ? local : []), ...(Array.isArray(remote) ? remote : [])].map(x => x && x.id).filter(Boolean);
    return [...new Set(order)].map(id => map.get(id));
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ── gist 찾기 / 만들기 ──
  async function findGist() {
    const saved = localStorage.getItem('syncGist');
    if (saved) return saved;
    for (let page = 1; page <= 5; page++) {
      const list = await gh(`/gists?per_page=100&page=${page}`);
      const g = list.find(x => x.description === DESC && x.files && x.files[FILE]);
      if (g) { localStorage.setItem('syncGist', g.id); return g.id; }
      if (list.length < 100) break;
    }
    return null;
  }
  async function readRemote(id) {
    const g = await gh('/gists/' + id);
    const f = g.files && g.files[FILE];
    if (!f) return null;
    let text = f.content;
    if (f.truncated) text = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
    return text ? decrypt(text) : null;
  }

  let running = null;
  // 지금 맞추기. onLocalChange(keys) 는 휴대폰/PC 화면을 다시 그리라는 신호
  async function syncNow(onLocalChange) {
    if (!token()) throw new Error('먼저 토큰을 넣어 주세요.');
    if (running) return running;
    running = (async () => {
      let id = await findGist();
      let remote = null;
      if (id) {
        try { remote = await readRemote(id); }
        catch (e) { if (/Not Found|404/.test(String(e.message))) { localStorage.removeItem('syncGist'); id = null; } else throw e; }
      }
      const merged = {}, changed = [];
      for (const k of KEYS) {
        const local = ls.get(k, null);
        const r = remote && remote.data ? remote.data[k] : null;
        merged[k] = local == null && r == null ? null : mergeList(local || [], r || []);
        if (merged[k] && !same(merged[k], local)) { ls.set(k, merged[k]); changed.push(k); }
      }
      const payload = { at: Date.now(), data: {} };
      KEYS.forEach(k => { if (merged[k]) payload.data[k] = merged[k]; });
      const needPush = !remote || KEYS.some(k => !same(merged[k] || null, (remote.data || {})[k] || null));
      if (needPush) {
        const body = JSON.stringify({ description: DESC, files: { [FILE]: { content: await encrypt(payload) } } });
        if (id) await gh('/gists/' + id, { method: 'PATCH', body });
        else { const g = await gh('/gists', { method: 'POST', body: JSON.stringify({ ...JSON.parse(body), public: false }) }); localStorage.setItem('syncGist', g.id); }
      }
      localStorage.setItem('syncLast', String(Date.now()));
      if (changed.length && onLocalChange) onLocalChange(changed);
      return { changed, pushed: needPush };
    })();
    try { return await running; } finally { running = null; }
  }

  // 토큰이 맞는지 먼저 확인 (gist 권한 포함)
  async function checkToken(t) {
    const res = await fetch(API + '/gists?per_page=1', { cache: 'no-store', headers: { Authorization: 'Bearer ' + t.trim(), Accept: 'application/vnd.github+json' } });
    if (res.status === 401) throw new Error('토큰이 맞지 않아요. 다시 복사해서 넣어 주세요.');
    if (!res.ok) throw new Error('토큰에 gist 권한이 없어요. 토큰을 만들 때 gist 에 체크해 주세요.');
    const scopes = res.headers.get('x-oauth-scopes');
    if (scopes != null && scopes !== '' && !/\bgist\b/.test(scopes)) throw new Error('토큰에 gist 권한이 없어요. 토큰을 만들 때 gist 에 체크해 주세요.');
    return true;
  }
  function disconnect() { ['syncToken', 'syncGist', 'syncLast'].forEach(k => localStorage.removeItem(k)); keyCache = null; }

  const TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=' + encodeURIComponent('달력 동기화');
  const MOBILE_URL = 'https://infinitelave-dotcom.github.io/calendar/';
  window.CalSync = { KEYS, syncNow, checkToken, disconnect, mergeList, connected: () => !!token(), TOKEN_URL, MOBILE_URL,
                     last: () => +localStorage.getItem('syncLast') || 0 };
})();
