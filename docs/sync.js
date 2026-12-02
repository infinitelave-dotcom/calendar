// ── PC ↔ 휴대폰 동기화 (구글 드라이브) ────────────────────────────
// 내 구글 계정의 작은 스크립트(docs/drive-sync.gs, 구글 앱스 스크립트 '웹 앱')를 통해
// 내 구글 드라이브 파일 하나에 일정·캘린더·메모·뽀모도로 기록을 암호화해서 넣어 두고, PC 달력과 휴대폰 앱이 서로 맞춘다.
// - 연결에 필요한 것: 스크립트 주소(…/exec) + 내가 정한 동기화 비밀번호 (PC와 휴대폰에 같은 것)
// - 암호화: 비밀번호에서 만든 열쇠(PBKDF2 → AES-GCM). 드라이브 파일을 열어도 비밀번호 없이는 읽을 수 없다.
// - 합치기: 항목마다 id 가 같으면 마지막으로 고친 시각(u)이 더 늦은 쪽을 남긴다. 지운 항목은 deleted 표시로 남는다.
// PC(index.html)와 휴대폰(docs/index.html)이 이 파일 하나를 같이 쓴다.
(function () {
  const KEYS = ['events2', 'calendars', 'memos', 'pomoLog'];
  const ls = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
  };
  const url = () => (localStorage.getItem('syncUrl') || '').trim();
  const pass = () => localStorage.getItem('syncPass') || '';
  const validUrl = u => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(String(u).trim());

  // 스크립트 부르기 (글자(text/plain)로 보내야 구글이 막지 않는다)
  async function call(u, body) {
    let res;
    try { res = await fetch(u, { method: 'POST', body: JSON.stringify(body), redirect: 'follow', cache: 'no-store' }); }
    catch { throw new Error('구글 드라이브에 연결하지 못했어요. 인터넷을 확인해 주세요.'); }
    const text = await res.text();
    let o = null; try { o = JSON.parse(text); } catch {}
    if (!o) {
      if (/accounts\.google\.com|로그인|Sign in/i.test(text)) throw new Error('스크립트 배포에서 "액세스 권한이 있는 사용자"를 "모든 사용자"로 해 주세요.');
      throw new Error('스크립트 주소가 맞는지 확인해 주세요. (…/exec 로 끝나는 웹 앱 주소)');
    }
    if (!o.ok) throw new Error(o.error || '구글 드라이브 저장 중 오류가 났어요.');
    return o;
  }

  // ── 비밀번호 → 방 번호(id) · 암호 열쇠 ──
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const b64 = buf => { let s = ''; new Uint8Array(buf).forEach(c => s += String.fromCharCode(c)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const roomId = async p => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('desktop-calendar-room:' + p)));
  let keyCache = null;
  async function cryptoKey(p) {
    if (keyCache && keyCache.p === p) return keyCache.k;
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(p), 'PBKDF2', false, ['deriveKey']);
    const k = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: new TextEncoder().encode('desktop-calendar-sync-v2'), iterations: 150000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    keyCache = { p, k };
    return k;
  }
  async function encrypt(obj, p) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(p), new TextEncoder().encode(JSON.stringify(obj)));
    return JSON.stringify({ app: 'desktop-calendar', v: 2, iv: b64(iv), data: b64(data) });
  }
  async function decrypt(text, p) {
    const o = JSON.parse(text);
    if (!o || o.app !== 'desktop-calendar' || !o.data) throw new Error('동기화 파일 형식이 달라요.');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv) }, await cryptoKey(p), unb64(o.data))
      .catch(() => { throw new Error('동기화 비밀번호가 PC와 달라요.'); });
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
    const order = [...(Array.isArray(local) ? local : []), ...(Array.isArray(remote) ? remote : [])].map(x => x && x.id).filter(Boolean);
    return [...new Set(order)].map(id => map.get(id));
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  let running = null;
  // 지금 맞추기: 드라이브에서 읽어 합치고, 달라졌으면 다시 저장. onLocalChange(keys) = 화면 다시 그리기 신호
  async function syncNow(onLocalChange) {
    if (!url() || !pass()) throw new Error('먼저 연결해 주세요.');
    if (running) return running;
    running = (async () => {
      const p = pass(), id = await roomId(p);
      const got = await call(url(), { op: 'get', id });
      const remote = got.data ? await decrypt(got.data, p) : null;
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
      if (needPush) await call(url(), { op: 'put', id, data: await encrypt(payload, p) });
      localStorage.setItem('syncLast', String(Date.now()));
      if (changed.length && onLocalChange) onLocalChange(changed);
      return { changed, pushed: needPush };
    })();
    try { return await running; } finally { running = null; }
  }

  // 연결: 주소·비밀번호를 확인하고 저장
  async function connect(u, p) {
    u = String(u || '').trim();
    if (!validUrl(u)) throw new Error('스크립트 주소는 https://script.google.com/macros/s/…/exec 모양이어야 해요.');
    if (String(p || '').length < 6) throw new Error('동기화 비밀번호는 6글자 이상으로 정해 주세요.');
    const got = await call(u, { op: 'get', id: await roomId(p) });
    if (got.data) await decrypt(got.data, p);          // 이미 있는 데이터면 비밀번호가 맞는지 확인
    localStorage.setItem('syncUrl', u); localStorage.setItem('syncPass', p);
    return true;
  }
  function disconnect() { ['syncUrl', 'syncPass', 'syncLast', 'syncToken', 'syncGist'].forEach(k => localStorage.removeItem(k)); keyCache = null; }

  const SCRIPT_RAW = 'https://raw.githubusercontent.com/infinitelave-dotcom/calendar/main/docs/drive-sync.gs';
  const SCRIPT_PAGE = 'https://github.com/infinitelave-dotcom/calendar/blob/main/docs/drive-sync.gs';
  // 스크립트 코드 가져오기 (복사 버튼용)
  async function scriptCode() {
    const r = await fetch(SCRIPT_RAW, { cache: 'no-store' });
    if (!r.ok) throw new Error('코드를 가져오지 못했어요.');
    return r.text();
  }
  window.CalSync = { KEYS, syncNow, connect, disconnect, mergeList, validUrl, scriptCode, SCRIPT_PAGE,
                     SCRIPT_HOME: 'https://script.google.com/home/projects/create',
                     connected: () => !!(url() && pass()), last: () => +localStorage.getItem('syncLast') || 0,
                     MOBILE_URL: 'https://github.com/infinitelave-dotcom/calendar/releases/latest/download/Calendar.apk' };
})();
