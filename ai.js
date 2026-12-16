/* AktIOme website assistant - chat widget. Source: munka/ai/ai.js (mkai.py copies it to box3d/ai.js).
   <script src="ai.js" defer data-endpoint="https://.../api/ask"></script>
   Language from <html lang>, colours from the page's CSS variables, light and dark. */
(function () {
  var me = document.currentScript, EP = me && me.dataset.endpoint;
  if (!EP) return;
  var HU = (document.documentElement.lang || '').slice(0, 2) === 'hu';
  var T = HU ? {
    open: 'Kérdezzen a termékről', title: 'AktIOme asszisztens', beta: 'Béta', close: 'Bezárás', clear: 'Új beszélgetés',
    hello: 'Üdv! A vezérlőről, a bekötésről és a webes felületről kérdezhet. A kézikönyv alapján válaszolok.',
    ex: ['Hogyan kötök be egy redőnymotort?', 'Mit tud az EXTIO modul?', 'Hogyan érem el a házat távolról?'],
    ph: 'Írja be a kérdését…', send: 'Küldés', wait: 'Gondolkodom…',
    note: 'Az AI tévedhet: fontos dolgoknál nézze meg a kézikönyvet. A kérdéseket az Anthropic (Claude) dolgozza fel.',
    fail: 'Most nem érem el az asszisztenst. Kérjük, próbálja újra később.'
  } : {
    open: 'Ask about the product', title: 'AktIOme assistant', beta: 'Beta', close: 'Close', clear: 'New conversation',
    hello: 'Hi! Ask about the controller, wiring or the web interface. I answer from the user manual.',
    ex: ['How do I wire a shutter motor?', 'What does the EXTIO module add?', 'How do I reach my home remotely?'],
    ph: 'Type your question…', send: 'Send', wait: 'Thinking…',
    note: 'The AI can make mistakes: check the manual for anything important. Questions are processed by Anthropic (Claude).',
    fail: 'The assistant cannot be reached right now. Please try again later.'
  };
  var KEY = 'aktAiChat', msgs = [];
  try { msgs = JSON.parse(sessionStorage.getItem(KEY)) || []; } catch (e) { msgs = []; }

  var css = '\
.aiq-btn{position:fixed;right:20px;bottom:20px;z-index:150;display:flex;align-items:center;gap:9px;padding:0 18px 0 14px;height:52px;border:0;border-radius:26px;background:var(--teal,#0d9488);color:#fff;font:600 15px/1 system-ui,"Segoe UI",sans-serif;box-shadow:0 8px 24px rgba(7,18,26,.28);cursor:pointer}\
.aiq-btn:hover{background:#0b7f75}.aiq-btn svg{width:24px;height:24px;flex:none}\
.aiq-p{position:fixed;right:20px;bottom:20px;z-index:151;width:390px;height:min(620px,calc(100vh - 40px));display:none;flex-direction:column;background:#fff;color:var(--ink,#0d1722);border:1px solid var(--line,#dde3ea);border-radius:18px;box-shadow:0 18px 50px rgba(7,18,26,.3);overflow:hidden;font:15px/1.5 system-ui,"Segoe UI",sans-serif}\
.aiq-p.on{display:flex}\
.aiq-h{display:flex;align-items:center;gap:10px;padding:14px 12px 14px 18px;background:var(--dark2,#0e1d29);color:#fff}\
.aiq-h b{font-size:16px}.aiq-h .bt{font-size:11px;font-weight:700;padding:2px 8px;border-radius:10px;background:#f59e0b;color:#1f1300}\
.aiq-h .sp{flex:1}.aiq-h button{width:34px;height:34px;border:0;border-radius:9px;background:transparent;color:#cfe0ea;font-size:18px;cursor:pointer}\
.aiq-h button:hover{background:rgba(255,255,255,.1);color:#fff}\
.aiq-l{flex:1;overflow-y:auto;padding:16px 16px 6px;display:flex;flex-direction:column;gap:10px;background:var(--bg,#f5f7f9)}\
.aiq-m{max-width:88%;padding:10px 13px;border-radius:14px;white-space:normal;overflow-wrap:anywhere}\
.aiq-m.a{align-self:flex-start;background:#fff;border:1px solid var(--line,#dde3ea);border-bottom-left-radius:5px}\
.aiq-m.u{align-self:flex-end;background:var(--teal,#0d9488);color:#fff;border-bottom-right-radius:5px}\
.aiq-m p{margin:0 0 8px}.aiq-m p:last-child{margin:0}.aiq-m ul,.aiq-m ol{margin:4px 0 8px;padding-left:20px}.aiq-m li{margin:2px 0}\
.aiq-m code{font:13px ui-monospace,Consolas,monospace;background:rgba(13,148,136,.1);padding:1px 5px;border-radius:5px}\
.aiq-m pre{margin:4px 0 8px;padding:8px 10px;border-radius:8px;background:#0e1d29;color:#d7e6ef;font:12.5px/1.45 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}\
.aiq-m a{color:var(--teal,#0d9488);font-weight:600}.aiq-m.w{color:var(--soft,#566373);font-style:italic}\
.aiq-ex{display:flex;flex-wrap:wrap;gap:7px;padding:2px 0 4px}\
.aiq-ex button{border:1px solid var(--line,#dde3ea);background:#fff;color:var(--ink,#0d1722);border-radius:16px;padding:6px 12px;font:13.5px system-ui,"Segoe UI",sans-serif;cursor:pointer;text-align:left}\
.aiq-ex button:hover{border-color:var(--teal,#0d9488);color:var(--teal,#0d9488)}\
.aiq-f{display:flex;gap:8px;padding:10px 12px 6px;border-top:1px solid var(--line,#dde3ea);background:#fff}\
.aiq-f textarea{flex:1;resize:none;height:44px;max-height:120px;padding:11px 12px;border:1px solid var(--line,#dde3ea);border-radius:12px;font:15px/1.35 system-ui,"Segoe UI",sans-serif;background:var(--bg,#f5f7f9);color:var(--ink,#0d1722)}\
.aiq-f textarea:focus{outline:2px solid var(--teal,#0d9488);outline-offset:-1px}\
.aiq-f button{width:44px;height:44px;border:0;border-radius:12px;background:var(--teal,#0d9488);color:#fff;cursor:pointer}\
.aiq-f button:disabled{opacity:.45;cursor:default}.aiq-f svg{width:20px;height:20px}\
.aiq-n{padding:0 14px 10px;font-size:11.5px;line-height:1.4;color:var(--soft,#566373);background:#fff}\
html[data-theme=dark] .aiq-p,html[data-theme=dark] .aiq-f,html[data-theme=dark] .aiq-n{background:#111d27}\
html[data-theme=dark] .aiq-m.a,html[data-theme=dark] .aiq-ex button{background:#16252f}\
html[data-theme=dark] .aiq-f textarea{background:#0b141c}\
html[data-theme=dark] .aiq-m a{color:#2dd4bf}\
@media (max-width:640px){.aiq-btn{right:14px;bottom:14px;height:50px;padding:0 15px}.aiq-btn span{display:none}\
.aiq-p{inset:0;width:auto;height:auto;border-radius:0;border:0}.aiq-f textarea{font-size:16px}}\
@media print{.aiq-btn,.aiq-p{display:none!important}}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  var ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.8A8 8 0 1 1 21 12z"/><path d="M8.5 10.5h7M8.5 13.5h4.5"/></svg>';
  var btn = document.createElement('button');
  btn.className = 'aiq-btn'; btn.type = 'button'; btn.innerHTML = ICON + '<span>' + T.open + '</span>';
  btn.setAttribute('aria-label', T.open);
  var p = document.createElement('div');
  p.className = 'aiq-p'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', T.title);
  p.innerHTML = '<div class="aiq-h">' + ICON.replace('<svg', '<svg width="22" height="22"') + '<b>' + T.title + '</b><span class="bt">' + T.beta +
    '</span><span class="sp"></span><button type="button" class="cl" title="' + T.clear + '" aria-label="' + T.clear + '">↺</button>' +
    '<button type="button" class="x" title="' + T.close + '" aria-label="' + T.close + '">✕</button></div>' +
    '<div class="aiq-l" aria-live="polite"></div>' +
    '<form class="aiq-f"><textarea rows="1" maxlength="1500" placeholder="' + T.ph + '" aria-label="' + T.ph + '"></textarea>' +
    '<button type="submit" aria-label="' + T.send + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></form>' +
    '<div class="aiq-n">' + T.note + '</div>';
  document.body.appendChild(btn); document.body.appendChild(p);
  var list = p.querySelector('.aiq-l'), form = p.querySelector('form'), ta = p.querySelector('textarea'),
      go = form.querySelector('button'), busy = false;

  function esc(s) { return s.replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/\[\[([^\]]+)\]\]/g, '<b>$1</b>')          // manual markup for UI button names
      .replace(/\[([^\]]+)\]\((https:\/\/(?:www\.)?aktiome\.(?:com|hu)\/[^)\s]*|mailto:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])(info@aktiome\.com)/g, '$1<a href="mailto:$2">$2</a>');
  }
  function md(s) {            // the small Markdown the instructions allow; links only to aktiome.com / .hu
    var out = [], ls = s.replace(/\r/g, '').split('\n'), tag = null, pre = null;
    function close() { if (tag) { out.push('</' + tag + '>'); tag = null; } }
    ls.forEach(function (l) {
      if (/^\s*```/.test(l)) {                  // fenced code (config.txt samples)
        if (pre === null) { close(); pre = []; } else { out.push('<pre>' + esc(pre.join('\n')) + '</pre>'); pre = null; }
        return;
      }
      if (pre !== null) { pre.push(l); return; }
      var m = l.match(/^\s*(?:[-*]|(\d+)\.)\s+(.*)$/);
      if (m) {
        var t = m[1] ? 'ol' : 'ul';
        if (tag !== t) { close(); out.push('<' + t + '>'); tag = t; }
        out.push('<li>' + inline(m[2]) + '</li>');
      } else if (l.trim()) { close(); out.push('<p>' + inline(l.replace(/^#+\s*/, '')) + '</p>'); }
      else close();
    });
    close();
    if (pre !== null) out.push('<pre>' + esc(pre.join('\n')) + '</pre>');   // still streaming
    return out.join('');
  }
  function bubble(cls, html) {
    var d = document.createElement('div'); d.className = 'aiq-m ' + cls; d.innerHTML = html;
    list.appendChild(d); list.scrollTop = list.scrollHeight; return d;
  }
  function render() {
    list.innerHTML = '';
    bubble('a', md(T.hello));
    if (!msgs.length) {
      var ex = document.createElement('div'); ex.className = 'aiq-ex';
      T.ex.forEach(function (q) {
        var b = document.createElement('button'); b.type = 'button'; b.textContent = q;
        b.onclick = function () { ask(q); }; ex.appendChild(b);
      });
      list.appendChild(ex);
    }
    msgs.forEach(function (m) { bubble(m.role === 'user' ? 'u' : 'a', m.role === 'user' ? esc(m.content) : md(m.content)); });
  }
  function save() { try { sessionStorage.setItem(KEY, JSON.stringify(msgs.slice(-12))); } catch (e) {} }

  function ask(q) {
    q = q.trim();
    if (!q || busy) return;
    busy = true; go.disabled = true; ta.value = ''; ta.style.height = '';
    if (!msgs.length) { var ex = list.querySelector('.aiq-ex'); if (ex) ex.remove(); }
    msgs.push({ role: 'user', content: q }); bubble('u', esc(q));
    var b = bubble('a w', T.wait), txt = '';
    fetch(EP, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ lang: HU ? 'hu' : 'en', messages: msgs.slice(-12) }) })
      .then(function (r) {
        if (!r.ok || !r.body) throw new Error(r.status);
        var rd = r.body.getReader(), dec = new TextDecoder();
        function pump() {
          return rd.read().then(function (x) {
            if (x.done) return;
            txt += dec.decode(x.value, { stream: true });
            b.className = 'aiq-m a'; b.innerHTML = md(txt);
            var near = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
            if (near) list.scrollTop = list.scrollHeight;
            return pump();
          });
        }
        return pump();
      })
      .then(function () {
        if (!txt.trim()) throw new Error('empty');
        msgs.push({ role: 'assistant', content: txt }); save();
      })
      .catch(function () {
        b.className = 'aiq-m a w'; b.textContent = T.fail;
        msgs.pop(); save();             // the question can be asked again
      })
      .then(function () { busy = false; go.disabled = false; if (p.classList.contains('on')) ta.focus(); });
  }

  function open() { p.classList.add('on'); btn.style.display = 'none'; render(); setTimeout(function () { ta.focus(); }, 50); }
  function shut() { p.classList.remove('on'); btn.style.display = ''; }
  btn.onclick = open;
  p.querySelector('.x').onclick = shut;
  p.querySelector('.cl').onclick = function () { if (busy) return; msgs = []; save(); render(); ta.focus(); };
  form.onsubmit = function (e) { e.preventDefault(); ask(ta.value); };
  ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(ta.value); } });
  ta.addEventListener('input', function () { ta.style.height = ''; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && p.classList.contains('on')) shut(); });
})();
