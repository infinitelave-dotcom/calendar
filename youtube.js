// ── 작은 유튜브 창 ─────────────────────────────────────────────
// 메모 창처럼 작은 창에 유튜브를 띄운다. 위쪽 띠(youtube.html)는 우리 화면이고,
// 그 아래 유튜브 페이지는 따로 분리된 WebContentsView 에 띄운다 (앱 기능에 손대지 못하게).
// 작업 표시줄에는 따로 버튼을 만들지 않고, 대신 오른쪽 아래 알림 영역(시계 옆)에 유튜브 아이콘을 둔다.
// 아이콘 클릭 = 창 보이기/숨기기, 오른쪽 클릭 = ⏮ ⏯ ⏭ 메뉴. ✕ 를 누르면 소리까지 완전히 꺼진다.
const { BrowserWindow, WebContentsView, nativeImage, screen, shell, app, Tray, Menu } = require('electron');
const path = require('path');

const BAR = 34;                                   // 위쪽 띠 높이
// 구글은 "앱 안에 들어간 브라우저"의 로그인을 막는다. 크롬 흉내는 들키기 쉬워서
// 일반 파이어폭스로 보이게 하고, 크롬만 보내는 브라우저 정보(sec-ch-ua)는 빼고 보낸다.
const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0';
let sessionReady = false;
const HOME = process.env.DC_YT_HOME || 'https://www.youtube.com/';
const isYouTube = u => { try { const h = new URL(u).hostname; return /(^|\.)youtube\.com$|(^|\.)youtu\.be$|(^|\.)google\.com$|(^|\.)gstatic\.com$/.test(h); } catch { return false; } };

function createYouTube({ getState, saveState, preload, onVisibilityChange }) {
  let win = null, view = null, poll = null, dragTimer = null, mini = null, tray = null;
  let media = { playing: false, title: '', has: false };
  const st = () => getState();
  const icon = n => nativeImage.createFromPath(path.join(__dirname, `yt-${n}.png`));

  function layout() {
    if (!win || !view) return;
    const [w, h] = win.getContentSize();
    view.setBounds({ x: 0, y: BAR, width: w, height: Math.max(0, h - BAR) });
  }

  // 유튜브 페이지 안의 동영상 조작 (페이지에 있는 버튼을 눌러 주는 방식)
  // gesture = "사용자가 누른 것처럼" 실행할지. 재생·멈춤처럼 누를 때만 켠다.
  // (1초마다 상태를 볼 때까지 켜 두면, 윈도우에서 유튜브 창이 계속 입력 포커스를 가져가 메모에 글자가 안 써졌다)
  // 유튜브 화면이 살아 있을 때만 (컴퓨터를 끌 때처럼 윈도우가 창을 한꺼번에 닫으면 화면이 먼저 사라질 수 있다)
  const vwc = () => view && view.webContents && !view.webContents.isDestroyed() ? view.webContents : null;
  const run = (js, gesture = false) => vwc() ? vwc().executeJavaScript(js, gesture).catch(() => null) : Promise.resolve(null);
  const press = js => run(js, true);
  const control = {
    toggle: () => press(`(() => { const v = document.querySelector('video'); if (!v) return; v.paused ? v.play() : v.pause(); })()`),
    next: () => press(`(() => { const b = document.querySelector('.ytp-next-button'); if (b && b.offsetParent !== null) { b.click(); return; }
                          const v = document.querySelector('video'); if (v) v.currentTime = v.duration; })()`),
    prev: () => press(`(() => { const v = document.querySelector('video');
                          if (v && v.currentTime > 3) { v.currentTime = 0; return; }   // 3초 넘게 들었으면 처음으로
                          const b = document.querySelector('.ytp-prev-button'); if (b && b.offsetParent !== null) b.click(); else history.back(); })()`),
  };

  // ── 알림 영역(시계 옆) 유튜브 아이콘 ──
  function updateTray() {
    if (!win) return;
    if (!tray || tray.isDestroyed()) {
      tray = new Tray(icon('tray'));
      tray.on('click', () => { if (win && win.isVisible() && !win.isMinimized()) { win.hide(); showMini(); } else restore(); });
    }
    tray.setImage(icon(media.playing ? 'tray' : 'tray-paused'));
    tray.setToolTip(((media.playing ? '▶ ' : '❚❚ ') + (media.title || '유튜브')).slice(0, 120));
    const shown = win.isVisible() && !win.isMinimized();
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: (media.title || '유튜브').slice(0, 40), enabled: false },
      { type: 'separator' },
      { label: '⏮  이전', enabled: media.has, click: () => control.prev() },
      { label: media.playing ? '❚❚  일시정지' : '▶  재생', enabled: media.has, click: () => control.toggle() },
      { label: '⏭  다음', enabled: media.has, click: () => control.next() },
      { type: 'separator' },
      { label: shown ? '창 숨기기' : '창 보이기', click: () => { if (shown) { win.hide(); showMini(); } else restore(); } },
      { label: '유튜브 끄기', click: () => close() },
    ]));
  }
  function destroyTray() { if (tray && !tray.isDestroyed()) tray.destroy(); tray = null; }

  // 1초마다 재생 상태와 제목을 확인해서 버튼 모양·창 제목을 맞춘다
  async function check() {
    const r = await run(`(() => { const v = document.querySelector('video');
      const t = (document.querySelector('#title h1, h1.ytd-watch-metadata, .slim-video-metadata-header h2') || {}).textContent || document.title;
      return { has: !!v && !!(v.currentSrc || v.src || v.srcObject), playing: !!v && !v.paused && !v.ended, title: (t || '').trim().replace(/ - YouTube$/, '') }; })()`);
    if (!r) return;
    const changed = r.playing !== media.playing || r.has !== media.has || r.title !== media.title;
    media = r;
    if (changed) {
      updateTray();
      const t = (media.playing ? '▶ ' : '') + (media.title || '유튜브');
      win.setTitle(t);
      if (!win || win.isDestroyed() || !vwc()) return;
      win.webContents.send('yt-state', { title: media.title, playing: media.playing, canBack: vwc().navigationHistory.canGoBack() });
      sendMini();
    }
  }

  function create() {
    const s = st().yt || {};
    const wa = screen.getPrimaryDisplay().workArea;
    const b = s.bounds || { width: 420, height: 300, x: wa.x + wa.width - 440, y: wa.y + wa.height - 320 };
    win = new BrowserWindow({
      ...b, minWidth: 260, minHeight: 180,
      frame: false, backgroundColor: '#0F0F0F', title: '유튜브',
      skipTaskbar: true,                        // 작업 표시줄에는 따로 버튼을 만들지 않는다 (알림 영역 아이콘으로 대신)
      alwaysOnTop: !!s.onTop, minimizable: true, maximizable: false, fullscreenable: true,
      icon: path.join(__dirname, 'icon.png'),
      webPreferences: { preload },
    });
    win.setMenu(null);
    win.loadFile(path.join(__dirname, 'youtube.html'));

    view = new WebContentsView({
      webPreferences: { partition: 'persist:youtube', backgroundThrottling: false, sandbox: true, contextIsolation: true,
                        preload: path.join(__dirname, 'yt-view-preload.js') },
    });
    win.contentView.addChildView(view);
    view.webContents.setUserAgent(FIREFOX_UA);
    if (!sessionReady) {
      sessionReady = true;
      const ses = view.webContents.session;
      ses.setUserAgent(FIREFOX_UA);
      ses.webRequest.onBeforeSendHeaders((d, cb) => {
        const h = d.requestHeaders;
        for (const k of Object.keys(h)) if (/^sec-ch-ua/i.test(k)) delete h[k];
        h['User-Agent'] = FIREFOX_UA;
        cb({ requestHeaders: h });
      });
    }
    // 유튜브 밖의 링크는 평소 쓰는 브라우저로 연다
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (isYouTube(url)) { if (vwc()) vwc().loadURL(url); } else if (/^https?:/.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    view.webContents.on('will-navigate', (e, url) => { if (!isYouTube(url) && !url.startsWith('file:') && !url.startsWith('data:')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
    const navigated = (_e, url) => {
      remember({ url });
      if (win && !win.isDestroyed() && vwc()) win.webContents.send('yt-state', { canBack: vwc().navigationHistory.canGoBack() });
    };
    view.webContents.on('did-navigate-in-page', navigated);
    view.webContents.on('did-navigate', navigated);
    // 동영상 전체 화면 버튼 → 창 전체 화면
    view.webContents.on('enter-html-full-screen', () => { if (win && !win.isDestroyed()) win.setFullScreen(true); });
    view.webContents.on('leave-html-full-screen', () => { if (win && !win.isDestroyed()) win.setFullScreen(false); });
    view.webContents.loadURL(s.url && isYouTube(s.url) ? s.url : HOME);

    layout();
    win.on('resize', layout);
    win.on('enter-full-screen', () => { const [w, h] = win.getContentSize(); view.setBounds({ x: 0, y: 0, width: w, height: h }); });
    win.on('leave-full-screen', layout);
    // 옮기거나 크기를 바꾸면 0.4초 뒤에 저장 (다음에 열 때 같은 자리·크기)
    let saveT = null;
    const saveBounds = () => { clearTimeout(saveT); saveT = setTimeout(() => {
      if (win && !win.isDestroyed() && !win.isMinimized() && !win.isFullScreen()) remember({ bounds: win.getBounds() }); }, 400); };
    win.on('move', saveBounds); win.on('resize', saveBounds);
    win.on('show', () => { hideMini(); updateTray(); });
    win.on('hide', updateTray);
    win.on('restore', () => { hideMini(); updateTray(); });
    win.on('minimize', () => { showMini(); updateTray(); });
    win.on('close', () => { teardown(); remember({ visible: false, url: null }); onVisibilityChange && onVisibilityChange(); });
    win.on('closed', () => { try { teardown(); } catch {} win = null; });
    win.webContents.on('did-finish-load', () => { win.webContents.send('yt-state', { title: media.title, playing: media.playing, onTop: !!s.onTop }); updateTray(); });
    poll = setInterval(check, 1000);
  }

  // ── 최소화했을 때 화면 아래쪽에 뜨는 작은 음악 바 ──
  function showMini() {
    if (!win) return;
    if (!mini || mini.isDestroyed()) {
      const wa = screen.getPrimaryDisplay().workArea;
      const m = (st().yt || {}).mini;
      const W = 300, H = 46;
      mini = new BrowserWindow({
        width: W, height: H,
        x: m ? m.x : wa.x + wa.width - W - 16, y: m ? m.y : wa.y + wa.height - H - 12,
        frame: false, transparent: true, resizable: false, skipTaskbar: true, alwaysOnTop: true, show: false,   // 뜰 때 입력 포커스를 가져가지 않게
        minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false, focusable: true,
        webPreferences: { preload },
      });
      mini.setAlwaysOnTop(true, 'floating');
      mini.setMenu(null);
      mini.loadFile(path.join(__dirname, 'ytmini.html'));
      mini.webContents.on('did-finish-load', sendMini);
      mini.once('ready-to-show', () => { if (mini && !mini.isDestroyed()) mini.showInactive(); });
      mini.on('moved', () => { const [x, y] = mini.getPosition(); remember({ mini: { x, y } }); });
      mini.on('closed', () => { mini = null; });
    } else {
      mini.showInactive();
    }
    sendMini();
  }
  function hideMini() { if (mini && !mini.isDestroyed()) mini.hide(); }
  function destroyMini() { if (mini && !mini.isDestroyed()) mini.destroy(); mini = null; }
  function sendMini() { if (mini && !mini.isDestroyed()) mini.webContents.send('yt-state', { title: media.title, playing: media.playing, has: media.has }); }
  function restore() {
    if (!win) return;
    hideMini();
    if (win.isMinimized()) win.restore();
    win.show(); win.focus(); updateTray();
  }

  // 창을 닫을 때 유튜브 페이지 자체를 꺼야 소리가 멈춘다 (창만 닫으면 뒤에서 계속 재생됨)
  function teardown() {
    clearInterval(poll); poll = null;
    clearInterval(dragTimer); dragTimer = null;
    const wc = vwc();
    if (wc) { try { wc.setAudioMuted(true); wc.close(); } catch {} }
    view = null;
    destroyMini(); destroyTray();
    media = { playing: false, title: '', has: false };
  }

  function remember(part) {
    const s = st(); s.yt = Object.assign({}, s.yt, part); saveState();
  }

  function show() {
    if (!win) create(); else { if (win.isMinimized()) win.restore(); win.show(); hideMini(); }
    win.focus();
    remember({ visible: true }); onVisibilityChange && onVisibilityChange();
  }
  // 닫기(✕): 창을 없애서 소리도 멈춘다
  function close() {
    teardown();
    if (win) { const w = win; win = null; w.destroy(); }
    // ✕ 로 끄면 다음에는 유튜브 첫 화면부터 (보던 영상을 다시 틀지 않는다)
    remember({ visible: false, url: null }); onVisibilityChange && onVisibilityChange();
  }
  const visible = () => !!win;

  // 위쪽 띠의 버튼들
  function action(name, arg) {
    if (!win || win.isDestroyed()) return;
    const wc = vwc();
    if (!wc && ['home', 'back', 'search'].includes(name)) return;
    switch (name) {
      case 'min': win.hide(); showMini(); break;
      case 'restore': restore(); break;
      case 'miniMoved': if (mini && !mini.isDestroyed()) { const [x, y] = mini.getPosition(); remember({ mini: { x, y } }); } break;
      case 'close': close(); break;
      case 'home': wc.loadURL(HOME); break;
      case 'back': if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
      case 'top': { const on = !win.isAlwaysOnTop(); win.setAlwaysOnTop(on); remember({ onTop: on }); win.webContents.send('yt-state', { onTop: on }); break; }
      case 'search': {
        const q = String(arg || '').trim(); if (!q) break;
        // 유튜브 주소를 붙여넣으면 그 주소로, 아니면 검색
        if (/^https?:\/\//.test(q) && isYouTube(q)) wc.loadURL(q);
        else wc.loadURL('https://www.youtube.com/results?search_query=' + encodeURIComponent(q));
        break;
      }
      case 'dragStart': {
        // 마우스를 따라 창 옮기기 (잡은 위치 그대로 유지)
        if (win.isFullScreen()) break;
        const c = screen.getCursorScreenPoint(), [wx, wy] = win.getPosition(), [ww, wh] = win.getSize();
        const off = { x: c.x - wx, y: c.y - wy };
        clearInterval(dragTimer);
        dragTimer = setInterval(() => {
          if (!win || win.isDestroyed()) { clearInterval(dragTimer); return; }
          const p = screen.getCursorScreenPoint();
          win.setBounds({ x: p.x - off.x, y: p.y - off.y, width: ww, height: wh });
        }, 16);
        break;
      }
      case 'dragEnd': clearInterval(dragTimer); dragTimer = null; break;
      case 'toggle': control.toggle(); break;
      case 'next': control.next(); break;
      case 'prev': control.prev(); break;
    }
  }

  return { show, close, visible, action, restoreIfWasOpen: () => { if (st().yt && st().yt.visible) show(); },
           get win() { return win; }, get view() { return view; } };
}

module.exports = { createYouTube };
