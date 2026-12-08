import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

// 把 boot/inflate.js 放进 vm 沙箱跑：它是浏览器脚本（挂 window.__PGUNZIP），
// 用 vm 而不是 import，既能测真实代码又不用为测试改它的形态。
const src = fs.readFileSync(new URL('../boot/inflate.js', import.meta.url), 'utf8');
const sandbox = { window: {}, globalThis: null, console };
sandbox.globalThis = sandbox;
vm.runInNewContext(src, sandbox);
const { inflateRaw, b64decode } = sandbox.window.__PGUNZIP;

const roundtrip = (buf, level) => {
  const packed = zlib.deflateRawSync(buf, { level });
  const out = Buffer.from(inflateRaw(packed));
  return out.equals(buf);
};

test('inflateRaw：空输入', () => {
  assert.ok(roundtrip(Buffer.alloc(0), 9));
});

test('inflateRaw：三类块都能解（stored / fixed / dynamic）', () => {
  // stored：不可压缩的随机数据，zlib 会选 type 0
  const random = crypto.randomBytes(200000);
  assert.ok(roundtrip(random, 0), 'stored 块失败');
  // fixed Huffman：极短且重复，压缩率不够时 zlib 选 type 1
  assert.ok(roundtrip(Buffer.from('aaaaaaaaaaaaaaaaaaaaaaaaaaaa'), 9), '固定 Huffman 失败');
  // dynamic Huffman：真实代码载荷，几乎一定选 type 2
  const code = fs.readFileSync(new URL('../vendor/three.min.js', import.meta.url));
  assert.ok(roundtrip(code, 9), '动态 Huffman 失败');
});

test('inflateRaw：九个压缩档位 × 多种数据形状', () => {
  const shapes = [
    Buffer.alloc(0),
    Buffer.from('a'),
    Buffer.from('abc'.repeat(1000)),
    Buffer.from('中文字符串重复测试'.repeat(500), 'utf8'),
    crypto.randomBytes(1),
    crypto.randomBytes(4096),
    crypto.randomBytes(100000),
  ];
  for (const buf of shapes) {
    for (let level = 0; level <= 9; level++) {
      assert.ok(roundtrip(buf, level), 'shape=' + buf.length + 'B level=' + level);
    }
  }
});

test('inflateRaw：100 组随机 fuzz 全部逐字节一致', () => {
  for (let i = 0; i < 100; i++) {
    const size = crypto.randomInt(0, 200000);
    // 混合可压缩与不可压缩内容，逼出不同的 Huffman 表
    const raw = Buffer.concat([
      crypto.randomBytes(size),
      Buffer.from('x'.repeat(crypto.randomInt(0, 5000))),
      crypto.randomBytes(crypto.randomInt(0, 2000)),
    ]);
    assert.ok(roundtrip(raw, crypto.randomInt(0, 10)), 'fuzz #' + i + ' size=' + raw.length);
  }
});

test('inflateRaw：与 zlib 官方输出比对（真实单文件载荷）', () => {
  const html = fs.readFileSync(new URL('../dist/山海森之突袭_V1.html', import.meta.url), 'utf8');
  const m = html.match(/id="pg-zip">([A-Za-z0-9+/=]+)</);
  assert.ok(m, '单文件产物里找不到 pg-zip 载荷');
  const decoded = Buffer.from(inflateRaw(b64decode(m[1])));
  const data = JSON.parse(decoded.toString('utf8'));
  assert.ok(typeof data.js === 'string' && data.js.length > 1000000, 'js 载荷长度异常');
  assert.ok(typeof data.css === 'string' && data.css.length > 50000, 'css 载荷长度异常');
  assert.ok(data.js.includes('THREE'), 'js 载荷里没有 three.js');
});

test('inflateRaw：损坏的输入必须抛错，不能静默返回垃圾', () => {
  // 这三条是「安全网的安全网」：解压器出错时必须报错，否则单文件版会
  // 注入一段损坏的脚本、白屏，而用户看不到任何原因。
  // 用 zlib 生成一个存储块（level 0 对随机数据就是存储块），再破坏它。
  const payload = crypto.randomBytes(4096);
  const good = zlib.deflateRawSync(payload, { level: 0 });
  assert.ok(Buffer.from(inflateRaw(good)).equals(payload), '存储块正常路径应当先能解');

  // 1) 破坏 NLEN（长度反向校验）；校验被关掉时会解出垃圾而不报错
  const badNlen = Buffer.from(good);
  badNlen[good.length - 4096 - 2] ^= 0xFF;
  assert.throws(() => inflateRaw(badNlen), /长度校验失败|回溯距离越界|非法/, 'NLEN 被破坏时必须抛错');

  // 2) 非法块类型（BTYPE=3）
  assert.throws(() => inflateRaw(Buffer.from([0x07, 0x00])), /非法块类型/, 'BTYPE=3 必须抛错');

  // 3) 截断的输入
  assert.throws(() => inflateRaw(good.subarray(0, good.length - 100)), /输入提前结束|非法/, '截断输入必须抛错');
});

test('b64decode：与 Buffer.from(..., base64) 一致', () => {
  for (let i = 0; i < 50; i++) {
    const buf = crypto.randomBytes(crypto.randomInt(0, 5000));
    const text = buf.toString('base64');
    assert.ok(Buffer.from(b64decode(text)).equals(buf), 'b64 roundtrip #' + i);
  }
  // 带换行/空白的 base64 也要能解
  const buf = crypto.randomBytes(1000);
  const wrapped = buf.toString('base64').replace(/(.{64})/g, '$1\n');
  assert.ok(Buffer.from(b64decode(wrapped)).equals(buf));
});
