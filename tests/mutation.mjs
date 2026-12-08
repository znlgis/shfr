#!/usr/bin/env node
/**
 * tests/mutation.mjs —— 变异测试：证明这套测试不是摆设
 * ---------------------------------------------------------------------------
 * 断言「测试全绿」只说明现在没坏，不说明测试抓得住坏。
 * 这里往仓库的一份临时副本里逐个注入真实故障，再跑对应测试套件，
 * 要求**每一个注入都必须被抓住**（测试以非 0 退出）。任何一个漏掉，
 * 都说明那条断言是空的，比没有测试更危险。
 *
 * 工作方式：
 *   1. 把需要的目录/文件拷到系统临时目录（不碰工作区）
 *   2. 注入一处故障
 *   3. 跑该故障应该触发的测试套件
 *   4. 断言套件以非 0 退出；记录「注入了什么 -> 哪条断言抓住」
 *   5. 删掉临时副本
 *
 * 用法：
 *   node tests/mutation.mjs            # 全部
 *   node tests/mutation.mjs --fast     # 跳过要重建产物的慢项
 *   node tests/mutation.mjs --list      # 只列清单
 *
 * 退出码：0 全部被抓住；1 有漏网的；2 环境错误。
 * ---------------------------------------------------------------------------
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const FAST = argv.includes('--fast');
const LIST_ONLY = argv.includes('--list');

// 拷贝范围：够跑所有套件即可，不含 _shots / .git / dist 之外的历史产物
const COPY_DIRS = ['src', 'docs', 'boot', 'vendor', 'tests', 'art-src'];
const COPY_FILES = ['build.mjs', 'package.json', 'README.md'];

/** suite 决定注入后跑哪一套；slow 项需要重建产物 */
const SUITES = {
  static: { cmd: ['--test', 'tests/contract-static.mjs'], slow: false },
  unit: { cmd: ['--test', 'tests/inflate.test.mjs', 'tests/singlefile.test.mjs'], slow: false },
  // 不传 --no-build：boot/*.js 是「构建期内联」的，不重建的话对 loader 的变异
  // 根本进不了被测产物，测试会假绿（M19/M20/M21 就是这么漏的）。
  artifact: { cmd: ['tests/artifact.e2e.mjs'], slow: true },
  playtest: { cmd: ['tests/playtest.mjs', '--build'], slow: true },
};

/**
 * 每条 mutation：file 相对工程根；find 必须恰好出现一次；replace 为替换内容；
 * suite 为预期抓住它的套件；why 说明这条注入违反了什么契约。
 */
const MUTATIONS = [
  // ---- 构建清单 ----
  { id: 'M01', suite: 'static', file: 'build.mjs', find: "'50-game.js', ", replace: '', why: '构建漏接 50-game.js（核心玩法模块）' },
  { id: 'M02', suite: 'static', file: 'build.mjs', find: "const CSS_FILES = ['70-ui.css', '75-hud.css'];", replace: "const CSS_FILES = ['75-hud.css', '70-ui.css'];", why: '交换 CSS 顺序（hud 样式会被界面样式压过）' },
  { id: 'M03', suite: 'static', file: 'build.mjs', find: "'90-main.js'];", replace: '];', why: '构建漏接 90-main.js（启动模块）' },

  // ---- 内容清单 ----
  { id: 'M04', suite: 'static', file: 'src/30-models.js', find: "'zhen'", replace: "'zhen_bird'", why: '异兽 id 与设计真源不一致' },
  { id: 'M05', suite: 'static', file: 'src/30-models.js', find: "TRAINER_IDS = ['t_bolt', 't_leaf', 't_ember', 't_tide']", replace: "TRAINER_IDS = ['t_bolt', 't_leaf', 't_ember', 't_wave']", why: '行者 id 与设计真源不一致' },
  { id: 'M06', suite: 'static', file: 'src/10-audio.js', find: 'boss_roar', replace: 'boss_howl', why: '音效名与契约 §3.2 名单不符' },

  // ---- 禁用词 ----
  { id: 'M07', suite: 'static', file: 'src/40-util.js', find: '(() => {', replace: '// PIKACHU\n(() => {', why: '源码混入旧 IP 物种名' },
  { id: 'M08', suite: 'static', file: 'docs/CONTRACT.md', find: '# 山海 · 森之突袭 · 项目契约', replace: '# 山海 · 森之突袭 · 项目契约（皮卡丘）', why: '文档混入旧 IP 角色名' },

  // ---- 模块语法 / 安全原语 ----
  { id: 'M09', suite: 'static', file: 'src/40-util.js', find: '(() => {', replace: "import x from 'y';\n(() => {", why: '模块用了 ES module 语法（产物是单个 script）' },
  { id: 'M10', suite: 'static', file: 'src/40-util.js', find: '(() => {', replace: 'eval("1");\n(() => {', why: '源码出现 eval（Toy 规则第 5 条）' },
  { id: 'M11', suite: 'static', file: 'src/40-util.js', find: '(() => {', replace: 'fetch("/x");\n(() => {', why: '源码出现 fetch（会触发站外/网络规则）' },
  { id: 'M12', suite: 'static', file: 'src/index.html', find: '<div id="app">', replace: '<div id="app"><textarea></textarea>', why: '页面出现 UGC 输入框（内容安全红线）' },

  // ---- 元信息 ----
  { id: 'M13', suite: 'static', file: 'package.json', find: '"test": "npm run test:unit', replace: '"xtest": "npm run test:unit', why: 'package.json 缺 test 脚本' },
  { id: 'M14', suite: 'static', file: 'package.json', find: '"node": ">=22"', replace: '"node": ">=16"', why: 'engines 声明低于实际要求' },

  // ---- 美术素材 ----
  { id: 'M15', suite: 'static', file: 'src/art/kui.webp', bin: true, why: '删掉一张必需的异兽贴图' },

  // ---- 解压链路 ----
  { id: 'M16', suite: 'unit', file: 'boot/inflate.js', find: 'var LEN_BASE = [3,', replace: 'var LEN_BASE = [4,', why: '长度基表错一位（解压出的字节会错位）' },
  { id: 'M17', suite: 'unit', file: 'boot/inflate.js', find: 'if ((len ^ 0xFFFF) !== nlen)', replace: 'if (false)', why: '关掉存储块长度校验' },
  { id: 'M18', suite: 'unit', file: 'boot/inflate.js', find: "var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';", replace: "var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';", why: 'base64 字母表被换成 URL-safe 变体（解码全错）' },

  // ---- 产物保真 ----
  { id: 'M19', suite: 'artifact', file: 'boot/loader.js', find: "style.textContent = data.css;", replace: 'style.textContent = "";', why: '注入 CSS 时被清空（界面全裸）' },
  { id: 'M20', suite: 'artifact', file: 'boot/loader.js', find: 'document.body.appendChild(script);', replace: 'void 0;', why: '不注入 JS（白屏）' },
  { id: 'M21', suite: 'artifact', file: 'boot/loader.js', find: "var script = document.createElement('script');", replace: "var script = document.createElement('div');", why: '把脚本注入成 div（脚本不执行）' },

  // ---- 玩法链路 ----
  { id: 'M22', suite: 'playtest', file: 'src/50-game.js', find: 'const WAVE_TOTAL = WAVES.length;', replace: 'const WAVE_TOTAL = WAVES.length - 1;', why: '关卡总数少一波（第 8 波 BOSS 永远打不到）' },
];

if (LIST_ONLY) {
  for (const m of MUTATIONS) console.log(m.id + '  [' + m.suite + ']  ' + m.why);
  console.log('\n共 ' + MUTATIONS.length + ' 条');
  process.exit(0);
}

const active = FAST ? MUTATIONS.filter((m) => !SUITES[m.suite].slow) : MUTATIONS;
if (FAST) console.log('[mutation] --fast：跳过 ' + (MUTATIONS.length - active.length) + ' 条需要重建产物的慢项\n');

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, ent.name);
    const d = path.join(to, ent.name);
    if (ent.isDirectory()) copyTree(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

function prepareCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shfr-mut-'));
  for (const d of COPY_DIRS) {
    const src = path.join(ROOT, d);
    if (fs.existsSync(src)) copyTree(src, path.join(dir, d));
  }
  for (const f of COPY_FILES) {
    const src = path.join(ROOT, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, f));
  }
  // 产物型套件要从工作区带上当前 dist（--no-build 直接验）
  const distSrc = path.join(ROOT, 'dist');
  if (fs.existsSync(distSrc)) {
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
    fs.copyFileSync(path.join(distSrc, '山海森之突袭_V1.html'), path.join(dir, 'dist', '山海森之突袭_V1.html'));
  }
  return dir;
}

function applyMutation(dir, m) {
  const target = path.join(dir, m.file);
  if (m.bin) {
    fs.rmSync(target, { force: true });
    return '已删除文件 ' + m.file;
  }
  const before = fs.readFileSync(target, 'utf8');
  const count = before.split(m.find).length - 1;
  if (count !== 1) throw new Error(m.file + ' 里 "' + m.find.slice(0, 40) + '" 出现 ' + count + ' 次（预期 1 次）');
  fs.writeFileSync(target, before.replace(m.find, m.replace), 'utf8');
  return m.file + ': ' + JSON.stringify(m.find.slice(0, 46)) + ' -> ' + JSON.stringify(m.replace.slice(0, 46));
}

function runSuite(dir, name) {
  const suite = SUITES[name];
  const args = suite.cmd;
  try {
    execFileSync(process.execPath, args, { cwd: dir, stdio: 'pipe', timeout: 600000, encoding: 'utf8' });
    return { code: 0, output: '' };
  } catch (e) {
    return { code: e.status === undefined ? -1 : e.status, output: String((e.stdout || '') + (e.stderr || '')).slice(-4000) };
  }
}

/** 从失败输出里摘出第一条失败断言，作为「被谁抓住」的证据 */
function firstFail(raw) {
  // node --test 的失败行带 ANSI 颜色码，不剥掉会把整段控制序列当成证据
  const output = String(raw).replace(/\u001b\[[0-9;]*m/g, '');
  const pats = [
    /(?:✖|not ok)\s+(.+?)\s+\(\d+(?:\.\d+)?ms\)/m,
    /^\s*(?:✖|not ok)\s+(.+)$/m,
    /AssertionError[^\n]*?(?:message:)?\s*[「:：]?([^\n]{10,160})/m,
    /\[FAIL\]\s+([^\n]{6,160})/m,
  ];
  for (const p of pats) {
    const m = output.match(p);
    if (m) return m[1].trim().slice(0, 160);
  }
  return '(套件非 0 退出)';
}

const rows = [];
let escaped = 0;
for (let i = 0; i < active.length; i++) {
  const m = active[i];
  let dir = null;
  try {
    dir = prepareCopy();
    const what = applyMutation(dir, m);
    const r = runSuite(dir, m.suite);
    const caught = r.code !== 0;
    if (!caught) escaped += 1;
    rows.push({ id: m.id, suite: m.suite, what, why: m.why, caught, evidence: caught ? firstFail(r.output) : '测试仍然全绿 —— 这条断言是空的' });
    console.log((caught ? '  [CAUGHT] ' : '  [ESCAPED] ') + m.id + '  ' + m.why);
    if (caught) console.log('             -> ' + rows[rows.length - 1].evidence);
  } catch (e) {
    rows.push({ id: m.id, suite: m.suite, what: '', why: m.why, caught: false, evidence: '注入失败: ' + e.message });
    escaped += 1;
    console.log('  [ERROR]  ' + m.id + '  ' + e.message);
  } finally {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* Windows 上偶尔被占用 */ } }
  }
}

const report = {
  tool: 'tests/mutation.mjs',
  at: new Date().toISOString(),
  total: rows.length,
  caught: rows.filter((r) => r.caught).length,
  escaped,
  rows,
};
fs.mkdirSync(path.join(ROOT, '_shots'), { recursive: true });
fs.writeFileSync(path.join(ROOT, '_shots', 'mutation.json'), JSON.stringify(report, null, 2), 'utf8');

console.log('\n------------------------------------------------------------');
console.log('  注入 ' + report.total + ' 处故障 / 抓住 ' + report.caught + ' 处 / 漏网 ' + report.escaped + ' 处');
console.log('  报告: _shots/mutation.json');
console.log('------------------------------------------------------------');
process.exit(escaped ? 1 : 0);
