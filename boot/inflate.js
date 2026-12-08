/* boot/inflate.js —— 单文件产物的自解压器（纯 JS，零依赖）
   ---------------------------------------------------------------------------
   单文件版把 vendor/three.min.js + 10 个业务模块 + 两份 CSS 一起 deflate 再 base64
   内联，体积从 1,283,568 B 降到约 461,012 B；页面启动时在这里解回来再注入。

   为什么不用浏览器自带的 base64 解码与动态求值：
     · B站 Toy 的包体安全检查把那几个全局函数列为风险原语（见 docs/Toy自检规则.md
       第 5 条）。虽然单文件版不当作 Toy 入口，但这个文件和 src/ 共用同一套纪律，
       没有理由在这里开口子。
     · 注入用 script.textContent + appendChild，等价于内联脚本，不经过动态求值。

   两条解压路径：
     1. 优先 DecompressionStream('deflate-raw')：Chrome 80+ / Safari 16.4+ /
        Firefox 113+ 原生支持，C++ 实现，最快。
     2. 没有就退回这里的纯 JS inflate（RFC 1951）。老浏览器（Safari 15 等）
        走这条，功能一致、只是慢一点。测试见 tests/inflate.test.mjs：
        用 zlib.deflateRawSync 压缩随机数据逐字节比对，覆盖三种块类型。
   --------------------------------------------------------------------------- */
(function (root) {
  'use strict';

  var LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  var LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  var DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  var DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  var CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  function buildHuff(lengths) {
    var counts = new Uint16Array(16);
    var i, maxBits = 0, l;
    for (i = 0; i < lengths.length; i++) {
      l = lengths[i];
      if (l) { counts[l]++; if (l > maxBits) maxBits = l; }
    }
    var symbols = new Uint16Array(lengths.length);
    var offs = new Uint16Array(16);
    var total = 0;
    for (i = 1; i < 16; i++) { offs[i] = total; total += counts[i]; }
    for (i = 0; i < lengths.length; i++) {
      l = lengths[i];
      if (l) symbols[offs[l]++] = i;
    }
    return { counts: counts, symbols: symbols, maxBits: maxBits };
  }

  var FIXED_LIT = (function () {
    var t = new Uint8Array(288), i;
    for (i = 0; i < 144; i++) t[i] = 8;
    for (; i < 256; i++) t[i] = 9;
    for (; i < 280; i++) t[i] = 7;
    for (; i < 288; i++) t[i] = 8;
    return buildHuff(t);
  })();
  var FIXED_DIST = (function () {
    var t = new Uint8Array(32), i;
    for (i = 0; i < 32; i++) t[i] = 5;
    return buildHuff(t);
  })();

  function inflateRaw(data) {
    var pos = 0, bitBuf = 0, bitCnt = 0;
    var out = new Uint8Array(1 << 18);
    var outLen = 0;

    function ensure(n) {
      if (outLen + n <= out.length) return;
      var next = out.length << 1;
      while (next < outLen + n) next <<= 1;
      var buf = new Uint8Array(next);
      buf.set(out.subarray(0, outLen));
      out = buf;
    }
    function need(n) {
      while (bitCnt < n) {
        if (pos >= data.length) throw new Error('inflate: 输入提前结束');
        bitBuf |= data[pos++] << bitCnt;
        bitCnt += 8;
      }
    }
    function take(n) {
      if (n === 0) return 0;
      need(n);
      var v = bitBuf & ((1 << n) - 1);
      bitBuf >>>= n;
      bitCnt -= n;
      return v;
    }
    function decodeSym(h) {
      var code = 0, first = 0, index = 0, count;
      for (var len = 1; len <= h.maxBits; len++) {
        code |= take(1);
        count = h.counts[len];
        if (code - first < count) return h.symbols[index + (code - first)];
        index += count;
        first = (first + count) << 1;
        code <<= 1;
      }
      throw new Error('inflate: 非法 Huffman 码');
    }

    var finalBlock = 0;
    while (!finalBlock) {
      finalBlock = take(1);
      var type = take(2);

      if (type === 0) {
        // 存储块：先按字节对齐，再读 LEN / NLEN
        var drop = bitCnt & 7;
        bitBuf >>>= drop;
        bitCnt -= drop;
        var len = take(16);
        var nlen = take(16);
        if ((len ^ 0xFFFF) !== nlen) throw new Error('inflate: 存储块长度校验失败');
        ensure(len);
        for (var i = 0; i < len; i++) out[outLen++] = take(8);
        continue;
      }
      if (type === 3) throw new Error('inflate: 非法块类型 3');

      var lit, dist;
      if (type === 1) {
        lit = FIXED_LIT;
        dist = FIXED_DIST;
      } else {
        var hlit = take(5) + 257;
        var hdist = take(5) + 1;
        var hclen = take(4) + 4;
        var clens = new Uint8Array(19);
        for (var c = 0; c < hclen; c++) clens[CLEN_ORDER[c]] = take(3);
        var clTable = buildHuff(clens);
        var lengths = new Uint8Array(hlit + hdist);
        var li = 0, sym, rep, prev;
        while (li < hlit + hdist) {
          sym = decodeSym(clTable);
          if (sym < 16) {
            lengths[li++] = sym;
          } else if (sym === 16) {
            if (li === 0) throw new Error('inflate: 重复码缺少前值');
            prev = lengths[li - 1];
            rep = take(2) + 3;
            while (rep--) lengths[li++] = prev;
          } else if (sym === 17) {
            rep = take(3) + 3;
            while (rep--) lengths[li++] = 0;
          } else {
            rep = take(7) + 11;
            while (rep--) lengths[li++] = 0;
          }
        }
        lit = buildHuff(lengths.subarray(0, hlit));
        dist = buildHuff(lengths.subarray(hlit));
      }

      for (;;) {
        var s = decodeSym(lit);
        if (s < 256) {
          ensure(1);
          out[outLen++] = s;
          continue;
        }
        if (s === 256) break;
        var idx = s - 257;
        if (idx >= 29) throw new Error('inflate: 非法长度码 ' + s);
        var length = LEN_BASE[idx] + take(LEN_EXTRA[idx]);
        var ds = decodeSym(dist);
        if (ds >= 30) throw new Error('inflate: 非法距离码 ' + ds);
        var back = DIST_BASE[ds] + take(DIST_EXTRA[ds]);
        if (back > outLen) throw new Error('inflate: 回溯距离越界');
        ensure(length);
        for (var k = 0; k < length; k++) {
          out[outLen] = out[outLen - back];
          outLen++;
        }
      }
    }
    return out.subarray(0, outLen);
  }

  var B64 = (function () {
    var t = new Int16Array(256), i;
    for (i = 0; i < 256; i++) t[i] = -1;
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    for (i = 0; i < 64; i++) t[chars.charCodeAt(i)] = i;
    return t;
  })();

  function b64decode(str) {
    var out = new Uint8Array(((str.length * 3) >> 2) + 3);
    var acc = 0, bits = 0, o = 0, c;
    for (var i = 0; i < str.length; i++) {
      c = B64[str.charCodeAt(i) & 255];
      if (c < 0) continue;                       // '=' 与换行/空白
      acc = ((acc << 6) | c) & 0xFFFFFF;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[o++] = (acc >> bits) & 0xFF;
      }
    }
    return out.subarray(0, o);
  }

  root.__PGUNZIP = { inflateRaw: inflateRaw, b64decode: b64decode };
})(typeof window !== 'undefined' ? window : globalThis);
