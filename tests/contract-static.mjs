#!/usr/bin/env node
/* tests/contract-static.mjs — 静态契约测试（纯 Node，零第三方依赖）
   ---------------------------------------------------------------------------
   只读仓库：不构建、不开浏览器、不写任何文件。把「跨文件悄悄坏掉」的约定钉成
   可执行断言（真源：docs/CONTRACT.md + docs/MYTHOLOGY.md）：

     a 构建顺序：build.mjs 的 JS_ORDER / CSS_FILES 与 CONTRACT §1 声明的顺序逐项一致
     b 模块覆盖：src/*.js 与 JS_ORDER、src/*.css 与 CSS_FILES 一一对应（不多不少），
       抓住「新增模块忘了接进构建」
     c 禁用词：从 MYTHOLOGY 顶部词表提取，扫描 src / docs / README / build.mjs 必须 0 命中
     d 异兽与行者：MYTHOLOGY 的 18 + 4 个 id 与 30-models.js 的 CREATURE_IDS /
       TRAINER_IDS / DATA、32-beasts.js 的注册表一致
     e 美术素材：src/art/*.webp = 18 异兽 + 4 行者 + 3 张背景插画（25 张，不多不少）
     f 音效名单：CONTRACT §3.2 的每个 sfx 名都在 10-audio.js 的 SFX 表里有定义
     g 模块语法：src/*.js 里没有行首 import / export（产物拼接进单个 script 标签）
     h 安全原语：src/*.js 与 src/index.html 无 eval / new Function / document.write /
       atob / XMLHttpRequest / fetch / WebSocket（B站 Toy 规则第 5 条）
     i 体积预算：dist/山海森之突袭_V1.html <= 1100000 B；产物不存在直接失败（先 npm run build:all）
     j 元信息：package.json 的 build / build:all / test 三个 script + engines.node >= 22

   用法（在项目根目录）：
     node --test tests/contract-static.mjs
   任一条断言失败 -> node:test 以非 0 退出；本文件没有 skip，也没有吞掉失败的 try/catch。
   --------------------------------------------------------------------------- */
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

/* ==========================================================================
   0. 仓库根目录 / 读取小工具
   ========================================================================== */
// 由 import.meta.url 反推仓库根：Windows 下 pathname 形如 /D:/repo/，去掉盘符前的斜杠
const ROOT = (() => {
  const raw = decodeURIComponent(new URL('..', import.meta.url).pathname);
  const p = /^\/[A-Za-z]:\//.test(raw) ? raw.slice(1) : raw;
  return p.replace(/\/+$/, '');
})();
const at = (...parts) => ROOT + '/' + parts.join('/');

if (!fs.existsSync(at('build.mjs'))) {
  throw new Error('[contract-static] 仓库根目录解析失败：' + ROOT + ' 下没有 build.mjs');
}

const cache = new Map();
function readText(rel) {
  if (!cache.has(rel)) cache.set(rel, fs.readFileSync(at(rel), 'utf8'));
  return cache.get(rel);
}

// 目录下按扩展名取文件（只取普通文件），返回排序后的文件名
function listFiles(relDir, ext) {
  return fs.readdirSync(at(relDir), { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(ext))
    .map((d) => d.name)
    .sort();
}

/* ==========================================================================
   1. 源数据（只解析一次）
   ========================================================================== */
const buildSrc = readText('build.mjs');
const contractSrc = readText('docs/CONTRACT.md');
const mythSrc = readText('docs/MYTHOLOGY.md');
const modelsSrc = readText('src/30-models.js');
const beastsSrc = readText('src/32-beasts.js');
const audioSrc = readText('src/10-audio.js');
const htmlSrc = readText('src/index.html');
const pkgSrc = readText('package.json');

// 取 const NAME = [ 'a', 'b' ]; 里的字符串数组；解析不到返回 null（不回退成空数组）
function arrayLiteral(src, name) {
  const m = src.match(new RegExp('const\\s+' + name + '\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*;'));
  if (!m) return null;
  return [...m[1].matchAll(/'([^']+)'|"([^"]+)"/g)].map((x) => (x[1] !== undefined ? x[1] : x[2]));
}

// 取 markdown 的 "## x." 小节（到下一个 "## " 之前）；找不到返回 null
function mdSection(src, heading) {
  const start = src.indexOf(heading);
  if (start < 0) return null;
  const rest = src.slice(start + heading.length);
  const end = rest.search(/\n##\s/);
  return end < 0 ? rest : rest.slice(0, end);
}

// 按顺序去重收集正则捕获组 1
function collect(src, re) {
  const out = [];
  for (const m of src.matchAll(re)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

// 取 "const NAME = { ... }" 的对象字面量文本（花括号配平）；找不到返回 null
function objectBody(src, marker) {
  const start = src.indexOf(marker);
  if (start < 0) return null;
  let i = src.indexOf('{', start);
  if (i < 0) return null;
  let depth = 0;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

const JS_ORDER = arrayLiteral(buildSrc, 'JS_ORDER');
const CSS_FILES = arrayLiteral(buildSrc, 'CSS_FILES');

const SEC1 = mdSection(contractSrc, '## 1. 构建方式');
const DOC_JS = SEC1 ? collect(SEC1, /src\/(\d+-[a-z0-9-]+\.js)/g) : [];
const DOC_CSS = SEC1 ? collect(SEC1, /src\/([a-z0-9-]+\.css)/g) : [];

// MYTHOLOGY 的两张 id 表（§2 行者 / §3 异兽）：表格首列、跳过表头 "id" 与分隔行
function tableIds(sectionText) {
  const ids = [];
  if (!sectionText) return ids;
  for (const line of sectionText.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const id = line.slice(1).split('|')[0].trim();
    if (id === 'id' || !/^[a-z][a-z0-9_]*$/.test(id)) continue;
    ids.push(id);
  }
  return ids;
}
const MYTH_SEC2 = mdSection(mythSrc, '## 2. 四位行者（可选角色）');
const MYTH_SEC3 = mdSection(mythSrc, '## 3. 十八只异兽（4 灵兽 + 14 妖物）');
const MYTH_TRAINER_IDS = tableIds(MYTH_SEC2);
const MYTH_CREATURE_IDS = tableIds(MYTH_SEC3);

const SRC_CREATURE_IDS = arrayLiteral(modelsSrc, 'CREATURE_IDS');
const SRC_TRAINER_IDS = arrayLiteral(modelsSrc, 'TRAINER_IDS');

// 数组顺序与文档顺序逐项比对；失败信息把两边的完整数组都打出来
function assertOrder(actual, expected, label, actualWhere, expectedWhere) {
  assert.ok(actual, label + '：在 ' + actualWhere + ' 里解析不到列表（可能是正则失配，不是通过）');
  assert.deepStrictEqual(
    actual,
    expected,
    label + ' 顺序不一致。\n  ' + actualWhere + ' = ' + JSON.stringify(actual) + '\n  ' + expectedWhere + ' = ' + JSON.stringify(expected)
  );
}

/* ==========================================================================
   a. 构建顺序：build.mjs 与 CONTRACT §1 逐项一致
   ========================================================================== */
test('a1 build.mjs 的 JS_ORDER 与 CONTRACT §1 的 JS 顺序逐项一致', () => {
  assert.ok(SEC1, 'docs/CONTRACT.md 里找不到「## 1. 构建方式」小节');
  assertOrder(JS_ORDER, DOC_JS, 'JS_ORDER', 'build.mjs', 'docs/CONTRACT.md §1');
});

test('a2 build.mjs 的 CSS_FILES 与 CONTRACT §1 的 CSS 顺序逐项一致（后者最后加载）', () => {
  assert.ok(SEC1, 'docs/CONTRACT.md 里找不到「## 1. 构建方式」小节');
  assertOrder(CSS_FILES, DOC_CSS, 'CSS_FILES', 'build.mjs', 'docs/CONTRACT.md §1');
});

test('a3 build.mjs 的拼接循环确实由 JS_ORDER / CSS_FILES 驱动', () => {
  assert.match(
    buildSrc,
    /for\s*\(\s*const\s+f\s+of\s+JS_ORDER\s*\)/,
    'build.mjs 里找不到「for (const f of JS_ORDER)」：顺序表可能与实际拼接脱钩'
  );
  assert.match(
    buildSrc,
    /for\s*\(\s*const\s+f\s+of\s+CSS_FILES\s*\)/,
    'build.mjs 里找不到「for (const f of CSS_FILES)」：顺序表可能与实际拼接脱钩'
  );
});

test('a4 src/index.html 保留构建注入点 <!--CSS--> 与 <!--BODY-->', () => {
  assert.ok(htmlSrc.includes('<!--CSS-->'), 'src/index.html 缺少 <!--CSS--> 占位符：build.mjs 拼进去的样式无处落地');
  assert.ok(htmlSrc.includes('<!--BODY-->'), 'src/index.html 缺少 <!--BODY--> 占位符：build.mjs 拼进去的脚本无处落地');
});

/* ==========================================================================
   b. 模块覆盖完整性：src 下的每个文件都接进了构建，且构建不引用不存在的文件
   ========================================================================== */
const SRC_JS = listFiles('src', '.js');
const SRC_CSS = listFiles('src', '.css');

test('b1 JS_ORDER 无重复项，且每项都对应存在的 src 文件', () => {
  assert.ok(Array.isArray(JS_ORDER) && JS_ORDER.length > 0, 'build.mjs 里解析不到 JS_ORDER');
  const dup = JS_ORDER.filter((f, i) => JS_ORDER.indexOf(f) !== i);
  assert.deepStrictEqual(dup, [], 'JS_ORDER 有重复项：' + dup.join(', '));
  const missingFiles = JS_ORDER.filter((f) => !fs.existsSync(at('src', f)));
  assert.deepStrictEqual(missingFiles, [], 'JS_ORDER 引用了 src/ 下不存在的文件：' + missingFiles.join(', '));
});

test('b2 src/*.js 与 JS_ORDER 一一对应（新模块必须接进构建）', () => {
  assert.ok(Array.isArray(JS_ORDER), 'build.mjs 里解析不到 JS_ORDER');
  const expected = JS_ORDER.slice().sort();
  const missing = expected.filter((f) => !SRC_JS.includes(f)); // 构建里有、磁盘没有
  const extra = SRC_JS.filter((f) => !expected.includes(f));   // 磁盘有、构建漏接
  assert.deepStrictEqual(
    { missing, extra },
    { missing: [], extra: [] },
    'src/*.js 与 JS_ORDER 不一致：JS_ORDER 有但 src 缺失 [' + missing.join(', ') +
      ']；src 有但 JS_ORDER 漏接 [' + extra.join(', ') + ']（磁盘 ' + SRC_JS.length + ' 个，构建 ' + JS_ORDER.length + ' 个）'
  );
});

test('b3 src/*.css 与 CSS_FILES 一一对应', () => {
  assert.ok(Array.isArray(CSS_FILES), 'build.mjs 里解析不到 CSS_FILES');
  const expected = CSS_FILES.slice().sort();
  const missing = expected.filter((f) => !SRC_CSS.includes(f));
  const extra = SRC_CSS.filter((f) => !expected.includes(f));
  assert.deepStrictEqual(
    { missing, extra },
    { missing: [], extra: [] },
    'src/*.css 与 CSS_FILES 不一致：CSS_FILES 有但 src 缺失 [' + missing.join(', ') +
      ']；src 有但 CSS_FILES 漏接 [' + extra.join(', ') + ']（磁盘 ' + SRC_CSS.length + ' 个，构建 ' + CSS_FILES.length + ' 个）'
  );
});

/* ==========================================================================
   c. 禁用词：从 MYTHOLOGY 顶部词表提取 -> 全仓扫描 0 命中
   ========================================================================== */
// 词表约定：MYTHOLOGY.md 前 40 行内单独一行「禁用词：词1 词2」或「禁用词清单：词1, 词2」，
// 词之间用空白 / 逗号 / 顿号 / 斜杠分隔，可带反引号或引号。
const BANNED_LIST_LINE = /^\s*>?\s*禁用词(?:清单)?\s*[：:]\s*(.+)$/;

function extractBannedWords() {
  const top = mythSrc.split(/\r?\n/).slice(0, 40);
  for (let i = 0; i < top.length; i++) {
    const m = top[i].match(BANNED_LIST_LINE);
    if (!m) continue;
    const words = m[1]
      .replace(/[\u0060\u300c\u300d\u201c\u201d\u0027"\u2018\u2019\uff08\uff09()\[\]\u3010\u3011]/g, ' ')
      .split(/[\s,\uff0c\u3001;\uff1b\/]+/)
      .filter((w) => w.length >= 2);
    return { line: i + 1, words };
  }
  return null;
}
const BANNED = extractBannedWords();

test('c1 docs/MYTHOLOGY.md 顶部存在可机检的禁用词清单', () => {
  assert.ok(
    BANNED,
    'docs/MYTHOLOGY.md 前 40 行找不到词表声明行。CONTRACT.md 第 154 行写着「全仓禁用词 0 次（见 MYTHOLOGY.md 顶部清单）」，' +
      '但文件顶部只有一句概述（旧 IP 的物种名 / 角色名 / 作品名 / 英文 id，指向 git 历史），没有可程序化读取的词表。\n' +
      '  约定格式（任选一行，放在第 1~40 行）：\n' +
      '    禁用词：PIKACHU 皮卡丘 妙蛙种子\n' +
      '    禁用词清单：pikachu, bulbasaur'
  );
  assert.ok(BANNED.words.length > 0, 'docs/MYTHOLOGY.md 第 ' + BANNED.line + ' 行的禁用词清单解析为空');
});

// 单个词在某行是否命中：纯 ASCII 词按词边界 + 忽略大小写；中文词按字面子串
function wordHitsLine(line, word) {
  if (/^[A-Za-z0-9_]+$/.test(word)) {
    return new RegExp('(?<![A-Za-z0-9_])' + word + '(?![A-Za-z0-9_])', 'i').test(line);
  }
  return line.includes(word);
}

function bannedHits(words) {
  const targets = [];
  for (const f of SRC_JS) targets.push('src/' + f);
  for (const f of listFiles('docs', '.md')) targets.push('docs/' + f);
  targets.push('README.md', 'build.mjs', 'src/index.html');
  const hits = [];
  for (const rel of targets) {
    let rows = readText(rel).split(/\r?\n/).map((text, i) => ({ no: i + 1, text }));
    // 词表声明行本身不能参与扫描，否则词表会命中它自己
    if (rel === 'docs/MYTHOLOGY.md') rows = rows.filter((row) => !BANNED_LIST_LINE.test(row.text));
    for (const row of rows) {
      for (const word of words) {
        if (wordHitsLine(row.text, word)) {
          hits.push(rel + ':' + row.no + ' 命中「' + word + '」 :: ' + row.text.trim().slice(0, 100));
        }
      }
    }
  }
  return hits;
}

test('c2 禁用词在 src / docs / README.md / build.mjs 中 0 命中', () => {
  assert.ok(
    BANNED && BANNED.words.length > 0,
    '禁用词清单缺失或为空（先修 c1）：本测试不会因为「没有词表」而假绿'
  );
  const hits = bannedHits(BANNED.words);
  assert.deepStrictEqual(
    hits,
    [],
    '禁用词命中 ' + hits.length + ' 处（词表 ' + BANNED.words.length + ' 个词）：\n  ' + hits.slice(0, 20).join('\n  ')
  );
});

/* ==========================================================================
   d. 异兽与行者清单：文档 18 + 4，源码与注册表逐一对齐
   ========================================================================== */
test('d1 MYTHOLOGY §2 解析出 4 个行者 id', () => {
  assert.ok(MYTH_SEC2, 'docs/MYTHOLOGY.md 里找不到「## 2. 四位行者（可选角色）」小节');
  assert.strictEqual(
    MYTH_TRAINER_IDS.length,
    4,
    'docs/MYTHOLOGY.md §2 的行者 id 应为 4 个，实际解析到 ' + MYTH_TRAINER_IDS.length + ' 个：[' + MYTH_TRAINER_IDS.join(', ') + ']'
  );
  assert.deepStrictEqual([...new Set(MYTH_TRAINER_IDS)], MYTH_TRAINER_IDS, 'docs/MYTHOLOGY.md §2 有重复 id');
});

test('d2 MYTHOLOGY §3 解析出 18 个异兽 id', () => {
  assert.ok(MYTH_SEC3, 'docs/MYTHOLOGY.md 里找不到「## 3. 十八只异兽（4 灵兽 + 14 妖物）」小节');
  assert.strictEqual(
    MYTH_CREATURE_IDS.length,
    18,
    'docs/MYTHOLOGY.md §3 的异兽 id 应为 18 个，实际解析到 ' + MYTH_CREATURE_IDS.length + ' 个：[' + MYTH_CREATURE_IDS.join(', ') + ']'
  );
  assert.deepStrictEqual([...new Set(MYTH_CREATURE_IDS)], MYTH_CREATURE_IDS, 'docs/MYTHOLOGY.md §3 有重复 id');
});

test('d3 30-models.js 的 CREATURE_IDS 恰好是 §3 的 18 个 id（顺序一致）', () => {
  assert.ok(SRC_CREATURE_IDS, 'src/30-models.js 里找不到 const CREATURE_IDS = [...]');
  const missing = MYTH_CREATURE_IDS.filter((id) => !SRC_CREATURE_IDS.includes(id));
  const extra = SRC_CREATURE_IDS.filter((id) => !MYTH_CREATURE_IDS.includes(id));
  assert.deepStrictEqual(
    { missing, extra },
    { missing: [], extra: [] },
    'CREATURE_IDS 与 MYTHOLOGY §3 不一致：文档有但源码缺 [' + missing.join(', ') +
      ']；源码有但文档没有 [' + extra.join(', ') + ']'
  );
  assert.strictEqual(SRC_CREATURE_IDS.length, 18, 'CREATURE_IDS 应有 18 项，实际 ' + SRC_CREATURE_IDS.length + ' 项');
  assert.deepStrictEqual(SRC_CREATURE_IDS, MYTH_CREATURE_IDS, 'CREATURE_IDS 顺序与 MYTHOLOGY §3 表格不一致');
});

test('d4 30-models.js 的 TRAINER_IDS 恰好是 §2 的 4 个 id（顺序一致）', () => {
  assert.ok(SRC_TRAINER_IDS, 'src/30-models.js 里找不到 const TRAINER_IDS = [...]');
  const missing = MYTH_TRAINER_IDS.filter((id) => !SRC_TRAINER_IDS.includes(id));
  const extra = SRC_TRAINER_IDS.filter((id) => !MYTH_TRAINER_IDS.includes(id));
  assert.deepStrictEqual(
    { missing, extra },
    { missing: [], extra: [] },
    'TRAINER_IDS 与 MYTHOLOGY §2 不一致：文档有但源码缺 [' + missing.join(', ') +
      ']；源码有但文档没有 [' + extra.join(', ') + ']'
  );
  assert.strictEqual(SRC_TRAINER_IDS.length, 4, 'TRAINER_IDS 应有 4 项，实际 ' + SRC_TRAINER_IDS.length + ' 项');
  assert.deepStrictEqual(SRC_TRAINER_IDS, MYTH_TRAINER_IDS, 'TRAINER_IDS 顺序与 MYTHOLOGY §2 表格不一致');
});

test('d5 PG.models.CREATURES / TRAINERS 直接取自这两张 id 表', () => {
  assert.match(modelsSrc, /CREATURES\s*:\s*CREATURE_IDS\b/, 'src/30-models.js 的 PG.models.CREATURES 没有取自 CREATURE_IDS');
  assert.match(modelsSrc, /TRAINERS\s*:\s*TRAINER_IDS\b/, 'src/30-models.js 的 PG.models.TRAINERS 没有取自 TRAINER_IDS');
});

test('d6 30-models.js 的 DATA 键集合与 CREATURE_IDS 完全一致（改 id 必须两处同步）', () => {
  assert.ok(Array.isArray(SRC_CREATURE_IDS), 'src/30-models.js 里解析不到 CREATURE_IDS');
  const body = objectBody(modelsSrc, 'const DATA = {');
  assert.ok(body, 'src/30-models.js 里找不到 const DATA = { ... } 对象');
  const dataKeys = [...body.matchAll(/^ {2}([a-z][a-z0-9_]*)\s*:/gm)].map((m) => m[1]);
  const missing = SRC_CREATURE_IDS.filter((id) => !dataKeys.includes(id));
  const extra = dataKeys.filter((id) => !SRC_CREATURE_IDS.includes(id));
  assert.deepStrictEqual(
    { missing, extra },
    { missing: [], extra: [] },
    'DATA 与 CREATURE_IDS 不一致：CREATURE_IDS 有但 DATA 缺 [' + missing.join(', ') +
      ']；DATA 有但 CREATURE_IDS 没有 [' + extra.join(', ') + ']'
  );
});

test('d7 MYTHOLOGY §8.1 写明的 CREATURE_IDS 顺序与 §3 表格一致（文档自洽）', () => {
  const m = mythSrc.match(/CREATURE_IDS[^\n]*?顺序：([^）\n]+)）/);
  assert.ok(m, 'docs/MYTHOLOGY.md §8.1 里找不到「CREATURE_IDS（18 个，顺序：...）」');
  const ordered = m[1].trim().split(/\s+/);
  assert.deepStrictEqual(
    ordered,
    MYTH_CREATURE_IDS,
    'MYTHOLOGY §8.1 的顺序与 §3 表格不一致：\n  §8.1 = ' + JSON.stringify(ordered) + '\n  §3   = ' + JSON.stringify(MYTH_CREATURE_IDS)
  );
});

test('d8 32-beasts.js 注册的恰好是 14 只妖物（= 18 异兽 - 4 灵兽）', () => {
  const body = objectBody(beastsSrc, 'const BUILDERS = {');
  assert.ok(body, 'src/32-beasts.js 里找不到 const BUILDERS = { ... }');
  const builderIds = [...body.matchAll(/([a-z][a-z0-9_]*)\s*:\s*build[A-Z]/g)].map((m) => m[1]);
  const starters = MYTH_CREATURE_IDS.slice(0, 4);
  const expected = MYTH_CREATURE_IDS.filter((id) => !starters.includes(id));
  const missing = expected.filter((id) => !builderIds.includes(id));
  const extra = builderIds.filter((id) => !expected.includes(id));
  assert.deepStrictEqual(
    { missing, extra },
    { missing: [], extra: [] },
    'BUILDERS 覆盖的妖物不对：应为 14 只 [' + expected.join(', ') + ']；缺 [' + missing.join(', ') +
      ']；多 [' + extra.join(', ') + ']'
  );
  assert.match(beastsSrc, /M\.registerBuilders\(BUILDERS\)/, 'src/32-beasts.js 末尾没有调用 M.registerBuilders(BUILDERS)');
});

/* ==========================================================================
   e. 美术素材：18 异兽 + 4 行者 + 3 张背景插画
   ========================================================================== */
const BG_ART_IDS = ['bg_title_glow', 'bg_card_texture', 'bg_rank_s'];
const ART_IDS = listFiles('src/art', '.webp').map((f) => f.replace(/\.webp$/, ''));

test('e1 src/art/*.webp 恰好覆盖 18 异兽 + 4 行者 + 3 张背景插画', () => {
  const expected = MYTH_CREATURE_IDS.concat(MYTH_TRAINER_IDS, BG_ART_IDS).sort();
  const actual = ART_IDS.slice().sort();
  const missing = expected.filter((id) => !actual.includes(id));
  const extra = actual.filter((id) => !expected.includes(id));
  assert.deepStrictEqual(
    { missing, extra },
    { missing: [], extra: [] },
    'src/art 素材与 id 清单不一致：缺 [' + missing.join(', ') + ']；多 [' + extra.join(', ') +
      ']（实际 ' + actual.length + ' 张，期望 ' + expected.length + ' 张）'
  );
  assert.strictEqual(actual.length, 25, 'src/art/*.webp 应为 25 张，实际 ' + actual.length + ' 张');
});

/* ==========================================================================
   f. 音效名单：CONTRACT §3.2 的每个名字都要在 10-audio.js 的 SFX 表里
   ========================================================================== */
const TICK = String.fromCharCode(96); // 反引号：CONTRACT 用反引号包裹音效名单
const SFX_PARAGRAPH = (() => {
  const idx = contractSrc.indexOf('必须支持的 sfx 名');
  if (idx < 0) return null;
  return contractSrc.slice(idx).split(/\n\n/)[0];
})();
const CONTRACT_SFX = (() => {
  if (!SFX_PARAGRAPH) return [];
  const m = SFX_PARAGRAPH.match(new RegExp(TICK + '([^' + TICK + ']+)' + TICK));
  return m ? m[1].trim().split(/\s+/).filter(Boolean) : [];
})();

const SFX_BODY = objectBody(audioSrc, 'const SFX = {');
const SFX_KEYS = SFX_BODY ? [...SFX_BODY.matchAll(/^ {6}([a-z][a-z0-9_]*)\(V\)\s*\{/gm)].map((m) => m[1]) : [];

test('f1 CONTRACT §3.2 能解析出 sfx 名单（且无重复）', () => {
  assert.ok(SFX_PARAGRAPH, 'docs/CONTRACT.md 里找不到「必须支持的 sfx 名」段落');
  assert.ok(CONTRACT_SFX.length > 0, 'docs/CONTRACT.md §3.2 的反引号名单解析为空');
  const dup = CONTRACT_SFX.filter((x, i) => CONTRACT_SFX.indexOf(x) !== i);
  assert.deepStrictEqual(dup, [], 'docs/CONTRACT.md §3.2 的 sfx 名单有重复项：' + dup.join(', '));
});

test('f2 10-audio.js 的 SFX 表覆盖 CONTRACT §3.2 的全部 sfx 名', () => {
  assert.ok(SFX_BODY, 'src/10-audio.js 里找不到 const SFX = { ... } 音效分发表');
  assert.ok(CONTRACT_SFX.length > 0, 'docs/CONTRACT.md §3.2 的 sfx 名单解析为空（先修 f1）');
  const missing = CONTRACT_SFX.filter((name) => !SFX_KEYS.includes(name));
  assert.deepStrictEqual(
    missing,
    [],
    'src/10-audio.js 的 SFX 表缺少 ' + missing.length + ' 个契约音效：[' + missing.join(', ') +
      ']（当前表里共 ' + SFX_KEYS.length + ' 个：' + SFX_KEYS.join(', ') + '）'
  );
});

test('f3 SFX 表解析结果非空且无重复键（防止解析器静默失效）', () => {
  assert.ok(SFX_KEYS.length > 0, 'src/10-audio.js 的 SFX 表一个键都没解析到：格式可能变了（方法应为缩进 6 空格的 name(V) {）');
  const dup = SFX_KEYS.filter((x, i) => SFX_KEYS.indexOf(x) !== i);
  assert.deepStrictEqual(dup, [], 'src/10-audio.js 的 SFX 表有重复键：' + dup.join(', '));
});

/* ==========================================================================
   g. 模块语法：拼接进单个 script 标签，不允许 ES module 语法
   ========================================================================== */
test('g1 src/*.js 里没有行首 import / export', () => {
  const hits = [];
  for (const rel of SRC_JS) {
    const lines = readText('src/' + rel).split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*(?:import|export)\b/.test(lines[i])) {
        hits.push('src/' + rel + ':' + (i + 1) + ' :: ' + lines[i].trim().slice(0, 100));
      }
    }
  }
  assert.deepStrictEqual(
    hits,
    [],
    '发现 ' + hits.length + ' 处 ES module 语法（产物是拼接进单个 script 标签，浏览器会直接报错）：\n  ' + hits.slice(0, 20).join('\n  ')
  );
});

/* ==========================================================================
   h. 安全原语（B站 Toy 规则第 5 条：自研代码必须干净）
   ========================================================================== */
const SECURITY_RULES = [
  { id: 'h1', name: 'eval(', re: /(?<![A-Za-z0-9_$.])eval\s*\(/ },
  { id: 'h2', name: 'new Function', re: /\bnew\s+Function\b/ },
  { id: 'h3', name: 'document.write', re: /\bdocument\s*\.\s*write\b/ },
  { id: 'h4', name: 'atob(', re: /(?<![A-Za-z0-9_$])atob\s*\(/ },
  { id: 'h5', name: 'XMLHttpRequest', re: /\bXMLHttpRequest\b/ },
  { id: 'h6', name: 'fetch(', re: /(?<![A-Za-z0-9_$])fetch\s*\(/ },
  { id: 'h7', name: 'WebSocket', re: /\bWebSocket\b/ },
];
const SECURITY_SAMPLES = {
  'eval(': "const x = eval('1');",
  'new Function': "const f = new Function('return 1');",
  'document.write': "document.write('<b>x</b>');",
  'atob(': "const raw = atob('eA==');",
  'XMLHttpRequest': 'const xhr = new XMLHttpRequest();',
  'fetch(': "fetch('/x');",
  'WebSocket': "const ws = new WebSocket('ws://x');",
};

// 扫描范围：src/*.js + src/index.html
const SECURITY_TARGETS = SRC_JS.map((f) => 'src/' + f).concat(['src/index.html']);

for (const rule of SECURITY_RULES) {
  test(rule.id + ' src/*.js 与 src/index.html 不出现 ' + rule.name, () => {
    const hits = [];
    for (const rel of SECURITY_TARGETS) {
      const lines = readText(rel).split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (rule.re.test(lines[i])) hits.push(rel + ':' + (i + 1) + ' :: ' + lines[i].trim().slice(0, 100));
      }
    }
    assert.deepStrictEqual(
      hits,
      [],
      '自研代码命中 ' + rule.name + ' ' + hits.length + ' 处（Toy 包体安全检查会退件）：\n  ' + hits.slice(0, 20).join('\n  ')
    );
  });
}

test('h8 安全原语正则自检：每个模式都能命中自己的样本（防正则写错导致永远绿）', () => {
  for (const rule of SECURITY_RULES) {
    const sample = SECURITY_SAMPLES[rule.name];
    assert.ok(sample, '安全规则 ' + rule.name + ' 缺少自检样本');
    assert.ok(rule.re.test(sample), '安全规则 ' + rule.name + ' 的正则命不中样本「' + sample + '」：这条规则实际失效了');
  }
});

/* ==========================================================================
   i. 体积预算：单文件产物必须存在且不超预算（不允许 skip）
   ========================================================================== */
const SINGLE_FILE = 'dist/山海森之突袭_V1.html';
const SINGLE_BUDGET = 1100000;

test('i1 单文件产物存在，且体积 <= ' + SINGLE_BUDGET + ' B', () => {
  assert.ok(
    fs.existsSync(at(SINGLE_FILE)),
    '找不到 ' + SINGLE_FILE + '：先跑「npm run build:all」生成产物，再跑本套件（本测试不允许 skip）'
  );
  const bytes = fs.statSync(at(SINGLE_FILE)).size;
  assert.ok(
    bytes <= SINGLE_BUDGET,
    SINGLE_FILE + ' 当前 ' + bytes + ' B，超出预算 ' + SINGLE_BUDGET + ' B 共 ' + (bytes - SINGLE_BUDGET) + ' B'
  );
});

/* ==========================================================================
   j. package.json：scripts 与 engines
   ========================================================================== */
const PKG = JSON.parse(pkgSrc);

test('j1 package.json 的 scripts 同时包含 build / build:all / test', () => {
  assert.ok(PKG.scripts && typeof PKG.scripts === 'object', 'package.json 没有 scripts 字段');
  for (const name of ['build', 'build:all', 'test']) {
    assert.strictEqual(
      typeof PKG.scripts[name],
      'string',
      'package.json 的 scripts 缺少 "' + name + '"（当前有：' + Object.keys(PKG.scripts).join(', ') + '）'
    );
    assert.ok(PKG.scripts[name].trim().length > 0, 'package.json 的 scripts["' + name + '"] 是空命令');
  }
});

test('j2 package.json 的 engines.node 声明为 >=22', () => {
  assert.ok(PKG.engines && typeof PKG.engines === 'object', 'package.json 没有 engines 字段');
  assert.strictEqual(
    PKG.engines.node,
    '>=22',
    'package.json 的 engines.node 应为 ">=22"，实际是 ' + JSON.stringify(PKG.engines.node)
  );
});

/* ==========================================================================
   k. UGC 原语：内容安全红线（Toy 规则第 9 条）
   ========================================================================== */
const UGC_PATTERNS = [
  { name: '<input>', re: /<input\b/i },
  { name: '<textarea>', re: /<textarea\b/i },
  { name: 'contenteditable', re: /contenteditable\s*=\s*["']?true/i },
  { name: 'getUserMedia', re: /getUserMedia\s*\(/ },
  { name: 'MediaRecorder', re: /MediaRecorder\b/ },
  { name: 'type="file"', re: /type\s*=\s*["']file["']/i },
];

test('k1 src/index.html 与 src/*.js 不含任何 UGC 原语', () => {
  // 这条原来只存在于 tests/toy-check.mjs（且只扫 dist/toy），npm test 里没人守；
  // 变异测试把 <textarea> 塞进 src/index.html 时全绿，暴露了这个空洞。
  const hits = [];
  const targets = SRC_JS.map((f) => 'src/' + f).concat('src/index.html');
  for (const rel of targets) {
    for (const p of UGC_PATTERNS) {
      if (p.re.test(readText(rel))) hits.push(rel + ' 命中 ' + p.name);
    }
  }
  assert.deepStrictEqual(hits, [], '出现 UGC 原语（平台内容安全红线）：' + hits.join(' | '));
});

test('k2 UGC 检测器自检：6 个模式都能命中自己的样本', () => {
  // 防止正则写错导 k1 永远绿
  const samples = ['<input type=text>', '<textarea></textarea>', 'contenteditable="true"', 'navigator.getUserMedia(', 'new MediaRecorder(', 'type="file"'];
  const missing = UGC_PATTERNS.filter((p, i) => !p.re.test(samples[i])).map((p) => p.name);
  assert.deepStrictEqual(missing, [], '这些 UGC 模式匹配不到自己的样本：' + missing.join(', '));
});

test('j3 scripts 里每个 node <入口文件> 都真实存在', () => {
  // 只查「test 里含 tests/playtest.mjs」会把整条 test 链改写成死断言：
  // 一旦 test 改成 npm run 串联，这条就必然失败，于是任何变异都被它连带判红，
  // 变异测试的证据就全变成它了（真实发生过）。改成扫全部 scripts 里的入口路径。
  const missing = [];
  for (const [name, cmd] of Object.entries(PKG.scripts || {})) {
    for (const m of String(cmd).matchAll(/node\s+(?!--)([^\s&|;]+)/g)) {
      const rel = m[1].replace(/^--test$/, '').trim();
      if (!rel || rel.startsWith('-')) continue;
      if (!fs.existsSync(at(rel))) missing.push('scripts["' + name + '"] -> ' + rel);
    }
  }
  assert.deepStrictEqual(missing, [], 'package.json 里有指向不存在的入口：' + missing.join(' | '));
});
