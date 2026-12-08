#!/usr/bin/env node
// 构建：把 three.js + 各模块 + CSS 打包成可分发的产物
//   node build.mjs              -> dist/山海森之突袭_V1.html（单文件交付物，可直接双击游玩）
//   node build.mjs --dir        -> dist/web/（目录版：index.html + assets/ 外链资源，可静态托管 / 硬链接部署）
//   node build.mjs --toy        -> dist/toy/ + dist/toy.zip（B站 Toy 发布包：根目录直接是 index.html）
//   node build.mjs --all        -> 同时生成「单文件 + 目录版 + Toy 发布包」三套产物
//   node build.mjs --dev        -> dev.html（<script src> 版，改完刷新即见）
//   node build.mjs --dev --out=tests/x.html
//   node build.mjs --dir --out-dir=build/site
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const dev = argv.includes('--dev');
// --no-compress：单文件版回到「three/JS/CSS 全部明文内联」的老形态。
// 排错用（压缩链路本身出问题时，先用它确认是内容坏了还是解压坏了），默认不走。
const noCompress = argv.includes('--no-compress');
const dirMode = argv.includes('--dir');
const toyMode = argv.includes('--toy');
const allMode = argv.includes('--all');
const optVal = (name) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit === undefined ? null : hit.slice(name.length + 3);
};

if (dev && (dirMode || toyMode || allMode)) {
  console.error('[build] 用法错误：--dev 只用于单文件调试产物，不能和 --dir / --toy / --all 同时使用');
  process.exit(2);
}

const SINGLE_FILE = path.join(root, 'dist', '山海森之突袭_V1.html');
const DIR_OUT = path.join(root, 'dist', 'web');
const TOY_OUT = path.join(root, 'dist', 'toy');
const singleOut = optVal('out')
  ? path.join(root, optVal('out'))
  : (dev ? path.join(root, 'dev.html') : SINGLE_FILE);
const dirOut = optVal('out-dir') ? path.join(root, optVal('out-dir')) : DIR_OUT;
const toyOut = optVal('toy-out') ? path.join(root, optVal('toy-out')) : TOY_OUT;

// 一次运行要产出哪些产物
const modes = allMode ? ['single', 'dir', 'toy'] : (toyMode ? ['toy'] : (dirMode ? ['dir'] : ['single']));

const JS_ORDER = ['10-audio.js', '20-world.js', '30-models.js', '32-beasts.js', '35-art.js', '40-util.js', '50-game.js', '80-hud.js', '85-ui.js', '90-main.js'];
// hud 样式必须最后加载：全屏界面 CSS 里若残留 .hud 规则，也不该压过 HUD 自己的样式
const CSS_FILES = ['70-ui.css', '75-hud.css'];

const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const kb = (n) => (n / 1024).toFixed(0);
const template = read('src/index.html');

// three.js r160 的 UMD 构建第一句是 deprecation console.warn，字符串里带 threejs.org 外链。
// 内联进页面后每次加载都会在控制台冒一条警告：审核侧容易误判成脚本异常，Toy 包里也不该夹带外链。
// 换成等价的空表达式，只去掉这句警告，后面的 MIT 许可头与主体代码原样保留。
const threeRaw = read('vendor/three.min.js');
const threeSrc = threeRaw.replace(/^\uFEFF?console\.warn\('Scripts[^']*'\),/, '0,');
if (threeSrc === threeRaw) console.warn('[build] 提示：未匹配到 three.js 的 deprecation 警告，按原样内联');

// 拼接所有 CSS（两种产物共用同一份内容）
function buildCss() {
  let css = '';
  for (const f of CSS_FILES) {
    const p = path.join(root, 'src', f);
    if (fs.existsSync(p)) css += '\n/* ==== ' + f + ' ==== */\n' + read('src/' + f);
  }
  return css;
}

// 拼接所有 JS。单文件模式要转义 </script；目录版写成独立文件，保持源码原样。
function buildJs(escapeScript) {
  let js = '';
  for (const f of JS_ORDER) {
    const p = path.join(root, 'src', f);
    if (!fs.existsSync(p)) continue;
    const src = read('src/' + f);
    js += '\n/* ==================== ' + f + ' ==================== */\n' +
      (escapeScript ? src.replace(/<\/script/gi, '<\\/script') : src);
  }
  return js;
}

function title(t) {
  return t.replace(/__TITLE__/g, () => '山海森之突袭');
}

// ---------------------------------------------------------------------------
// AI 美术素材（src/art/*.webp，由 art-src/build-art.py 产出）
//   单文件版：base64 内联，保持「一个文件双击即玩、离线可用」
//   目录版/Toy：复制到 assets/art/，页面里注入相对路径前缀
//   都没有时页面按 ../src/art/ 兜底（tests/*.html 直接开源码的场景）
// ---------------------------------------------------------------------------
const ART_DIR = path.join(root, 'src', 'art');
const ART_EXT = '.webp';
const ART_INLINE_BUDGET = 4 * 1024 * 1024;   // 内联总量上限，超了就直接外链目录版那套

function readArtFiles() {
  const out = [];
  if (!fs.existsSync(ART_DIR)) return out;
  for (const name of fs.readdirSync(ART_DIR).sort()) {
    if (path.extname(name).toLowerCase() !== ART_EXT) continue;
    const full = path.join(ART_DIR, name);
    const st = fs.statSync(full);
    if (!st.isFile()) continue;
    out.push({ id: path.basename(name, ART_EXT), full, bytes: st.size });
  }
  return out;
}

function artInlineScript(files) {
  const total = files.reduce((n, f) => n + f.bytes, 0);
  if (!files.length || total * 1.37 > ART_INLINE_BUDGET) {
    if (files.length) console.warn('[build] 提示：美术内联 ' + kb(total * 1.37) + ' KB 超过预算，单文件版改用外链');
    return '';
  }
  const inline = {};
  for (const f of files) inline[f.id] = 'data:image/webp;base64,' + fs.readFileSync(f.full).toString('base64');
  return '<script>window.__PG_ART__=' + JSON.stringify({ inline }) + ';</script>\n';
}

const ART_SCRIPT_DIR = '<script>window.__PG_ART__={"base":"./assets/art/"};</script>\n';

// ---------------------------------------------------------------------------
// 单文件版自解压：three + 业务 JS + CSS 一起 deflate，再 base64 内联。
//   · 明文字节 1,283,568 -> deflate 345,757 -> base64 461,012（-64%）
//   · 解压/注入逻辑在 boot/inflate.js + boot/loader.js，两个都是纯 JS、无依赖
//   · 运行期先试原生 DecompressionStream('deflate-raw')，老浏览器退回纯 JS inflate
// ---------------------------------------------------------------------------
const BOOT_FILES = ['boot/inflate.js', 'boot/loader.js'];
let payloadStats = null;

function bootScript() {
  let js = '';
  for (const f of BOOT_FILES) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) throw new Error('[build] 缺少启动器文件 ' + f);
    js += '\n/* ==== ' + f + ' ==== */\n' + read(f);
  }
  // 启动器本身也内联在页面里，兜住万一出现的 </script
  return js.replace(/<\/script/gi, '<\\/script');
}

function encodePayload(css) {
  const body = JSON.stringify({ js: threeSrc + '\n' + buildJs(false), css });
  const packed = zlib.deflateRawSync(Buffer.from(body, 'utf8'), { level: 9 });
  const b64 = packed.toString('base64');
  return { plain: Buffer.byteLength(body, 'utf8'), packed: packed.length, b64, b64Bytes: b64.length };
}

// 启动屏的「首帧」样式：解压完成前页面只有这一小段 CSS，保证不白屏。
// 与 70-ui.css 里的 #boot 规则同源，注入正式 CSS 后被覆盖，不需要长期同步。
const BOOT_CSS = [
  ':root{--sh-gold:#e8b33a;--sh-cinnabar:#d0432e;--sh-orange:#f09b3c;',
  "--ui-font:'PingFang SC','Microsoft YaHei','YouYuan','幼圆',system-ui,sans-serif}",
  '*{box-sizing:border-box}html,body{height:100%}',
  'body{margin:0;overflow:hidden;font-family:var(--ui-font);',
  'background:radial-gradient(circle at 30% 20%,#fff7dc,#f6efdd 42%,#e8f0d9 100%)}',
  '#boot{position:fixed;inset:0;z-index:60;display:flex;flex-direction:column;',
  'align-items:center;justify-content:center;gap:clamp(14px,2.4vh,26px)}',
  '.boot-mark{font:900 clamp(46px,7.4vw,96px)/1 var(--ui-font);letter-spacing:.14em;',
  'text-indent:.14em;color:var(--sh-gold);-webkit-text-stroke:clamp(5px,.72vw,10px) var(--sh-cinnabar);',
  'paint-order:stroke fill}',
  '.boot-sub{min-height:1.5em;font-size:clamp(13px,1.3vw,16px);font-weight:800;',
  'letter-spacing:.22em;text-indent:.22em;color:rgba(36,49,63,.62)}',
  '.boot-bar{width:min(360px,64vw);height:15px;border-radius:999px;background:#fff;',
  'border:3px solid var(--sh-gold);box-shadow:inset 0 2px 6px rgba(36,49,63,.16)}',
  '.boot-bar>i{display:block;width:0;height:100%;border-radius:999px;',
  'background:linear-gradient(90deg,#f6d97e,var(--sh-gold) 52%,var(--sh-orange))}',
  '#fatal{display:none}',
].join('');

// ---------------------------------------------------------------------------
// 单文件产物
//   压缩模式（默认）：启动屏关键 CSS 内联 + base64 压缩载荷 + 启动器
//   明文模式（--no-compress）：three/JS/CSS 全部原样内联，用于排错
// ---------------------------------------------------------------------------
function buildSingle(outFile) {
  const css = buildCss();
  let body;
  if (dev) {
    body = '<script src="vendor/three.min.js"></script>\n' +
      JS_ORDER.map((f) => {
        const p = path.join(root, 'src', f);
        return fs.existsSync(p) ? '<script src="src/' + f + '"></script>' : '';
      }).filter(Boolean).join('\n');
  } else if (noCompress) {
    // 注意：必须用函数式替换。three.min.js 压缩代码里含 "$&" 这类序列，
    // 若直接作为替换字符串会被 String.replace 当作特殊模式改写（会破坏 three.js 源码）。
    const threeSafe = threeSrc.replace(/<\/script/gi, '<\\/script');
    body = '<script>\n' + threeSafe + '\n</script>\n<script>\n' + buildJs(true) + '\n</script>';
  } else {
    const payload = encodePayload(css);
    payloadStats = payload;
    // type="text/plain" 的 script 不会被解析执行，内容是纯 base64（不含 '<'），
    // 因此不需要转义 '</script'。大段文本用 textContent 读回，不经过 HTML 实体解析。
    body = '<script type="text/plain" id="pg-zip">' + payload.b64 + '</script>\n' +
      '<script>\n' + bootScript() + '\n</script>';
  }

  // 贴图内联脚本要排在业务脚本之前（35-art.js 只在加载时读一次 window.__PG_ART__）
  let artScript = '';
  try {
    // dev.html 在项目根，贴图按 ./src/art/ 直接引用，改图刷新即见
    artScript = dev
      ? '<script>window.__PG_ART__={"base":"./src/art/"};</script>\n'
      : artInlineScript(readArtFiles());
  } catch (e) {
    console.warn('[build] 提示：读取 AI 美术素材失败，单文件版将回退程序化手绘', e);
  }

  const cssBlock = (dev || noCompress)
    ? '<style>' + css + '\n</style>'
    : '<style>' + BOOT_CSS + '</style>';      // 压缩模式：先上启动屏样式，正式 CSS 由启动器注入
  let html = template
    .replace('<!--CSS-->', () => cssBlock)
    .replace('<!--BODY-->', () => artScript + body);
  html = title(html);

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, html, 'utf8');
  const tag = dev ? 'dev' : (noCompress ? 'single-file, 未压缩' : 'single-file, 自解压');
  // 交付物按「磁盘字节」算，不是 JS 字符串长度（中文一个字一个 length 单位、三个字节）
  const bytes = Buffer.byteLength(html, 'utf8');
  console.log('built ' + path.relative(root, outFile) + '  ' + kb(bytes) + ' KB / ' + bytes + ' B  (' + tag + ')');
  if (payloadStats) {
    console.log('  payload 明文 ' + kb(payloadStats.plain) + ' KB -> deflate ' + kb(payloadStats.packed) +
      ' KB -> base64 ' + kb(payloadStats.b64Bytes) + ' KB');
  }
}

// ---------------------------------------------------------------------------
// 目录版产物：dist/web/{index.html, assets/{three.min.js, app.css, app.js}}
// 普通静态站点结构，相对路径引用，可直接 file:// 双击，也可以丢进任意静态服务器。
// ---------------------------------------------------------------------------
function buildDir(outDir, label) {
  const assets = path.join(outDir, 'assets');
  fs.mkdirSync(assets, { recursive: true });

  const css = buildCss();
  let js = buildJs(false);
  // 标题页右下角的版本标签在源码里写死为「单文件离线版」，目录版 / Toy 包各换各的口径。
  // 只影响这两套产物，不改动源码与单文件产物。
  const LABEL_FROM = 'v1.0 · 单文件离线版';
  const LABEL_TO = label ? 'v1.0 · ' + label : 'v1.0';
  if (js.includes(LABEL_FROM)) js = js.replace(LABEL_FROM, LABEL_TO);
  else console.warn('[build] 提示：未找到版本标签 "' + LABEL_FROM + '"，沿用源码文案');

  fs.writeFileSync(path.join(assets, 'three.min.js'), threeSrc, 'utf8');
  fs.writeFileSync(path.join(assets, 'app.css'), css, 'utf8');
  fs.writeFileSync(path.join(assets, 'app.js'), js, 'utf8');

  // 美术素材：拷到 assets/art/，页面注入相对路径前缀（Toy 包要求相对路径）
  const artFiles = readArtFiles();
  let artScript = '';
  if (artFiles.length) {
    const artOut = path.join(assets, 'art');
    fs.mkdirSync(artOut, { recursive: true });
    for (const f of artFiles) fs.copyFileSync(f.full, path.join(artOut, path.basename(f.full)));
    artScript = ART_SCRIPT_DIR;
  }

  let html = template
    .replace('<!--CSS-->', () => '<link rel="stylesheet" href="./assets/app.css">')
    .replace('<!--BODY-->', () => artScript + '<script src="./assets/three.min.js"></script>\n<script src="./assets/app.js"></script>');
  html = title(html);

  fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf8');

  const files = [
    ['index.html', Buffer.byteLength(html)],
    ['assets/three.min.js', Buffer.byteLength(threeSrc)],
    ['assets/app.css', Buffer.byteLength(css)],
    ['assets/app.js', Buffer.byteLength(js)],
  ];
  let artTotal = 0;
  for (const f of artFiles) artTotal += f.bytes;
  if (artFiles.length) files.push(['assets/art/*.webp', artTotal]);
  const total = files.reduce((n, f) => n + f[1], 0);
  console.log('built ' + path.relative(root, outDir) + '/  ' + kb(total) + ' KB  (dir, ' + files.length + ' files)');
  for (const [name, bytes] of files) console.log('  ' + name.padEnd(22, ' ') + String(kb(bytes)).padStart(5, ' ') + ' KB');
  if (artFiles.length) console.log('  (' + artFiles.length + ' 张 AI 贴图已复制到 assets/art/)');
}

// ---------------------------------------------------------------------------
// Toy 发布包：B站 Toy 只收「zip 根目录直接是 index.html」的静态包，
// 入口 index.html 限 1MB、整包限 50MB，且只发布白名单后缀（.html/.css/.js/.png…）的文件。
// 单文件版把 three.js 和全部代码都内联了，约 1.2MB，不能当 Toy 入口，所以这里以目录版为底再打 zip。
// Node 没有内置 zip，写一个不压缩（store）的最小实现，避免给构建脚本引入依赖。
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStore(entries, outFile) {
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = entry.data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);          // version needed
    local.writeUInt16LE(0x0800, 6);      // 文件名按 UTF-8 解释
    local.writeUInt16LE(0, 8);           // 0 = 不压缩（store）
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);             // version made by
    cd.writeUInt16LE(20, 6);             // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30);             // extra
    cd.writeUInt16LE(0, 32);             // comment
    cd.writeUInt16LE(0, 34);             // disk
    cd.writeUInt16LE(0, 36);             // internal attrs
    cd.writeUInt32LE(0, 38);             // external attrs
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);

    offset += 30 + name.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  fs.writeFileSync(outFile, Buffer.concat([...parts, cdBuf, eocd]));
}

function buildToy(outDir) {
  // 先按目录版产出（index.html + assets/），再把包根当成 zip 根打包
  buildDir(outDir, null);

  const entries = [];
  const walk = (dir, prefix) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const rel = prefix ? prefix + '/' + name : name;
      if (fs.statSync(full).isDirectory()) walk(full, rel);
      else entries.push({ name: rel, data: fs.readFileSync(full) });
    }
  };
  walk(outDir, '');

  const zipFile = outDir.replace(/[\\/]+$/, '') + '.zip';
  zipStore(entries, zipFile);

  const entry = entries.find((e) => e.name === 'index.html');
  const total = entries.reduce((n, e) => n + e.data.length, 0);
  const problems = [];
  if (!entry) problems.push('包根目录缺少 index.html');
  else if (entry.data.length > 1000000) problems.push('index.html ' + entry.data.length + ' B，超过平台 1MB 入口上限');
  if (total > 50 * 1024 * 1024) problems.push('整包 ' + kb(total) + ' KB，超过平台 50MB 上限');

  console.log('built ' + path.relative(root, zipFile) + '  ' + kb(total) + ' KB  (toy, ' + entries.length + ' files)');
  if (problems.length) {
    for (const p of problems) console.error('[build] 失败：' + p);
    process.exitCode = 1;
    return;
  }
  console.log('  上传 ' + path.relative(root, zipFile) + ' 即可（root 必须是 index.html）');
}

if (modes.includes('single')) buildSingle(singleOut);
if (modes.includes('dir')) buildDir(dirOut, '目录版');
if (modes.includes('toy')) buildToy(toyOut);
