// 바탕화면 캘린더 · 구글 드라이브 동기화 스크립트
// script.google.com 에 이 코드를 그대로 붙여넣고 "웹 앱"으로 배포하면,
// PC 달력과 휴대폰 앱이 내 구글 드라이브의 파일 하나(desktop-calendar-sync.json)에 일정을 저장하고 맞춘다.
// 저장되는 내용은 동기화 비밀번호로 암호화된 글자뿐이라, 이 스크립트와 드라이브 파일만으로는 일정을 읽을 수 없다.
// 처음 연결한 기기의 비밀번호가 이 파일의 비밀번호가 되고, 다른 비밀번호로는 읽거나 쓸 수 없다.

var FILE_NAME = 'desktop-calendar-sync.json';

function doGet(e) { return reply_({ ok: true, app: 'desktop-calendar-sync' }); }

function doPost(e) {
  var p = {};
  try { p = JSON.parse(e.postData.contents); } catch (err) { return reply_({ ok: false, error: '요청 형식이 잘못됐어요.' }); }
  try {
    var id = String(p.id || '');
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('동기화 비밀번호가 잘못됐어요.');
    var files = DriveApp.getFilesByName(FILE_NAME);
    var file = files.hasNext() ? files.next() : null;
    var saved = null;
    if (file) { try { saved = JSON.parse(file.getBlob().getDataAsString()); } catch (err) { saved = null; } }
    if (saved && saved.id && saved.id !== id) return reply_({ ok: false, code: 'wrong-password', error: '동기화 비밀번호가 처음 연결한 기기(PC)와 달라요.' });
    if (p.op === 'put') {
      if (typeof p.data !== 'string' || p.data.length > 30000000) throw new Error('저장할 내용이 너무 커요.');
      var body = JSON.stringify({ id: id, data: p.data });
      var lock = LockService.getScriptLock(); lock.waitLock(20000);
      try {
        if (file) file.setContent(body);
        else DriveApp.createFile(FILE_NAME, body, 'application/json');
      } finally { lock.releaseLock(); }
      return reply_({ ok: true });
    }
    return reply_({ ok: true, data: saved ? saved.data : null });
  } catch (err) {
    return reply_({ ok: false, error: String(err && err.message || err) });
  }
}

function reply_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
