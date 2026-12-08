/* boot/loader.js —— 单文件产物的启动器
   ---------------------------------------------------------------------------
   和内联的 <script type="text/plain" id="pg-zip">BASE64</script> 配套：
   解 base64 → 解 raw deflate → JSON.parse → 注入 <style> 与 <script>。

   注入方式用 textContent + appendChild，与直接内联脚本等价，
   不经过任何动态求值；解出来的 JS 里可以照常再用 </script 字样。

   失败时把原因写进 #fatal 并把启动文案改成「解压失败，请刷新重试」，
   不留白屏、不留静默失败。
   --------------------------------------------------------------------------- */
(function () {
  'use strict';

  var UNZIP = window.__PGUNZIP;
  var node = document.getElementById('pg-zip');
  var bootMsg = document.getElementById('boot-msg');

  function say(t) {
    if (bootMsg) bootMsg.textContent = t;
  }

  function fail(e) {
    var text = '单文件包解压失败：' + ((e && e.message) || String(e));
    var f = document.getElementById('fatal');
    if (f) {
      f.textContent = text;
      f.className = 'show';
      f.style.display = 'block';
    }
    say('解压失败，请刷新重试');
    try { console.error('[boot] ' + text); } catch (e2) { /* 控制台不可用就算了 */ }
  }

  function inject(decoded) {
    var data = JSON.parse(decoded);
    var style = document.createElement('style');
    style.textContent = data.css;
    document.head.appendChild(style);
    var script = document.createElement('script');
    script.textContent = data.js;
    document.body.appendChild(script);
  }

  function dropPayload() {
    try { if (node && node.parentNode) node.parentNode.removeChild(node); } catch (e) { /* 摘不掉就留着 */ }
    node = null;
  }

  function decodeWithStream(bytes, done, fallback) {
    var ds = new DecompressionStream('deflate-raw');
    var stream = new Blob([bytes]).stream().pipeThrough(ds);
    new Response(stream).arrayBuffer().then(function (buf) {
      done(new TextDecoder('utf-8').decode(new Uint8Array(buf)));
    }).catch(function (e) {
      // 原生路径异常（极少见）时退回纯 JS，两条路都不通才报错
      fallback(e);
    });
  }

  function run() {
    if (!UNZIP || !node) { fail(new Error('缺少内联载荷或解压器')); return; }
    var bytes;
    try {
      bytes = UNZIP.b64decode(node.textContent);
    } catch (e) {
      fail(e);
      return;
    }
    dropPayload();
    say('正在解压山海秘境…');

    var done = false;
    function ok(decoded) {
      if (done) return;
      done = true;
      try { inject(decoded); } catch (e) { fail(e); }
    }
    function fromJs(cause) {
      if (done) return;
      var out;
      try { out = UNZIP.inflateRaw(bytes); }
      catch (e) { done = true; fail(cause || e); return; }
      ok(new TextDecoder('utf-8').decode(out));
    }

    // ?pgfast=js 强制走纯 JS inflate：老浏览器回退路径必须在真实浏览器里验过一次
    var forceJs = /[?&]pgfast=js(&|$)/.test(location.search || '');
    if (!forceJs && typeof DecompressionStream === 'function' && typeof Response === 'function' && typeof Blob === 'function') {
      decodeWithStream(bytes, ok, fromJs);
    } else {
      fromJs(null);                       // 老浏览器：直接走纯 JS inflate
    }
  }

  try { run(); } catch (e) { fail(e); }
})();
