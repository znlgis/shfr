import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACT = path.join(ROOT, 'dist', '山海森之突袭_V1.html');
const JS_ORDER = ['10-audio.js', '20-world.js', '30-models.js', '32-beasts.js', '35-art.js', '40-util.js', '50-game.js', '80-hud.js', '85-ui.js', '90-main.js'];
const CSS_FILES = ['70-ui.css', '75-hud.css'];

// 从 boot/inflate.js 里取解压器（不和浏览器脚本各写一份，测的就是线上那份）
const sandbox = { window: {}, console };
sandbox.globalThis = sandbox;
(await import('node:vm')).default.runInNewContext(
  fs.readFileSync(path.join(ROOT, 'boot', 'inflate.js'), 'utf8'), sandbox);
const { inflateRaw, b64decode } = sandbox.window.__PGUNZIP;

function loadPayload() {
  assert.ok(fs.existsSync(ARTIFACT), 'dist 产物不存在，先跑 npm run build:all');
  const html = fs.readFileSync(ARTIFACT, 'utf8');
  const m = html.match(/<script type="text\/plain" id="pg-zip">([A-Za-z0-9+/=]+)<\/script>/);
  assert.ok(m, '产物里找不到 <script type="text/plain" id="pg-zip"> 载荷');
  const data = JSON.parse(Buffer.from(inflateRaw(b64decode(m[1]))).toString('utf8'));
  return { html, data, b64: m[1] };
}

const { html, data, b64 } = loadPayload();

test('载荷解出的 JS 与源码逐字节一致（无损坏、无丢模块）', () => {
  // build.mjs 会把 three.js 开头那句 deprecation console.warn 换成 "0,"（避免彩蛋式外链与误判警告），
  // 这里必须复现同一个变换，否则比对的是「原始 vendor」而不是「构建输入」。
  const rawThree = fs.readFileSync(path.join(ROOT, 'vendor', 'three.min.js'), 'utf8');
  const three = rawThree.replace(/^\uFEFF?console\.warn\('Scripts[^']*'\),/, '0,');
  // 与 build.mjs 的 buildJs() 同格式：每个模块前置 "/* ==== 文件名 ==== */" 分隔头
  const mods = JS_ORDER.map((f) => {
    const p = path.join(ROOT, 'src', f);
    assert.ok(fs.existsSync(p), '源码缺模块 ' + f);
    return '\n/* ==================== ' + f + ' ==================== */\n' + fs.readFileSync(p, 'utf8');
  }).join('');
  assert.strictEqual(data.js, three + '\n' + mods, '解压后的 JS 与源码拼接结果不一致');
});

test('载荷解出的 CSS 与源码逐字节一致', () => {
  // 与 build.mjs 的 buildCss() 同格式：每个文件前置 "/* ==== 文件名 ==== */" 分隔头
  const css = CSS_FILES
    .map((f) => {
      const p = path.join(ROOT, 'src', f);
      assert.ok(fs.existsSync(p), '源码缺样式 ' + f);
      return '\n/* ==== ' + f + ' ==== */\n' + fs.readFileSync(p, 'utf8');
    })
    .join('');
  assert.strictEqual(data.css, css, '解压后的 CSS 与源码拼接结果不一致');
});

test('载荷脚本标签内部不含 <（结构安全）', () => {
  // base64 字母表含 '/', 但不含 '<'；'</script' 因此不可能出现在载荷里，
  // 这就是载荷可以直接塞进 <script type="text/plain"> 而无需转义的原因。
  assert.ok(!b64.includes('<'), 'base64 载荷里出现了 "<"，需要转义');
});

test('单文件产物在体积预算内（<= 1,100,000 B）', () => {
  const bytes = fs.statSync(ARTIFACT).size;
  assert.ok(bytes <= 1100000, '单文件 ' + bytes + ' B，超出 1,100,000 B 预算');
});

test('启动屏关键 CSS 已内联（解压前不白屏）', () => {
  assert.ok(html.includes('.boot-mark'), '缺少 .boot-mark 启动样式');
  assert.ok(html.includes('.boot-bar'), '缺少 .boot-bar 启动样式');
  assert.ok(html.includes('#boot'), '缺少 #boot 样式');
});

test('启动器与解压器都已内联，且不含被 Toy 规则禁用的原语', () => {
  assert.ok(html.includes('__PGUNZIP'), '缺少解压器');
  assert.ok(html.includes('DecompressionStream'), '缺少原生解压路径');
  // 扫描明文部分（载荷是 base64，不含这些原语的任何字符组合）
  for (const bad of ['eval(', 'new Function', 'document.write', 'atob(']) {
    assert.ok(!html.includes(bad), '产物里出现被禁原语 ' + bad);
  }
});
