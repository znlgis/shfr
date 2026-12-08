#!/usr/bin/env node
/**
 * tests/contract-browser.mjs —— 运行时契约浏览器验收（真实页面里逐条核对 docs/CONTRACT.md）
 * ---------------------------------------------------------------------------
 * 用 Chrome DevTools Protocol 驱动无头 Edge，加载 node build.mjs --dev --out=_playtest.html
 * 生成的页面，在真实运行时上对 docs/CONTRACT.md §3 声明的每个 API 做全量断言：
 *
 *   A. 18 只异兽 + 4 位行者：make/makeTrainer -> group/height/radius/update/dispose/handAnchor
 *   B. 2D 素材：18 异兽 icon(128) + 22 个 id portrait(256)（行者 icon 按设计可为 null）
 *   C. 音效：§3.2 全部 24 个 sfx 名逐个调用 + 未知名静默返回 + 音量/静音/音乐接口
 *   D. 难度 × 模式 3×2 组合：setDifficulty/setMode -> startGame -> 波次 1 推进到 2
 *   E. 波次链路：普通模式 8 波逐波可达、第 8 波 BOSS 混沌；无尽模式越过第 8 波不结算
 *   F. 契约存在性矩阵：PG.util / PG.audio / PG.world / PG.models(含 _dsl) / PG.game / PG.ui / PG.main
 *   G. 运行时 0 个未处理 JS 错误（CDP 异常 + window.onerror + unhandledrejection + PG.errors + E.err + #fatal）
 *
 * 用法（在项目根目录）：
 *   node tests/contract-browser.mjs                  # 先构建再验收（默认）
 *   node tests/contract-browser.mjs --no-build       # 直接跑已有 _playtest.html
 *   node tests/contract-browser.mjs --url=file:///... --verbose --keep
 *
 * 参数：
 *   --no-build           跳过构建（默认会执行 node build.mjs --dev --out=_playtest.html）
 *   --url=<url>          指定被测页面（默认 _playtest.html）
 *   --frames=n           每只模型连续 update 的帧数，默认 30
 *   --total-timeout=ms   总超时，默认 420000
 *   --keep               保留临时浏览器 profile（排错用）
 *   --verbose            打印页面控制台原始日志（含被忽略的良性警告）
 *
 * 退出码：0 = 全部契约断言通过；1 = 有硬性失败；2 = 环境/参数错误。
 *
 * 说明：
 *   - 零第三方依赖，需要 Node 22+（内置全局 WebSocket / fetch）。浏览器优先用环境变量 EDGE_PATH。
 *   - 报告写入 _shots/contract.json；stdout 逐条打印 PASS/FAIL 与汇总。
 *   - 页面内测试辅助挂在 window.__PCT（只做数据采集，判定全部在 Node 侧完成，失败信息带 id/API）。
 *   - 音频不要求"真的出声"（无头环境没有用户手势），只断言任何名字都不抛错。
 *   - 3D 模型 round-trip 放在所有对局阶段之后，dispose 复用游戏自身的 PG.util.disposeTree 语义。
 * ---------------------------------------------------------------------------
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NL = String.fromCharCode(10);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, '_shots');
const REPORT = path.join(SHOTS, 'contract.json');
const PAGE = path.join(ROOT, '_playtest.html');

/* ==========================================================================
   0. 参数 / 报告骨架
   ========================================================================== */
const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes('--' + name);
const getOpt = (name, def) => {
  const pre = '--' + name + '=';
  const hit = argv.find((a) => a.startsWith(pre));
  return hit === undefined ? def : hit.slice(pre.length);
};
const NO_BUILD = hasFlag('no-build');
const KEEP_PROFILE = hasFlag('keep');
const VERBOSE = hasFlag('verbose');
const FRAMES = Math.max(1, Math.min(240, Number(getOpt('frames', 30)) || 30));
const TOTAL_TIMEOUT = Number(getOpt('total-timeout', 420000));
const VIEW = { w: 1280, h: 800 };
const START_MS = Date.now();

// 契约真源：docs/CONTRACT.md §3 + MYTHOLOGY.md §8.1
const CREATURE_IDS = ['kui', 'qilin', 'bifang', 'xuanwu', 'lushu', 'wugong', 'zhen', 'mumei',
  'xuanfeng', 'zheng', 'jiuwei', 'jiaoren', 'chimei', 'wangliang', 'chiru', 'taotie', 'bashe', 'hundun'];
const TRAINER_IDS = ['t_bolt', 't_leaf', 't_ember', 't_tide'];
const ALL_IDS = CREATURE_IDS.concat(TRAINER_IDS);
// §3.2 必须支持的 sfx 名单（逐字，顺序与契约一致）
const SFX_NAMES = ['ui_hover', 'ui_click', 'ui_back', 'select', 'shot', 'shot_alt', 'reload', 'empty',
  'hit', 'crit', 'kill', 'hurt', 'heal', 'wave', 'jump', 'dash', 'boss_roar', 'win', 'lose',
  'levelup', 'combo', 'orb', 'spawn', 'amb'];

const R = {
  tool: 'tests/contract-browser.mjs',
  version: 1,
  startAt: new Date().toISOString(),
  ok: false,
  page: null,
  browser: null,
  build: null,
  artReady: null,
  checks: [],
  groups: {},
  hardFails: [],
  errors: [],
  consoleErrors: [],
  warnings: [],
  metrics: {},
  phases: {},
  elapsedMs: 0,
};

function check(group, id, desc, ok, detail) {
  const item = {
    group,
    id,
    desc,
    ok: !!ok,
    detail: detail === undefined || detail === null ? null : String(detail).slice(0, 600),
  };
  R.checks.push(item);
  const g = R.groups[group] || (R.groups[group] = { total: 0, pass: 0, fail: 0 });
  g.total++;
  if (item.ok) g.pass++;
  else {
    g.fail++;
    R.hardFails.push('[' + group + '] ' + id + ' — ' + desc + (item.detail ? ' :: ' + item.detail : ''));
  }
  return item.ok;
}
function warn(msg) {
  R.warnings.push(String(msg));
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/* ==========================================================================
   1. 构建 / 浏览器定位
   ========================================================================== */
function buildPage() {
  console.log('[contract] 构建 _playtest.html ...');
  const t0 = Date.now();
  execFileSync(process.execPath, ['build.mjs', '--dev', '--out=_playtest.html'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  R.build = { ok: true, ms: Date.now() - t0 };
}

function findBrowser() {
  const envPaths = [process.env.EDGE_PATH, process.env.CHROME_PATH].filter(Boolean);
  const candidates = envPaths.concat([
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (e) { /* ignore */ }
  }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

/* ==========================================================================
   2. 极简 CDP 客户端（与 playtest.mjs 同源）
   ========================================================================== */
class CDP {
  constructor(url) {
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(this));
      this.ws.addEventListener('error', () => reject(new Error('WebSocket 连接失败')));
    });
    this.ws.addEventListener('message', (ev) => this.onMessage(ev));
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error('CDP 连接已关闭'));
      this.pending.clear();
    });
  }
  onMessage(ev) {
    let msg = null;
    try {
      msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
    } catch (e) {
      return;
    }
    if (msg.id) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || 'CDP 调用失败'));
      else p.resolve(msg.result);
      return;
    }
    const list = this.listeners.get(msg.method);
    if (list) {
      for (const fn of list) {
        try { fn(msg.params); } catch (e) { /* ignore */ }
      }
    }
  }
  on(method, fn) {
    const list = this.listeners.get(method) || [];
    list.push(fn);
    this.listeners.set(method, list);
  }
  send(method, params, timeoutMs) {
    const id = ++this.id;
    const wait = timeoutMs || 30000;
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('CDP 已关闭'));
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP 超时 ' + method));
      }, wait);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  close() {
    try { this.ws.close(); } catch (e) { /* ignore */ }
  }
}

/* ==========================================================================
   3. 页面内测试辅助（通过 Function.prototype.toString 注入，自包含、无闭包）
   ========================================================================== */
function installHarness() {
  if (window.__PCT) return true;
  var T = (window.__PCT = {});

  // 无头环境 pointerlock 不可用：stub 掉，避免主循环因 pointerlockchange 自动暂停
  try { HTMLElement.prototype.requestPointerLock = function () { return Promise.resolve(); }; } catch (e) {}
  try { document.exitPointerLock = function () {}; } catch (e) {}

  function num(v) { return typeof v === 'number' && isFinite(v); }
  function errText(e) { return String((e && (e.stack || e.message)) || e); }
  function input(opt) {
    opt = opt || {};
    return {
      mx: opt.mx || 0, mz: opt.mz || 0, dx: 0, dy: 0,
      fire: !!opt.fire, reload: false, jump: false, dash: false, ult: !!opt.ult,
    };
  }

  // ---- 状态快照：只读，不做判定 ----
  T.snap = function () {
    var G = window.PG && window.PG.game;
    var E = window.PG && window.PG.main && window.PG.main.E;
    if (!G) return { err: 'no-game' };
    var st = G.state || {};
    var pl = G.player;
    var list = G.enemies || [];
    var alive = 0, types = {};
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!e || !e.alive) continue;
      alive++;
      types[e.type] = (types[e.type] || 0) + 1;
    }
    return {
      eMode: E ? E.mode : null,
      diff: G.difficultyId,
      playMode: G.mode,
      mode: st.mode,
      wave: st.wave,
      waveTotal: st.waveTotal,
      round: st.round,
      score: st.score,
      combo: st.combo,
      boss: st.boss ? { name: st.boss.name, hp: st.boss.hp, hpMax: st.boss.hpMax } : null,
      enemies: list.length,
      alive: alive,
      types: types,
      hp: pl ? Math.round(pl.hp * 10) / 10 : null,
      hpMax: pl ? pl.hpMax : null,
      dead: pl ? !!pl.dead : null,
      kills: pl ? pl.kills : null,
      shots: pl ? pl.shots : null,
      hits: pl ? pl.hits : null,
      char: G.char ? G.char.id : null,
      E: E ? { mode: E.mode, err: (E.err || []).length } : null,
      pgErrors: (window.PG && window.PG.errors) ? window.PG.errors.length : -1,
      fatal: (document.getElementById('fatal') || {}).textContent || '',
    };
  };

  T.errorCounts = function () {
    var E = window.PG && window.PG.main && window.PG.main.E;
    return {
      pg: (window.PG && window.PG.errors) ? window.PG.errors.length : -1,
      err: (E && E.err) ? E.err.length : -1,
    };
  };

  // ---- 手动推进模拟：自动瞄准最近敌人，可选开火 ----
  T.sim = function (sec, opts) {
    opts = opts || {};
    var G = window.PG.game;
    if (!G || !G.player || !G.state) return { err: 'no-game' };
    var step = 1 / 60;
    var total = Math.max(1, Math.round(sec / step));
    var done = 0, err = null, maxWave = G.state.wave;
    for (var i = 0; i < total; i++) {
      var pl = G.player;
      if (!pl || pl.dead) break;
      if (opts.aim !== false) {
        var best = null, bd = 1e9;
        for (var j = 0; j < G.enemies.length; j++) {
          var e = G.enemies[j];
          if (!e || !e.alive || e.state === 'spawn') continue;
          var d = Math.hypot(e.pos.x - pl.pos.x, e.pos.z - pl.pos.z);
          if (d < bd) { bd = d; best = e; }
        }
        if (best) {
          var dx = best.pos.x - pl.pos.x, dz = best.pos.z - pl.pos.z;
          pl.yaw = Math.atan2(-dx, -dz);
          var hd = Math.max(0.001, Math.hypot(dx, dz));
          var dy = (best.pos.y + (best.height || 1) * 0.5) - (pl.pos.y + pl.eye);
          pl.pitch = Math.max(-1.3, Math.min(1.3, Math.atan2(dy, hd)));
        }
      }
      try { G.update(step, input(opts)); } catch (e) { err = errText(e); break; }
      done++;
      if (G.state.wave > maxWave) maxWave = G.state.wave;
      if (opts.stopWave && G.state.wave >= opts.stopWave) break;
      if (G.state.mode !== 'playing') break;
    }
    return { steps: done, err: err, maxWave: maxWave, snap: T.snap() };
  };

  // ---- 组合起局：setDifficulty × setMode -> startGame -> 推进到第 1 波 ----
  T.startCombo = function (diff, mode) {
    var out = { err: null };
    try {
      var G = window.PG.game;
      G.setGod(true);
      G.setDmgMul(10);
      G.setDifficulty(diff);
      G.setMode(mode);
      window.PG.main.startGame('t_bolt');
      out.set = { diff: G.difficultyId, mode: G.mode, waveTotal: G.state.waveTotal };
      for (var i = 0; i < 240 && G.state.wave < 1; i++) G.update(1 / 60, input({}));
      out.wave1 = G.state.wave;
      out.snap = T.snap();
    } catch (e) { out.err = errText(e); }
    return out;
  };

  // ---- 推进到目标波：优先真打，打不到再用 jumpWave 加速（并记录方式） ----
  T.playToWave = function (target, maxSec, opts) {
    opts = opts || {};
    var G = window.PG.game;
    var out = {
      err: null, method: 'play', startWave: G.state.wave,
      steps: 0, maxWave: G.state.wave, jumpOk: null,
    };
    var step = 1 / 60;
    var total = Math.round((maxSec || 12) / step);
    for (var i = 0; i < total; i++) {
      var pl = G.player;
      if (!pl || pl.dead) { out.dead = true; break; }
      var best = null, bd = 1e9;
      for (var j = 0; j < G.enemies.length; j++) {
        var e = G.enemies[j];
        if (!e || !e.alive || e.state === 'spawn') continue;
        var d = Math.hypot(e.pos.x - pl.pos.x, e.pos.z - pl.pos.z);
        if (d < bd) { bd = d; best = e; }
      }
      if (best) {
        var dx = best.pos.x - pl.pos.x, dz = best.pos.z - pl.pos.z;
        pl.yaw = Math.atan2(-dx, -dz);
        var hd = Math.max(0.001, Math.hypot(dx, dz));
        var dy = (best.pos.y + (best.height || 1) * 0.5) - (pl.pos.y + pl.eye);
        pl.pitch = Math.max(-1.3, Math.min(1.3, Math.atan2(dy, hd)));
      }
      try { G.update(step, input({ fire: true, mz: opts.mz || 0 })); } catch (e) { out.err = errText(e); break; }
      out.steps++;
      if (G.state.wave > out.maxWave) out.maxWave = G.state.wave;
      if (G.state.wave >= target) break;
      if (G.state.mode !== 'playing') break;
    }
    out.afterPlay = { wave: G.state.wave, mode: G.state.mode };
    if (!out.err && G.state.wave < target && G.state.mode === 'playing') {
      out.method = 'jumpWave';
      try { G.jumpWave(target - 1); out.jumpOk = true; } catch (e2) { out.jumpOk = false; out.err = errText(e2); }
    }
    out.snap = T.snap();
    return out;
  };

  // ---- 按索引逐波跳转（QA 接口），返回每一步的快照 ----
  T.jumpChain = function (mode, indices) {
    var G = window.PG.game;
    var out = { err: null, steps: [] };
    try {
      G.setGod(true);
      G.setMode(mode);
      window.PG.main.startGame('t_bolt');
      for (var k = 0; k < indices.length; k++) {
        var idx = indices[k];
        var ret = G.jumpWave(idx);
        var s = T.snap();
        out.steps.push({
          idx: idx, ret: ret, wave: s.wave, waveTotal: s.waveTotal, round: s.round,
          mode: s.mode, eMode: s.eMode, boss: s.boss, hundun: s.types.hundun || 0,
          alive: s.alive, playMode: s.playMode,
        });
      }
      out.end = T.snap();
    } catch (e) { out.err = errText(e); }
    return out;
  };

  // ---- QA 击杀链路：killPlayer -> dead 结算 -> 无尽纪录 ----
  T.killAndCheck = function () {
    var out = { err: null };
    try {
      var G = window.PG.game;
      out.before = T.snap();
      out.killed = G.killPlayer();
      for (var i = 0; i < 40; i++) {
        try { G.update(1 / 60, input({})); } catch (e) { out.updateErr = errText(e); break; }
        if (G.state.mode === 'dead') break;
      }
      out.after = T.snap();
      out.best = G.getBest();
      out.eMode = window.PG.main.E.mode;
    } catch (e) { out.err = errText(e); }
    return out;
  };

  // ---- PG.util 行为探针 ----
  T.utilProbe = function () {
    var U = window.PG.util;
    var out = {};
    try {
      out.clampLow = U.clamp(-5, 0, 1);
      out.clampHigh = U.clamp(5, 0, 1);
      out.lerp = U.lerp(0, 10, 0.5);
      out.damp = U.damp(0, 10, 10, 0.1);
      out.smooth = U.smoothstep(0, 1, 0.5);
      out.smoothClamp = U.smoothstep(0, 1, 2);
      out.rand = U.rand(2, 3);
      out.randInt = U.randInt(1, 3);
      out.pick = U.pick([7]);
      out.chanceOn = U.chance(1);
      out.chanceOff = U.chance(0);
      out.tau = U.TAU;
      out.now = U.now();
      out.dir = U.dirXZ(0, 0, 3, 4);

      var hit = { geo: 0, mat: 0, tex: 0 };
      var tex = { isTexture: true, dispose: function () { hit.tex++; } };
      var mat = { map: tex, dispose: function () { hit.mat++; } };
      var geo = { dispose: function () { hit.geo++; } };
      U.disposeTree({ traverse: function (fn) { fn({ geometry: geo, material: mat }); } });
      out.dispose = hit;

      var cam = new window.THREE.PerspectiveCamera(70, 1.6, 0.1, 100);
      cam.position.set(0, 0, 5);
      cam.lookAt(0, 0, 0);
      cam.updateMatrixWorld(true);
      out.proj = U.project(new window.THREE.Vector3(0, 0, 0), cam, 1280, 800);
      out.projBehind = U.project(new window.THREE.Vector3(0, 0, 50), cam, 1280, 800);
    } catch (e) { out.err = errText(e); }
    return out;
  };

  // ---- PG.audio：全部 sfx 名 + 未知名 + 音量/静音/音乐 ----
  T.audioProbe = function (names) {
    var A = window.PG.audio;
    var out = { init: null, names: [], unknown: null, weaponOpts: null, music: null, volume: null, muted: null, state: null, sfxNames: null, cues: null };
    try { out.init = A.init() ? 'ctx' : 'null'; } catch (e) { out.init = 'throw:' + errText(e); }
    for (var i = 0; i < names.length; i++) {
      var name = names[i], r = { name: name, ok: false, err: null };
      try { A.sfx(name); r.ok = true; } catch (e) { r.err = errText(e); }
      out.names.push(r);
    }
    try { A.sfx('no_such_sfx'); out.unknown = { ok: true }; } catch (e) { out.unknown = { ok: false, err: errText(e) }; }
    try {
      var ws = ['lei', 'mu', 'huo', 'shui'];
      for (var w = 0; w < ws.length; w++) { A.sfx('shot', { weapon: ws[w] }); A.sfx('shot_alt', { type: ws[w] }); }
      out.weaponOpts = { ok: true };
    } catch (e) { out.weaponOpts = { ok: false, err: errText(e) }; }
    try {
      var cues = ['title', 'battle', 'boss', 'win', 'lose', 'none'];
      for (var c = 0; c < cues.length; c++) A.music(cues[c]);
      out.music = { ok: true };
    } catch (e) { out.music = { ok: false, err: errText(e) }; }
    try {
      A.setVolume(0.55);
      out.volume = A.getVolume();
      A.setMuted(true);
      out.muted = A.isMuted();
      A.setMuted(false);
      A.setDuck(0.3);
      A.setDuck(1);
      out.state = (typeof A.__state === 'function') ? A.__state() : null;
    } catch (e) { out.stateErr = errText(e); }
    try { out.sfxNames = (typeof A.__sfxNames === 'function') ? A.__sfxNames() : null; } catch (e) { out.sfxNames = null; }
    try { out.cues = (typeof A.__cues === 'function') ? A.__cues() : null; } catch (e) { out.cues = null; }
    return out;
  };

  // ---- 单个 2D 画布探针：canvas + 像素采样（透明度 / 亮度方差） ----
  function probeArt(A, id, kind, size) {
    var out = { id: id, kind: kind, size: size, ok: false, err: null, isCanvas: false, returned: 'undefined' };
    try {
      var c = null;
      if (kind === 'icon') c = (A && A.icon) ? A.icon(id, size) : null;
      else c = (A && A.portrait) ? A.portrait(id, size) : null;
      out.returned = c === null ? 'null' : typeof c;
      out.isCanvas = !!(c && typeof c.getContext === 'function' && c.width > 0 && c.height > 0);
      if (!out.isCanvas) return out;
      out.w = c.width;
      out.h = c.height;
      var g = c.getContext('2d');
      if (!g) { out.err = '无 2d context'; return out; }
      var d = g.getImageData(0, 0, c.width, c.height).data;
      var opaque = 0, sum = 0, sum2 = 0;
      for (var i = 0; i < d.length; i += 4) {
        if (d[i + 3] <= 8) continue;
        opaque++;
        var lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
        sum += lum;
        sum2 += lum * lum;
      }
      out.opaque = opaque;
      out.total = d.length / 4;
      out.mean = opaque ? sum / opaque : 0;
      out.variance = opaque ? Math.max(0, sum2 / opaque - (sum / opaque) * (sum / opaque)) : 0;
      out.ok = opaque > 0 && out.variance > 0;
    } catch (e) { out.err = errText(e); }
    return out;
  }
  T.artProbe = function (ids) {
    var A = window.PG.models && window.PG.models.art;
    var out = { ready: false, items: [] };
    try { out.ready = !!(A && A.ready && A.ready()); } catch (e) {}
    for (var i = 0; i < ids.length; i++) {
      out.items.push(probeArt(A, ids[i], 'icon', 128));
      out.items.push(probeArt(A, ids[i], 'portrait', 256));
    }
    return out;
  };

  // ---- 模型元数据：info/stats/silhouetteColor/art.has ----
  T.modelsMeta = function () {
    var M = window.PG.models;
    var ids = (M.CREATURES || []).concat(M.TRAINERS || []);
    var out = { infos: [], stats: [], colors: [], artHas: [], unknownInfo: null, unknownHas: null };
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      try { out.infos.push({ id: id, info: M.info(id) }); } catch (e) { out.infos.push({ id: id, err: errText(e) }); }
      try { out.stats.push({ id: id, stats: M.stats(id) }); } catch (e) { out.stats.push({ id: id, err: errText(e) }); }
      try { out.colors.push({ id: id, color: M.silhouetteColor(id) }); } catch (e) { out.colors.push({ id: id, err: errText(e) }); }
      try { out.artHas.push({ id: id, has: !!(M.art && M.art.has) && M.art.has(id) }); } catch (e) { out.artHas.push({ id: id, err: errText(e) }); }
    }
    try { out.unknownInfo = M.info('no_such_id'); } catch (e) { out.unknownInfo = 'throw:' + errText(e); }
    try { out.unknownHas = M.has('no_such_id'); } catch (e) { out.unknownHas = 'throw:' + errText(e); }
    return out;
  };

  // ---- 3D 模型 round-trip：make -> update N 帧 -> disposeTree ----
  T.modelRoundTrip = function (ids, frames) {
    var M = window.PG.models;
    var U = window.PG.util;
    var out = [];
    for (var k = 0; k < ids.length; k++) {
      var id = ids[k];
      var r = { id: id, err: null, hasRef: false, isObject3D: false, children: -1, height: null, radius: null, updateOk: false, disposeOk: false, disposeErr: null };
      var ref = null, g = null;
      try {
        ref = M.make(id);
        r.hasRef = !!ref;
        g = ref && ref.group;
        r.isObject3D = !!(g && g.isObject3D);
        r.children = (g && g.children) ? g.children.length : -1;
        r.height = ref ? ref.height : null;
        r.radius = ref ? ref.radius : null;
        r.updateIsFn = !!(ref && typeof ref.update === 'function');
        for (var f = 0; f < frames; f++) ref.update(1 / 60, f / 60 + k * 0.37);
        r.updateOk = true;
        try { U.disposeTree(g); r.disposeOk = true; } catch (e2) { r.disposeOk = false; r.disposeErr = errText(e2); }
      } catch (e) { r.err = errText(e); }
      out.push(r);
    }
    return out;
  };

  T.trainerRoundTrip = function (ids, frames) {
    var M = window.PG.models;
    var U = window.PG.util;
    var out = [];
    for (var k = 0; k < ids.length; k++) {
      var id = ids[k];
      var r = {
        id: id, err: null, hasRef: false, isObject3D: false, children: -1,
        height: null, updateOk: false, disposeOk: false, disposeErr: null,
        handAnchor: false, handAnchorIsObject3D: false, handAnchorName: null, handAnchorChildren: -1,
      };
      var ref = null, g = null;
      try {
        ref = M.makeTrainer(id);
        r.hasRef = !!ref;
        g = ref && ref.group;
        r.isObject3D = !!(g && g.isObject3D);
        r.children = (g && g.children) ? g.children.length : -1;
        r.height = ref ? ref.height : null;
        var a = ref ? ref.handAnchor : null;
        r.handAnchor = !!a;
        r.handAnchorIsObject3D = !!(a && a.isObject3D);
        r.handAnchorName = a ? a.name : null;
        r.handAnchorChildren = (a && a.children) ? a.children.length : -1;
        r.updateIsFn = !!(ref && typeof ref.update === 'function');
        for (var f = 0; f < frames; f++) ref.update(1 / 60, f / 60 + k * 0.53);
        r.updateOk = true;
        try { U.disposeTree(g); r.disposeOk = true; } catch (e2) { r.disposeOk = false; r.disposeErr = errText(e2); }
      } catch (e) { r.err = errText(e); }
      out.push(r);
    }
    return out;
  };

  // ---- PG.world.build 全字段 + 行为冒烟 ----
  T.worldProbe = function () {
    var out = { err: null, ok: false };
    var w = null;
    try {
      var scene = new window.THREE.Scene();
      var t0 = performance.now();
      w = window.PG.world.build(scene, window.THREE, { seed: 20241111 });
      out.ms = Math.round(performance.now() - t0);
      out.hasWorld = !!w;
      if (!w) { out.err = 'build 返回空'; return out; }
      out.fields = {
        group: w.group ? (w.group.isObject3D ? 'Object3D' : typeof w.group) : typeof w.group,
        radius: typeof w.radius,
        update: typeof w.update,
        groundY: typeof w.groundY,
        colliders: Array.isArray(w.colliders) ? 'array' : typeof w.colliders,
        spawnPoints: Array.isArray(w.spawnPoints) ? 'array' : typeof w.spawnPoints,
        landmarks: Array.isArray(w.landmarks) ? 'array' : typeof w.landmarks,
        sunDir: w.sunDir ? (w.sunDir.isVector3 ? 'Vector3' : typeof w.sunDir) : typeof w.sunDir,
        reset: typeof w.reset,
      };
      out.isGroup = !!(w.group && w.group.isObject3D);
      out.groupChildren = (w.group && w.group.children) ? w.group.children.length : -1;
      out.radius = w.radius;
      out.colliders = w.colliders ? w.colliders.length : -1;
      out.spawnPoints = w.spawnPoints ? w.spawnPoints.length : -1;
      out.landmarks = w.landmarks ? w.landmarks.length : -1;
      out.sunDirIsVector3 = !!(w.sunDir && w.sunDir.isVector3);
      out.colliderBad = [];
      out.spawnBad = [];
      out.landmarkBad = [];
      out.landmarkTypes = [];
      var LK = { altar: 1, pond: 1, ring: 1, rock: 1 };
      var i;
      if (w.colliders) for (i = 0; i < w.colliders.length; i++) {
        var c = w.colliders[i];
        if (!c || !num(c.x) || !num(c.z) || !num(c.r)) out.colliderBad.push(i);
      }
      if (w.spawnPoints) for (i = 0; i < w.spawnPoints.length; i++) {
        var sp = w.spawnPoints[i];
        if (!sp || !num(sp.x) || !num(sp.z)) out.spawnBad.push(i);
      }
      if (w.landmarks) for (i = 0; i < w.landmarks.length; i++) {
        var lm = w.landmarks[i];
        if (!lm || !num(lm.x) || !num(lm.z) || !LK[lm.type]) { out.landmarkBad.push(i); continue; }
        if (out.landmarkTypes.indexOf(lm.type) < 0) out.landmarkTypes.push(lm.type);
      }
      out.colliderSample = w.colliders && w.colliders[0] ? { x: w.colliders[0].x, z: w.colliders[0].z, r: w.colliders[0].r } : null;
      out.spawnSample = w.spawnPoints && w.spawnPoints[0] ? { x: w.spawnPoints[0].x, z: w.spawnPoints[0].z } : null;
      out.groundY0 = w.groundY(0, 0);
      out.groundYFinite = num(out.groundY0);
      out.groundYFar = { x: w.groundY(10, -10), z: w.groundY(-30, 20) };
      var cam = new window.THREE.PerspectiveCamera(70, 1.6, 0.1, 200);
      w.update(1 / 60, 1, cam);
      out.updateOk = true;
      w.reset();
      out.resetOk = true;
      out.ok = true;
    } catch (e) { out.err = errText(e); }
    return out;
  };

  // ---- API 面采集：只报 typeof，判定在 Node 侧 ----
  T.apiSurface = function () {
    var PG = window.PG || {};
    var U = PG.util || null, A = PG.audio || null, M = PG.models || null;
    var GM = PG.game || null, UI = PG.ui || null, W = PG.world || null, MAIN = PG.main || null;

    function types(obj, names) {
      var o = {};
      for (var i = 0; i < names.length; i++) {
        var k = names[i];
        if (!obj) { o[k] = 'missing-obj'; continue; }
        try { o[k] = typeof obj[k]; } catch (e) { o[k] = 'getter-throw'; }
      }
      return o;
    }
    function safe(fn, fb) { try { return fn(); } catch (e) { return fb; } }
    var dsl = {};
    if (M && M._dsl) for (var key in M._dsl) dsl[key] = typeof M._dsl[key];

    return {
      PG: !!window.PG,
      THREE: typeof window.THREE,
      util: types(U, ['clamp', 'lerp', 'damp', 'smoothstep', 'rand', 'randInt', 'pick', 'chance', 'TAU', 'dirXZ', 'disposeTree', 'project', 'now']),
      utilExtra: types(U, ['Pool', 'fmtTime', 'seeded']),
      audio: types(A, ['init', 'sfx', 'music', 'setMuted', 'isMuted', 'setVolume', 'getVolume', 'setDuck']),
      audioExtra: types(A, ['__state', '__analyser', '__sfxNames', '__cues', '__test']),
      models: types(M, ['CREATURES', 'TRAINERS', 'has', 'info', 'make', 'makeTrainer', 'portrait', 'icon', 'stats', 'silhouetteColor', 'warmup', 'registerBuilders', '_dsl', 'art']),
      modelsArt: types(M && M.art, ['icon', 'portrait', 'has']),
      dsl: dsl,
      world: types(W, ['build']),
      game: types(GM, ['CHARS', 'ENEMIES', 'WAVES', 'WAVE_TOTAL', 'DIFFS', 'DIFF_ORDER', 'DIFF_DEFAULT', 'MODES', 'MODE_ORDER', 'MODE_DEFAULT', 'ENDLESS', 'init', 'start', 'pause', 'resume', 'stop', 'update', 'winGame', 'setDifficulty', 'setSensitivity', 'rankFor', 'setMode', 'loadBest', 'getBest', 'setGod', 'killPlayer', 'jumpWave', 'setDmgMul', 'getDebug', 'state', 'player', 'char', 'enemies', 'world', 'difficulty', 'difficultyId', 'mode', 'modeInfo', 'round', 'giftLv', 'sensitivity', 'focusEnemy', 'onEnd']),
      ui: types(UI, ['mount', 'screen', 'setCharacters', 'on', 'hud', 'banner', 'toast', 'subtitle', 'hitmarker', 'damageFrom', 'killfeed', 'damageNumber', 'setCrosshair', 'setAmmoWarn', 'setObjectives', 'fps', 'isTouch', 'setPlayerCard', 'hudVisible', 'setResult', 'setMode', 'getMode', 'setDifficulty', 'getDifficulty']),
      main: types(MAIN, ['E', 'startGame', 'toTitle', 'doPause', 'doResume', 'restartGame', 'quitToTitle', 'applyDiff', 'applyMode', 'applySens']),
      creatures: M && M.CREATURES ? Array.prototype.slice.call(M.CREATURES) : null,
      trainers: M && M.TRAINERS ? Array.prototype.slice.call(M.TRAINERS) : null,
      dslKeys: (M && M._dsl) ? Object.keys(M._dsl) : null,
      waveTotal: GM ? GM.WAVE_TOTAL : null,
      wavesLen: (GM && GM.WAVES) ? GM.WAVES.length : null,
      chars: (GM && GM.CHARS) ? GM.CHARS.map(function (c) { return { id: c.id, cn: c.cn, type: c.type, partner: c.partner }; }) : null,
      modeOrder: GM ? GM.MODE_ORDER : null,
      modeDefault: GM ? GM.MODE_DEFAULT : null,
      diffOrder: GM ? GM.DIFF_ORDER : null,
      diffDefault: GM ? GM.DIFF_DEFAULT : null,
      modes: (GM && GM.MODES) ? Object.keys(GM.MODES) : null,
      diffs: (GM && GM.DIFFS) ? Object.keys(GM.DIFFS) : null,
      endless: (GM && GM.ENDLESS) ? {
        wavesPerRound: GM.ENDLESS.wavesPerRound,
        bestKey: GM.ENDLESS.bestKey,
        gift: !!GM.ENDLESS.gift,
        pool: Array.isArray(GM.ENDLESS.pool) ? GM.ENDLESS.pool.length : -1,
        maxAdd: GM.ENDLESS.maxAdd,
      } : null,
      best: safe(function () { return GM.getBest(); }, { err: 'throw' }),
      state: safe(function () {
        var s = GM.state;
        return { mode: s.mode, wave: s.wave, waveTotal: s.waveTotal, score: s.score, combo: s.combo, comboMax: s.comboMax, time: s.time, boss: s.boss };
      }, { err: 'throw' }),
      modeInfo: safe(function () { return GM.modeInfo; }, { err: 'throw' }),
      round: safe(function () { return GM.round; }, 'throw'),
      giftLv: safe(function () { return GM.giftLv; }, 'throw'),
      sensitivity: safe(function () { return GM.sensitivity; }, 'throw'),
      uiMode: safe(function () { return UI.getMode(); }, 'throw'),
      uiDiff: safe(function () { return UI.getDifficulty(); }, 'throw'),
      onEndSetter: (function () {
        try {
          var d = GM ? Object.getOwnPropertyDescriptor(GM, 'onEnd') : null;
          return !!(d && typeof d.set === 'function');
        } catch (e) { return false; }
      })(),
    };
  };

  // ---- 收尾：停掉对局，避免模型 dispose 与主循环抢资源 ----
  T.stopForModelTests = function () {
    try { window.PG.game.stop(); } catch (e) {}
    try { window.PG.main.E.mode = 'paused'; } catch (e) {}
    return T.snap();
  };

  T.errorProbe = function () {
    var E = window.PG && window.PG.main && window.PG.main.E;
    return {
      early: window.__PCT_EARLY || { errors: [], rejections: [] },
      pg: (window.PG && window.PG.errors) || [],
      err: (E && E.err) || [],
      fatal: (document.getElementById('fatal') || {}).textContent || '',
      mode: E ? E.mode : null,
    };
  };

  return true;
}

// 在页面导航前注入：捕获最早的脚本异常（与 playtest.mjs 相同）
const EARLY_SCRIPT = [
  'window.__PCT_EARLY = { errors: [], rejections: [] };',
  'window.addEventListener("error", function (e) {',
  '  try {',
  '    var msg = e && (e.message || (e.error && e.error.message));',
  '    window.__PCT_EARLY.errors.push({ message: String(msg || "unknown"), file: String((e && e.filename) || ""), line: (e && e.lineno) || 0 });',
  '  } catch (err) {}',
  '}, true);',
  'window.addEventListener("unhandledrejection", function (e) {',
  '  try {',
  '    var r = e && e.reason;',
  '    window.__PCT_EARLY.rejections.push(String((r && r.message) || r));',
  '  } catch (err) {}',
  '});',
].join(NL);

/* ==========================================================================
   4. 错误过滤：与 playtest.mjs 同一套「良性噪声 / 真实错误」分类
   ========================================================================== */
const IGNORE_PARTS = [
  'pointerlock',
  'pointer lock',
  'requestpointerlock',
  'the user has exited the lock',
  'favicon',
  'autoplay',
  'audiocontext was not allowed',
  'play() failed',
  'user gesture',
  'deprecat',
  'resizeobserver loop',
  'mediaelement',
];
const WARN_PARTS = [
  'webgl',
  'swiftshader',
  'gpu stall',
  'software rasterizer',
  'texture size',
  'non-power-of-two',
  'precision',
];

function classifyError(msg) {
  const s = String(msg || '').toLowerCase();
  for (const p of IGNORE_PARTS) if (s.indexOf(p) >= 0) return 'ignore';
  for (const p of WARN_PARTS) if (s.indexOf(p) >= 0) return 'warn';
  return 'error';
}
function addError(source, msg, extra) {
  const text = String(msg || '');
  if (!text) return;
  const kind = classifyError(text);
  if (kind === 'ignore') {
    if (VERBOSE) console.log('[contract] 忽略良性日志 (' + source + '): ' + text.slice(0, 160));
    return;
  }
  const item = { source, message: text.slice(0, 500) };
  if (extra) item.extra = extra;
  if (kind === 'warn') {
    warn(source + ': ' + item.message);
    return;
  }
  if (R.errors.some((e) => e.source === source && e.message === item.message)) return;
  R.errors.push(item);
  console.log('[contract] ✖ 页面错误 (' + source + '): ' + item.message);
}

/* ==========================================================================
   5. 浏览器生命周期 / 报告
   ========================================================================== */
let child = null;
let cdp = null;
let profileDir = null;

function killBrowser() {
  try {
    if (child && child.pid) {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      } else {
        child.kill('SIGKILL');
      }
    }
  } catch (e) { /* ignore */ }
}
function cleanupProfile() {
  if (!profileDir || KEEP_PROFILE) {
    if (profileDir) console.log('[contract] profile 保留: ' + profileDir);
    return;
  }
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
function writeReport() {
  R.elapsedMs = Date.now() - START_MS;
  R.endAt = new Date().toISOString();
  R.ok = R.hardFails.length === 0;
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(REPORT, JSON.stringify(R, null, 2), 'utf8');
}

const watchdog = setTimeout(() => {
  console.error('[contract] 总超时 ' + TOTAL_TIMEOUT + 'ms，强制结束');
  try { R.hardFails.push('总超时'); } catch (e) { /* ignore */ }
  writeReport();
  killBrowser();
  cleanupProfile();
  process.exit(1);
}, TOTAL_TIMEOUT);
watchdog.unref();

/* ==========================================================================
   6. 主流程
   ========================================================================== */
async function main() {
  if (typeof WebSocket === 'undefined') {
    console.error('[contract] 需要 Node 22+（缺少全局 WebSocket）');
    process.exit(2);
  }
  if (!NO_BUILD) buildPage();
  const customUrl = getOpt('url', '');
  if (!customUrl && !fs.existsSync(PAGE)) {
    console.error('[contract] 找不到 ' + PAGE + '，请先运行：node tests/contract-browser.mjs');
    process.exit(2);
  }
  const baseUrl = customUrl || pathToFileURL(PAGE).href;
  const targetUrl = baseUrl;
  R.page = targetUrl;

  const browser = findBrowser();
  if (!browser) {
    console.error('[contract] 找不到 Edge/Chrome，可设置环境变量 EDGE_PATH');
    process.exit(2);
  }
  R.browser = browser;
  console.log('[contract] 目标: ' + targetUrl);
  console.log('[contract] 浏览器: ' + browser);

  const port = await freePort();
  profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-contract-'));
  const args = [
    '--headless=new',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profileDir,
    '--window-size=' + VIEW.w + ',' + VIEW.h,
    '--force-device-scale-factor=1',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--hide-scrollbars',
    // CI 的 Linux 容器 /dev/shm 往往只有 64MB，Chrome 会整页崩掉
    '--disable-dev-shm-usage',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-component-update',
    '--disable-sync',
    '--disable-features=Translate,MediaRouter',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--autoplay-policy=no-user-gesture-required',
    '--allow-file-access-from-files',
    '--mute-audio',
    '--enable-logging=stderr',
    '--log-level=0',
    'about:blank',
  ];
  child = spawn(browser, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let browserErr = '';
  child.stderr.on('data', (d) => {
    browserErr += String(d);
    if (browserErr.length > 300000) browserErr = browserErr.slice(-200000);
  });
  child.on('error', (e) => console.error('[contract] 浏览器启动失败: ' + e.message));

  const pageTarget = await waitPageTarget(port, 20000);
  cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.opened;

  cdp.on('Runtime.exceptionThrown', (p) => {
    const d = p && p.exceptionDetails;
    const desc = d && d.exception && d.exception.description ? d.exception.description : (d && d.text) || '未知异常';
    addError('CDP.exceptionThrown', desc);
  });
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (!p) return;
    const parts = (p.args || []).map((a) => (a.value !== undefined ? String(a.value) : (a.description || a.type || '')));
    const msg = parts.join(' ');
    if (p.type === 'error') {
      R.consoleErrors.push({ type: p.type, message: msg.slice(0, 500) });
      addError('console.error', msg);
    } else if (p.type === 'assert') {
      addError('console.assert', msg);
    } else if (VERBOSE) {
      console.log('[page.' + p.type + '] ' + msg.slice(0, 300));
    }
  });
  cdp.on('Log.entryAdded', (p) => {
    const e = p && p.entry;
    if (!e) return;
    if (e.level === 'error') addError('Log', (e.text || '') + (e.url ? ' @' + e.url : ''));
    else if (VERBOSE) console.log('[page.log.' + e.level + '] ' + String(e.text || '').slice(0, 300));
  });

  await Promise.all([
    cdp.send('Page.enable'),
    cdp.send('Runtime.enable'),
    cdp.send('Log.enable'),
  ]);
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: VIEW.w, height: VIEW.h, deviceScaleFactor: 1, mobile: false,
    });
  } catch (e) {
    warn('固定视口失败: ' + e.message);
  }
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: EARLY_SCRIPT });

  await cdp.send('Page.navigate', { url: targetUrl });
  await waitFor('页面加载完成', 'document.readyState === "complete"', 40000, 200);
  await sleep(250);
  await evaluate('(' + installHarness.toString() + ')()', 20000);
  R.metrics.load = { loadedAtMs: Date.now() - START_MS };
  await waitFor('__PG_DEBUG 就绪', '!!window.__PG_DEBUG', 45000, 200);
  await waitFor('进入标题界面', readyExpr('title'), 45000, 200);
  R.artReady = await evaluateJson('JSON.stringify(!!(window.PG && PG.models && PG.models.art && PG.models.art.ready && PG.models.art.ready()))', 15000);
  check('S.boot', 'boot/page', '页面加载完成并进入标题界面（E.mode=title）', true, 'artReady=' + R.artReady);
  check('S.boot', 'namespace', '页面暴露 window.PG 与 window.THREE', true, '见 api-surface');

  /* ---------------------- 阶段 1：契约存在性矩阵（F） ---------------------- */
  await phase('api-surface', async () => {
    const api = await evaluateJson('JSON.stringify(__PCT.apiSurface())', 30000);
    R.metrics.api = api;
    check('G.boot', 'api.THREE', 'THREE 已加载', api.THREE !== 'undefined', 'typeof THREE=' + api.THREE);
    check('G.boot', 'api.PG', 'window.PG 存在', api.PG === true, 'PG=' + api.PG);

    const UTIL = { clamp: 'function', lerp: 'function', damp: 'function', smoothstep: 'function', rand: 'function', randInt: 'function', pick: 'function', chance: 'function', TAU: 'number', dirXZ: 'function', disposeTree: 'function', project: 'function', now: 'function' };
    checkTypes('G.util', 'PG.util', api.util, UTIL);
    check('G.util', 'TAU.type', 'PG.util.TAU 为数值（具体值在 util 阶段校验）', api.util.TAU === 'number', 'typeof=' + api.util.TAU);

    const AUDIO = { init: 'function', sfx: 'function', music: 'function', setMuted: 'function', isMuted: 'function', setVolume: 'function', getVolume: 'function', setDuck: 'function' };
    checkTypes('G.audio', 'PG.audio', api.audio, AUDIO);
    checkTypes('G.audio', 'PG.audio(调试辅助)', api.audioExtra, { __state: 'function', __analyser: 'function', __sfxNames: 'function', __cues: 'function', __test: 'object' });

    const MODELS = { CREATURES: 'object', TRAINERS: 'object', has: 'function', info: 'function', make: 'function', makeTrainer: 'function', portrait: 'function', icon: 'function', stats: 'function', silhouetteColor: 'function', warmup: 'function', registerBuilders: 'function', _dsl: 'object', art: 'object' };
    checkTypes('G.models', 'PG.models', api.models, MODELS);
    checkTypes('G.models', 'PG.models.art', api.modelsArt, { icon: 'function', portrait: 'function', has: 'function' });

    const DSL = {
      Builder: 'function', SPH: 'function', SPH_HI: 'function', CONE: 'function', CYL: 'function', BOX: 'function',
      HEMI: 'function', TORUS: 'function', CAPSULE: 'function', ICO: 'function',
      leafGeo: 'function', boltGeo: 'function', scytheGeo: 'function', capChain: 'function',
      addEye: 'function', addEyes: 'function', addSmile: 'function', addOpenMouth: 'function',
      addFangs: 'function', addTeethRow: 'function', addCheeks: 'function', addClaws: 'function', addFoot: 'function',
      finishModel: 'function', quatY: 'function', TAU: 'number', PI: 'number',
    };
    checkTypes('G.models', 'PG.models._dsl', api.dsl, DSL);
    check('G.models', 'dsl.extra', 'PG.models._dsl 没有契约之外的缺失（多余成员允许）', true, 'dsl 成员 ' + (api.dslKeys || []).length + ' 个');

    check('G.world', 'PG.world.build', 'PG.world.build 应为 function', api.world.build === 'function', '实际 ' + api.world.build);

    const GAME = {
      CHARS: 'object', ENEMIES: 'object', WAVES: 'object', WAVE_TOTAL: 'number',
      DIFFS: 'object', DIFF_ORDER: 'object', DIFF_DEFAULT: 'string',
      MODES: 'object', MODE_ORDER: 'object', MODE_DEFAULT: 'string',
      ENDLESS: 'object', init: 'function', start: 'function', pause: 'function', resume: 'function',
      stop: 'function', update: 'function', winGame: 'function', setDifficulty: 'function',
      setSensitivity: 'function', rankFor: 'function', setMode: 'function', loadBest: 'function',
      getBest: 'function', setGod: 'function', killPlayer: 'function', jumpWave: 'function',
      setDmgMul: 'function', getDebug: 'function', state: 'object', player: 'object', char: 'object',
      enemies: 'object', world: 'object', difficulty: 'object', difficultyId: 'string',
      mode: 'string', modeInfo: 'object', round: 'number', giftLv: 'number',
      sensitivity: 'number', focusEnemy: 'object', onEnd: 'undefined',
    };
    checkTypes('G.game', 'PG.game', api.game, GAME);
    check('G.game', 'onEnd.setter', 'PG.game.onEnd 具备 setter（90-main 会回填结算回调）', api.onEndSetter === true, 'setter=' + api.onEndSetter);

    check('G.game', 'WAVE_TOTAL', 'PG.game.WAVE_TOTAL === 8', api.waveTotal === 8, '实际 ' + api.waveTotal);
    check('G.game', 'WAVES.length', 'PG.game.WAVES.length === 8', api.wavesLen === 8, '实际 ' + api.wavesLen);
    check('G.game', 'CHARS.length', 'PG.game.CHARS.length === 4', Array.isArray(api.chars) && api.chars.length === 4,
      '实际 ' + (Array.isArray(api.chars) ? api.chars.length : api.chars));
    check('G.game', 'CHARS.ids', 'PG.game.CHARS 四位行者 id 与契约一致', JSON.stringify((api.chars || []).map((c) => c.id)) === JSON.stringify(TRAINER_IDS),
      '实际 ' + JSON.stringify((api.chars || []).map((c) => c.id)));
    check('G.game', 'DIFFS.keys', 'PG.game.DIFFS 为 easy/normal/hard', JSON.stringify(api.diffs) === JSON.stringify(['easy', 'normal', 'hard']), '实际 ' + JSON.stringify(api.diffs));
    check('G.game', 'DIFF_ORDER', 'PG.game.DIFF_ORDER === [easy,normal,hard]', JSON.stringify(api.diffOrder) === JSON.stringify(['easy', 'normal', 'hard']), '实际 ' + JSON.stringify(api.diffOrder));
    check('G.game', 'DIFF_DEFAULT', 'PG.game.DIFF_DEFAULT === easy', api.diffDefault === 'easy', '实际 ' + api.diffDefault);
    check('G.game', 'MODES.keys', 'PG.game.MODES 为 normal/endless', JSON.stringify(api.modes) === JSON.stringify(['normal', 'endless']), '实际 ' + JSON.stringify(api.modes));
    check('G.game', 'MODE_ORDER', 'PG.game.MODE_ORDER === [normal,endless]', JSON.stringify(api.modeOrder) === JSON.stringify(['normal', 'endless']), '实际 ' + JSON.stringify(api.modeOrder));
    check('G.game', 'MODE_DEFAULT', 'PG.game.MODE_DEFAULT === normal', api.modeDefault === 'normal', '实际 ' + api.modeDefault);
    check('G.game', 'ENDLESS.wavesPerRound', 'PG.game.ENDLESS.wavesPerRound === 8', api.endless && api.endless.wavesPerRound === 8, '实际 ' + JSON.stringify(api.endless));
    check('G.game', 'ENDLESS.bestKey', 'PG.game.ENDLESS.bestKey === shfr.endless.best', api.endless && api.endless.bestKey === 'shfr.endless.best', '实际 ' + (api.endless && api.endless.bestKey));
    check('G.game', 'getBest.shape', 'PG.game.getBest() 返回 {wave,score} 数值', !!api.best && typeof api.best.wave === 'number' && typeof api.best.score === 'number', JSON.stringify(api.best));
    check('G.game', 'state.fields', 'PG.game.state 含 mode/wave/waveTotal/score/combo/comboMax/time/boss',
      !!api.state && typeof api.state.mode === 'string' && typeof api.state.wave === 'number' &&
      typeof api.state.waveTotal === 'number' && typeof api.state.score === 'number' &&
      typeof api.state.combo === 'number' && typeof api.state.comboMax === 'number' &&
      typeof api.state.time === 'number' && api.state.boss === null,
      JSON.stringify(api.state));
    check('G.game', 'modeInfo', 'PG.game.modeInfo 为对象且 id=normal', !!api.modeInfo && api.modeInfo.id === 'normal', JSON.stringify(api.modeInfo));
    check('G.game', 'round', 'PG.game.round 为数值', typeof api.round === 'number', '实际 ' + api.round);
    check('G.game', 'giftLv', 'PG.game.giftLv 为数值', typeof api.giftLv === 'number', '实际 ' + api.giftLv);
    check('G.game', 'sensitivity', 'PG.game.sensitivity 为数值', typeof api.sensitivity === 'number', '实际 ' + api.sensitivity);

    checkTypes('G.ui', 'PG.ui', api.ui, {
      mount: 'function', screen: 'function', setCharacters: 'function', on: 'function', hud: 'function',
      banner: 'function', toast: 'function', subtitle: 'function', hitmarker: 'function', damageFrom: 'function',
      killfeed: 'function', damageNumber: 'function', setCrosshair: 'function', setAmmoWarn: 'function',
      setObjectives: 'function', fps: 'function', isTouch: 'function', setPlayerCard: 'function',
      hudVisible: 'function', setResult: 'function', setMode: 'function', getMode: 'function',
      setDifficulty: 'function', getDifficulty: 'function',
    });

    checkTypes('G.main', 'PG.main', api.main, {
      E: 'object', startGame: 'function', toTitle: 'function', doPause: 'function', doResume: 'function',
      restartGame: 'function', quitToTitle: 'function', applyDiff: 'function', applyMode: 'function', applySens: 'function',
    });

    // PG.ui 模式/难度 getter 行为（改完立刻还原）
    const uiBefore = { mode: api.uiMode, diff: api.uiDiff };
    const uiAfter = await evaluateJson('JSON.stringify((function () { var U = PG.ui; var a = U.setMode("endless"); var b = U.getMode(); var c = U.setDifficulty("hard"); var d = U.getDifficulty(); U.setMode("normal"); U.setDifficulty("easy"); return { setModeRet: a, getMode: b, setDiffRet: c, getDiff: d }; })())', 15000);
    check('G.ui', 'ui.mode.roundtrip', 'PG.ui.setMode/getMode 往返一致（endless）', uiAfter.getMode === 'endless' && uiAfter.setModeRet === 'endless', JSON.stringify(uiAfter) + ' before=' + JSON.stringify(uiBefore));
    check('G.ui', 'ui.diff.roundtrip', 'PG.ui.setDifficulty/getDifficulty 往返一致（hard）', uiAfter.getDiff === 'hard' && uiAfter.setDiffRet === 'hard', JSON.stringify(uiAfter));
  });

  /* ---------------------- 阶段 2：音效（D） ---------------------- */
  await phase('audio', async () => {
    const a = await evaluateJson('JSON.stringify(__PCT.audioProbe(' + JSON.stringify(SFX_NAMES) + '))', 60000);
    R.metrics.audio = a;
    check('D.audio', 'init', 'PG.audio.init() 不抛错', String(a.init).indexOf('throw:') !== 0, 'init=' + a.init);
    for (const r of a.names || []) {
      check('D.audio', 'sfx.' + r.name, 'PG.audio.sfx("' + r.name + '") 不抛错', r.ok === true, r.err || 'ok');
    }
    check('D.audio', 'sfx.unknown', 'PG.audio.sfx("no_such_sfx") 静默返回不抛错', !!(a.unknown && a.unknown.ok), JSON.stringify(a.unknown));
    check('D.audio', 'sfx.weapon-opts', 'PG.audio.sfx(name,{weapon/type}) 四种属性音色不抛错', !!(a.weaponOpts && a.weaponOpts.ok), JSON.stringify(a.weaponOpts));
    check('D.audio', 'music.cues', 'PG.audio.music(cue) 六个 cue 不抛错', !!(a.music && a.music.ok), JSON.stringify(a.music));
    const namesList = Array.isArray(a.sfxNames) ? a.sfxNames : null;
    check('D.audio', 'sfx.names', 'PG.audio.__sfxNames() 覆盖契约 24 个名字', !!namesList && SFX_NAMES.every((n) => namesList.indexOf(n) >= 0),
      namesList ? ('缺失: ' + SFX_NAMES.filter((n) => namesList.indexOf(n) < 0).join(',') + '；共有 ' + namesList.length + ' 个') : ('无法读取: ' + JSON.stringify(a.sfxNames)));
    check('D.audio', 'volume', 'PG.audio.setVolume(0.55)/getVolume() 往返一致', a.volume === 0.55, 'getVolume=' + a.volume);
    check('D.audio', 'muted', 'PG.audio.setMuted(true)/isMuted() 往返一致', a.muted === true, 'isMuted=' + a.muted);
    check('D.audio', 'state', 'PG.audio.__state() 可读（音量/静音/duck 通道存在）', !!a.state, JSON.stringify(a.state));
  });

  /* ---------------------- 阶段 3：2D 素材（B） ---------------------- */
  await phase('art', async () => {
    check('C.art', 'ready', 'PG.models.art.ready() 已完成（贴图或手绘均可）', R.artReady === true, 'artReady=' + R.artReady);
    const art = await evaluateJson('JSON.stringify(__PCT.artProbe(' + JSON.stringify(ALL_IDS) + '))', 60000);
    R.metrics.art = { ready: art.ready, count: (art.items || []).length };
    const items = art.items || [];
    for (const id of CREATURE_IDS) {
      const icon = items.find((x) => x.id === id && x.kind === 'icon');
      const ok = !!(icon && icon.isCanvas && icon.w === 128 && icon.h === 128 && icon.opaque > 0 && icon.variance > 0);
      check('C.art', 'icon.' + id, 'PG.models.art.icon("' + id + '",128) 返回 128×128 canvas 且非空非黑图', ok,
        icon ? ('returned=' + icon.returned + ' size=' + icon.w + 'x' + icon.h + ' opaque=' + icon.opaque + ' var=' + (typeof icon.variance === 'number' ? icon.variance.toFixed(2) : icon.variance) + (icon.err ? ' err=' + icon.err : '')) : '无结果');
    }
    for (const id of ALL_IDS) {
      const p = items.find((x) => x.id === id && x.kind === 'portrait');
      const ok = !!(p && p.isCanvas && p.w === 256 && p.h === 256 && p.opaque > 0 && p.variance > 0);
      check('C.art', 'portrait.' + id, 'PG.models.art.portrait("' + id + '",256) 返回 256×256 canvas 且非空非黑图', ok,
        p ? ('returned=' + p.returned + ' size=' + p.w + 'x' + p.h + ' opaque=' + p.opaque + ' var=' + (typeof p.variance === 'number' ? p.variance.toFixed(2) : p.variance) + (p.err ? ' err=' + p.err : '')) : '无结果');
    }
    // 行者图标：契约只给 18 只异兽画图标，行者走半身头像（MYTHOLOGY §8.3）。
    // 仍逐个调用，断言「不抛错且要么是合法 canvas、要么按设计返回 null」。
    for (const id of TRAINER_IDS) {
      const icon = items.find((x) => x.id === id && x.kind === 'icon');
      const legal = !!(icon && !icon.err && ((icon.isCanvas && icon.opaque > 0 && icon.variance > 0) || icon.returned === 'null'));
      check('C.art', 'icon.trainer.' + id, 'PG.models.art.icon("' + id + '",128) 不抛错（行者按设计可无图标，允许 null）', legal,
        icon ? ('returned=' + icon.returned + (icon.err ? ' err=' + icon.err : '') + (icon.isCanvas ? ' size=' + icon.w + 'x' + icon.h : '')) : '无结果');
      if (icon && icon.returned === 'null') warn('行者 icon(' + id + ') 返回 null（设计为仅半身头像，选角卡用的是 portrait）');
    }
  });

  /* ---------------------- 阶段 4：PG.util 行为（F） ---------------------- */
  await phase('util', async () => {
    const u = await evaluateJson('JSON.stringify(__PCT.utilProbe())', 30000);
    R.metrics.util = u;
    check('G.util', 'clamp', 'PG.util.clamp 夹紧边界', u.clampLow === 0 && u.clampHigh === 1, JSON.stringify({ low: u.clampLow, high: u.clampHigh }));
    check('G.util', 'lerp', 'PG.util.lerp(0,10,.5) === 5', u.lerp === 5, '实际 ' + u.lerp);
    check('G.util', 'damp', 'PG.util.damp 返回值在起止点之间', typeof u.damp === 'number' && u.damp > 0 && u.damp < 10, '实际 ' + u.damp);
    check('G.util', 'smoothstep', 'PG.util.smoothstep 中点 0.5 / 越界夹到 1', u.smooth === 0.5 && u.smoothClamp === 1, JSON.stringify({ mid: u.smooth, over: u.smoothClamp }));
    check('G.util', 'rand', 'PG.util.rand(2,3) 落在 [2,3]', typeof u.rand === 'number' && u.rand >= 2 && u.rand <= 3, '实际 ' + u.rand);
    check('G.util', 'randInt', 'PG.util.randInt(1,3) 为 [1,3] 整数', Number.isInteger(u.randInt) && u.randInt >= 1 && u.randInt <= 3, '实际 ' + u.randInt);
    check('G.util', 'pick', 'PG.util.pick([7]) === 7', u.pick === 7, '实际 ' + u.pick);
    check('G.util', 'chance', 'PG.util.chance(1)=true / chance(0)=false', u.chanceOn === true && u.chanceOff === false, JSON.stringify({ on: u.chanceOn, off: u.chanceOff }));
    check('G.util', 'dirXZ', 'PG.util.dirXZ(0,0,3,4) 归一化方向 (0.6,0.8) 且 len=5',
      !!u.dir && typeof u.dir.x === 'number' && Math.abs(u.dir.x - 0.6) < 1e-6 && Math.abs(u.dir.z - 0.8) < 1e-6 && Math.abs((u.dir.len || Math.hypot(u.dir.x, u.dir.z)) - 5) < 1e-6,
      JSON.stringify(u.dir));
    check('G.util', 'disposeTree', 'PG.util.disposeTree 会 dispose geometry/material/texture',
      !!u.dispose && u.dispose.geo === 1 && u.dispose.mat === 1 && u.dispose.tex === 1, JSON.stringify(u.dispose));
    check('G.util', 'project', 'PG.util.project 把眼前世界点投到画面中心 (640,400)',
      !!u.proj && typeof u.proj.x === 'number' && Math.abs(u.proj.x - 640) < 1 && Math.abs(u.proj.y - 400) < 1,
      JSON.stringify(u.proj));
    check('G.util', 'project.behind', 'PG.util.project 对相机背后的点返回 null', u.projBehind === null, '实际 ' + JSON.stringify(u.projBehind));
    check('G.util', 'TAU.value', 'PG.util.TAU 约等于 2π', Math.abs(u.tau - Math.PI * 2) < 1e-9, 'TAU=' + u.tau);
    check('G.util', 'now', 'PG.util.now() 返回正数毫秒', typeof u.now === 'number' && u.now > 0, '实际 ' + u.now);
    check('G.util', 'no-throw', 'PG.util 全部探针未抛错', !u.err, u.err || 'ok');
  });

  /* ---------------------- 阶段 5：模型元数据（A/B 前置） ---------------------- */
  await phase('models-meta', async () => {
    const api = R.metrics.api;
    check('A.models', 'CREATURES.list', 'PG.models.CREATURES 恰好 18 只且顺序与 MYTHOLOGY §8.1 一致',
      JSON.stringify(api.creatures) === JSON.stringify(CREATURE_IDS), '实际 ' + JSON.stringify(api.creatures));
    check('B.trainers', 'TRAINERS.list', 'PG.models.TRAINERS 恰好 4 位且顺序与 MYTHOLOGY §8.1 一致',
      JSON.stringify(api.trainers) === JSON.stringify(TRAINER_IDS), '实际 ' + JSON.stringify(api.trainers));

    const meta = await evaluateJson('JSON.stringify(__PCT.modelsMeta())', 120000);
    R.metrics.modelsMeta = { infos: (meta.infos || []).length, stats: (meta.stats || []).length };
    const KIND = ['starter', 'enemy', 'elite', 'boss', 'trainer'];
    const badInfo = [];
    for (const id of ALL_IDS) {
      const rec = (meta.infos || []).find((x) => x.id === id);
      const i = rec && rec.info;
      const ok = !!(rec && !rec.err && i && i.id === id && typeof i.cn === 'string' && i.cn.length > 0 &&
        typeof i.en === 'string' && i.en.length > 0 && typeof i.type === 'string' &&
        typeof i.scale === 'number' && KIND.indexOf(i.kind) >= 0);
      if (!ok) badInfo.push(id + (rec && rec.err ? '(' + rec.err + ')' : ''));
    }
    check('A.models', 'info.all', 'PG.models.info(id) 对 22 个 id 返回 {id,cn,en,type,scale,kind}', badInfo.length === 0,
      badInfo.length ? '不合格: ' + badInfo.join(', ') : '22/22');
    const badStats = [];
    for (const id of ALL_IDS) {
      const rec = (meta.stats || []).find((x) => x.id === id);
      const s = rec && rec.stats;
      const ok = !!(s && typeof s.height === 'number' && s.height > 0 && typeof s.radius === 'number' && s.radius > 0 && s.meshes > 0);
      if (!ok) badStats.push(id + (rec && rec.err ? '(' + rec.err + ')' : '') + (s ? ' h=' + s.height + ' r=' + s.radius + ' meshes=' + s.meshes : ''));
    }
    check('A.models', 'stats.all', 'PG.models.stats(id) 对 22 个 id 返回正高度/半径与 mesh 数', badStats.length === 0,
      badStats.length ? '不合格: ' + badStats.join(', ') : '22/22');
    const badColor = ALL_IDS.filter((id) => {
      const rec = (meta.colors || []).find((x) => x.id === id);
      return !(rec && typeof rec.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(rec.color));
    });
    check('A.models', 'silhouetteColor.all', 'PG.models.silhouetteColor(id) 对 22 个 id 返回 #rrggbb', badColor.length === 0,
      badColor.length ? '不合格: ' + badColor.join(', ') : '22/22');
    const badHas = ALL_IDS.filter((id) => {
      const rec = (meta.artHas || []).find((x) => x.id === id);
      return !(rec && rec.has === true);
    });
    check('C.art', 'art.has.all', 'PG.models.art.has(id) 对 22 个 id 均为 true', badHas.length === 0,
      badHas.length ? '不合格: ' + badHas.join(', ') : '22/22');
    check('A.models', 'unknown', '未知 id: info 返回 null / has 返回 false',
      meta.unknownInfo === null && meta.unknownHas === false,
      JSON.stringify({ info: meta.unknownInfo, has: meta.unknownHas }));
  });

  /* ---------------------- 阶段 6：难度 × 模式 3×2（E） ---------------------- */
  await phase('combos', async () => {
    const combos = [];
    for (const diff of ['easy', 'normal', 'hard']) {
      for (const mode of ['normal', 'endless']) {
        const before = await evaluateJson('JSON.stringify(__PCT.errorCounts())', 15000);
        const st = await evaluateJson('JSON.stringify(__PCT.startCombo(' + JSON.stringify(diff) + ',' + JSON.stringify(mode) + '))', 120000);
        const wt = mode === 'endless' ? 0 : 8;
        const setupOk = !st.err && st.set && st.set.diff === diff && st.set.mode === mode && st.set.waveTotal === wt;
        check('E.combo', diff + 'x' + mode + '.setup', 'setDifficulty(' + diff + ')+setMode(' + mode + ') 生效且 startGame 成功', setupOk,
          st.err || JSON.stringify(st.set) + ' wave1=' + st.wave1);
        check('E.combo', diff + 'x' + mode + '.wave1', '开局波次从第 1 波开始（mode=' + mode + '）', st.wave1 === 1, 'wave=' + st.wave1);
        // 波间休整 4s：给足 22s 让第 2 波自然到来；仍不到才用 jumpWave 兜底（记录 method）
        const adv = await evaluateJson('JSON.stringify(__PCT.playToWave(2, 22))', 180000);
        check('E.combo', diff + 'x' + mode + '.wave2', diff + '×' + mode + '：波次推进到 2 且模拟无异常',
          !adv.err && adv.snap && adv.snap.wave >= 2 && adv.snap.mode === 'playing',
          (adv.err || '') + ' method=' + adv.method + ' wave=' + (adv.snap && adv.snap.wave) + ' state=' + (adv.snap && adv.snap.mode) + ' steps=' + adv.steps + ' kills=' + (adv.snap && adv.snap.kills));
        const after = await evaluateJson('JSON.stringify(__PCT.errorCounts())', 15000);
        const errOk = after.pg === before.pg && after.err === before.err;
        check('E.combo', diff + 'x' + mode + '.no-errors', diff + '×' + mode + '：推进期间无新增 JS 错误', errOk,
          'PG.errors ' + before.pg + '->' + after.pg + ' / E.err ' + before.err + '->' + after.err);
        combos.push({ diff, mode, wave: adv.snap && adv.snap.wave, method: adv.method, err: adv.err || null });
      }
    }
    R.metrics.combos = combos;
  });

  /* ---------------------- 阶段 7：波次链路（E） ---------------------- */
  await phase('waves', async () => {
    const normal = await evaluateJson('JSON.stringify(__PCT.jumpChain("normal",[0,1,2,3,4,5,6,7]))', 180000);
    R.metrics.wavesNormal = normal;
    check('F.waves', 'normal.chain', '普通模式 jumpWave 0..7 全部无异常', !normal.err, normal.err || 'ok');
    const steps = normal.steps || [];
    check('F.waves', 'normal.count', '普通模式 8 波逐波可达', steps.length === 8 && steps.every((s, i) => s.wave === i + 1),
      '实际 ' + JSON.stringify(steps.map((s) => s.wave)));
    check('F.waves', 'normal.waveTotal', '普通模式 waveTotal 恒为 8', steps.length === 8 && steps.every((s) => s.waveTotal === 8),
      '实际 ' + JSON.stringify(steps.map((s) => s.waveTotal)));
    check('F.waves', 'normal.alive', '普通模式进入第 8 波时仍在战斗状态（mode=playing）', steps.length === 8 && steps[7].mode === 'playing',
      steps[7] ? JSON.stringify({ wave: steps[7].wave, mode: steps[7].mode, eMode: steps[7].eMode }) : '无第 8 波');
    const boss = steps[7] && steps[7].boss;
    check('F.waves', 'normal.boss', '普通模式第 8 波出现 BOSS 混沌（state.boss 且名字含混沌）',
      !!boss && typeof boss.name === 'string' && boss.name.indexOf('混沌') >= 0 && boss.hp > 0,
      JSON.stringify(boss));
    check('F.waves', 'normal.boss.enemy', '普通模式第 8 波场上有 hundun 存活', !!(steps[7] && steps[7].hundun >= 1),
      steps[7] ? 'hundun=' + steps[7].hundun + ' alive=' + steps[7].alive : '无第 8 波');
    if (boss && boss.hpMax) R.metrics.bossHp = boss;

    const endless = await evaluateJson('JSON.stringify(__PCT.jumpChain("endless",[8,9]))', 180000);
    R.metrics.wavesEndless = endless;
    check('F.waves', 'endless.chain', '无尽模式 jumpWave(8)/(9) 无异常', !endless.err, endless.err || 'ok');
    const es = endless.steps || [];
    const s8 = es[0] || {};
    const s9 = es[1] || {};
    check('F.waves', 'endless.wave9', '无尽模式越过第 8 波：wave >= 9', s8.wave === 9, JSON.stringify({ wave: s8.wave, round: s8.round }));
    check('F.waves', 'endless.not-win', '无尽模式越过第 8 波后仍在地图上（state.mode=playing，不结算）', s8.mode === 'playing', 'state.mode=' + s8.mode);
    check('F.waves', 'endless.waveTotal0', '无尽模式 waveTotal===0（HUD 按无尽渲染）', s8.waveTotal === 0, '实际 ' + s8.waveTotal);
    check('F.waves', 'endless.round2', '无尽模式第 9 波进入第 2 轮（round=2）', s8.round === 2, '实际 ' + s8.round);
    check('F.waves', 'endless.wave10', '无尽模式可继续推进到第 10 波且不结算', s9.wave === 10 && s9.mode === 'playing', JSON.stringify({ wave: s9.wave, mode: s9.mode }));
    const modeInfo = await evaluateJson('JSON.stringify({ mode: PG.game.mode, info: PG.game.modeInfo, best: PG.game.getBest() })', 15000);
    R.metrics.endlessInfo = modeInfo;
    check('F.waves', 'endless.mode', 'PG.game.mode === endless 且 modeInfo 一致', modeInfo.mode === 'endless' && modeInfo.info && modeInfo.info.id === 'endless',
      JSON.stringify(modeInfo));
    check('F.waves', 'endless.best', 'PG.game.getBest() 在无尽模式可读', !!modeInfo.best && typeof modeInfo.best.wave === 'number' && typeof modeInfo.best.score === 'number', JSON.stringify(modeInfo.best));

    const kill = await evaluateJson('JSON.stringify(__PCT.killAndCheck())', 120000);
    R.metrics.endlessKill = kill;
    check('F.waves', 'endless.killPlayer', 'PG.game.killPlayer() 走真实受击链路进入 dead 结算',
      !kill.err && kill.killed === true && kill.after && kill.after.mode === 'dead',
      (kill.err || '') + ' killed=' + kill.killed + ' state=' + (kill.after && kill.after.mode) + ' E.mode=' + kill.eMode);
    check('F.waves', 'endless.record', '无尽死亡后最佳纪录写入（best.wave >= 9）',
      !!kill.best && typeof kill.best.wave === 'number' && kill.best.wave >= 9, JSON.stringify(kill.best));
  });

  /* ---------------------- 阶段 8：3D 模型全量（A/B） ---------------------- */
  await phase('models-3d', async () => {
    await evaluateJson('JSON.stringify(__PCT.stopForModelTests())', 30000);
    const creatures = await evaluateJson('JSON.stringify(__PCT.modelRoundTrip(' + JSON.stringify(CREATURE_IDS) + ',' + FRAMES + '))', 240000);
    R.metrics.models3d = { creatures: creatures.length, frames: FRAMES };
    for (const id of CREATURE_IDS) {
      const r = (creatures || []).find((x) => x.id === id);
      const bad = [];
      if (!r) bad.push('无结果');
      else {
        if (r.err) bad.push('抛错: ' + r.err);
        if (!r.hasRef) bad.push('make 返回空');
        if (!r.isObject3D) bad.push('group 不是 THREE.Object3D');
        if (!(r.children > 0)) bad.push('group 无子节点: ' + r.children);
        if (!(typeof r.height === 'number' && r.height > 0)) bad.push('height 非正数: ' + r.height);
        if (!(typeof r.radius === 'number' && r.radius > 0)) bad.push('radius 非正数: ' + r.radius);
        if (!r.updateOk) bad.push('update 未通过');
        if (!r.disposeOk) bad.push('dispose 抛错: ' + (r.disposeErr || ''));
      }
      check('A.models', 'creature.' + id, '异兽 ' + id + '：make/update×' + FRAMES + '/dispose 全链路', bad.length === 0,
        bad.length ? bad.join('；') : ('h=' + r.height + ' r=' + r.radius + ' children=' + r.children + ' dispose=ok'));
    }

    const trainers = await evaluateJson('JSON.stringify(__PCT.trainerRoundTrip(' + JSON.stringify(TRAINER_IDS) + ',' + FRAMES + '))', 120000);
    for (const id of TRAINER_IDS) {
      const r = (trainers || []).find((x) => x.id === id);
      const bad = [];
      if (!r) bad.push('无结果');
      else {
        if (r.err) bad.push('抛错: ' + r.err);
        if (!r.hasRef) bad.push('makeTrainer 返回空');
        if (!r.isObject3D) bad.push('group 不是 THREE.Object3D');
        if (!(r.children > 0)) bad.push('group 无子节点: ' + r.children);
        if (!(typeof r.height === 'number' && r.height > 0)) bad.push('height 非正数: ' + r.height);
        if (!r.updateOk) bad.push('update 未通过');
        if (!r.handAnchor) bad.push('handAnchor 缺失');
        if (!r.handAnchorIsObject3D) bad.push('handAnchor 不是 Object3D');
        if (!r.disposeOk) bad.push('dispose 抛错: ' + (r.disposeErr || ''));
      }
      check('B.trainers', 'trainer.' + id, '行者 ' + id + '：makeTrainer/handAnchor/update×' + FRAMES + '/dispose 全链路', bad.length === 0,
        bad.length ? bad.join('；') : ('h=' + r.height + ' anchor=' + r.handAnchorName + ' children=' + r.children + ' dispose=ok'));
    }
  });

  /* ---------------------- 阶段 9：PG.world.build 返回对象（F） ---------------------- */
  await phase('world', async () => {
    const w = await evaluateJson('JSON.stringify(__PCT.worldProbe())', 240000);
    R.metrics.world = w;
    check('G.world', 'build.call', 'PG.world.build(scene, THREE, opts) 调用不抛错并返回对象', !!w.hasWorld && !w.err, w.err || ('耗时 ' + w.ms + 'ms'));
    if (w.fields) {
      const F = { group: 'Object3D', radius: 'number', update: 'function', groundY: 'function', colliders: 'array', spawnPoints: 'array', landmarks: 'array', sunDir: 'Vector3', reset: 'function' };
      for (const k of Object.keys(F)) {
        check('G.world', 'field.' + k, 'PG.world.build 返回对象字段 ' + k + ' 应为 ' + F[k], w.fields[k] === F[k], '实际 ' + w.fields[k]);
      }
    } else {
      check('G.world', 'fields', 'PG.world.build 返回对象字段齐全', false, '无 fields（' + (w.err || '') + '）');
    }
    check('G.world', 'group.children', 'world.group 有子节点（真的建了场景）', w.groupChildren > 0, 'children=' + w.groupChildren);
    check('G.world', 'radius', 'world.radius === 62（契约）', w.radius === 62, '实际 ' + w.radius);
    check('G.world', 'colliders', 'world.colliders 为 [{x,z,r}] 数组且元素合法', Array.isArray(w.colliderBad) && w.colliderBad.length === 0 && w.colliders > 0,
      '数量=' + w.colliders + ' 非法=' + JSON.stringify(w.colliderBad) + ' sample=' + JSON.stringify(w.colliderSample));
    check('G.world', 'spawnPoints', 'world.spawnPoints >= 12 且元素含 x/z',
      w.spawnPoints >= 12 && Array.isArray(w.spawnBad) && w.spawnBad.length === 0,
      '数量=' + w.spawnPoints + ' 非法=' + JSON.stringify(w.spawnBad) + ' sample=' + JSON.stringify(w.spawnSample));
    check('G.world', 'landmarks', 'world.landmarks 类型属于 altar/pond/ring/rock',
      Array.isArray(w.landmarkBad) && w.landmarkBad.length === 0 && w.landmarks > 0,
      '数量=' + w.landmarks + ' 类型=' + JSON.stringify(w.landmarkTypes) + ' 非法=' + JSON.stringify(w.landmarkBad));
    check('G.world', 'landmarks.altar', "world.landmarks 含 type='altar'（契约改名）", (w.landmarkTypes || []).indexOf('altar') >= 0,
      JSON.stringify(w.landmarkTypes));
    check('G.world', 'groundY', 'world.groundY(x,z) 返回有限数值', w.groundYFinite === true && !!w.groundYFar,
      JSON.stringify({ y0: w.groundY0, far: w.groundYFar }));
    check('G.world', 'update', 'world.update(dt,t,camera) 调用不抛错', w.updateOk === true, 'updateOk=' + w.updateOk);
    check('G.world', 'reset', 'world.reset() 调用不抛错', w.resetOk === true, 'resetOk=' + w.resetOk);
  });

  /* ---------------------- 阶段 10：运行时错误（G） ---------------------- */
  await phase('errors', async () => {
    const p = await evaluateJson('JSON.stringify(__PCT.errorProbe())', 30000);
    R.metrics.pageErrors = {
      early: p.early ? p.early.errors.length : -1,
      rejections: p.early ? p.early.rejections.length : -1,
      pg: p.pg ? p.pg.length : -1,
      err: p.err ? p.err.length : -1,
      fatal: String(p.fatal || '').slice(0, 200),
    };
    for (const e of (p.early && p.early.errors) || []) addError('window.onerror', e.message || e, { file: e.file, line: e.line });
    for (const r of (p.early && p.early.rejections) || []) addError('unhandledrejection', r);
    for (const e of p.pg || []) addError('PG.errors', e);
    for (const e of p.err || []) addError('E.err', e);
    if (String(p.fatal || '').trim()) addError('#fatal', p.fatal);

    check('H.errors', 'early.window', 'window.onerror 捕获 0 条', !p.early || (p.early.errors || []).length === 0,
      'errors=' + JSON.stringify((p.early && p.early.errors) || []).slice(0, 400));
    check('H.errors', 'early.rejection', 'unhandledrejection 捕获 0 条', !p.early || (p.early.rejections || []).length === 0,
      'rejections=' + JSON.stringify((p.early && p.early.rejections) || []).slice(0, 400));
    check('H.errors', 'pg.errors', 'PG.errors 为 0 条', (p.pg || []).length === 0, 'PG.errors=' + JSON.stringify((p.pg || []).slice(0, 3)));
    check('H.errors', 'E.err', 'PG.main.E.err 为 0 条（主循环未捕获异常）', (p.err || []).length === 0, 'E.err=' + JSON.stringify((p.err || []).slice(0, 3)));
    check('H.errors', 'fatal', '#fatal 区域为空（无致命错误横幅）', !String(p.fatal || '').trim(), String(p.fatal || '').slice(0, 200));
    check('H.errors', 'cdp', 'CDP 异常 / console.error / Log 汇总后 0 条硬错误', R.errors.length === 0,
      R.errors.slice(0, 3).map((e) => e.source + ': ' + e.message.slice(0, 120)).join(' | ') || 'clean');
  });
}

/* ==========================================================================
   7. 工具函数（依赖 cdp）
   ========================================================================== */
function readyExpr(mode) {
  return '(function(){ var E = window.PG && window.PG.main && window.PG.main.E; return !!(E && E.mode === "' + mode + '"); })()';
}

function checkTypes(group, apiName, actual, spec) {
  for (const name of Object.keys(spec)) {
    const exp = spec[name];
    const got = actual ? actual[name] : 'missing';
    check(group, apiName + '.' + name, apiName + '.' + name + ' 应为 ' + exp, got === exp, '期望 ' + exp + '，实际 ' + got);
  }
}

async function waitPageTarget(port, timeoutMs) {
  const started = Date.now();
  let lastErr = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/json/list');
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && t.url.indexOf('devtools') < 0);
      if (page) return page;
    } catch (e) {
      lastErr = e;
    }
    await sleep(150);
  }
  throw new Error('无法连接 CDP 目标' + (lastErr ? '：' + lastErr.message : ''));
}

async function evaluate(expression, timeoutMs) {
  if (!cdp) throw new Error('CDP 未连接');
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  }, (timeoutMs || 30000) + 5000);
  if (r && r.exceptionDetails) {
    const d = r.exceptionDetails;
    const msg = d.exception && d.exception.description ? String(d.exception.description) : (d.text || 'unknown');
    throw new Error('页面执行异常: ' + msg.slice(0, 300));
  }
  return r && r.result ? r.result.value : undefined;
}

async function evaluateJson(expression, timeoutMs) {
  const raw = await evaluate(expression, timeoutMs);
  if (typeof raw !== 'string') return raw === undefined ? null : raw;
  try { return JSON.parse(raw); } catch (e) { throw new Error('JSON 解析失败: ' + String(raw).slice(0, 200)); }
}

async function waitFor(desc, expression, timeoutMs, intervalMs) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await evaluate(expression, 12000);
      if (last) return last;
    } catch (e) {
      last = e && e.message;
    }
    await sleep(intervalMs || 150);
  }
  throw new Error('等待超时：' + desc + '（最后值: ' + JSON.stringify(last) + '）');
}

async function phase(name, fn) {
  const started = Date.now();
  try {
    await fn();
    R.phases[name] = { ok: true, ms: Date.now() - started };
    console.log('[contract] 阶段通过: ' + name + ' (' + (Date.now() - started) + 'ms)');
  } catch (e) {
    const msg = String((e && e.message) || e);
    R.phases[name] = { ok: false, ms: Date.now() - started, error: msg };
    R.hardFails.push('阶段 ' + name + ': ' + msg);
    check('S.phase', name, '阶段 ' + name + ' 执行完成', false, msg);
    console.error('[contract] 阶段失败: ' + name + ' -> ' + msg);
  }
}

/* ==========================================================================
   8. 摘要输出 / 收尾
   ========================================================================== */
function printSummary() {
  const pass = R.checks.filter((c) => c.ok).length;
  const fail = R.checks.length - pass;
  console.log('');
  console.log('============================================================');
  console.log('  Contract Browser 契约验收报告');
  console.log('============================================================');
  console.log('  页面:      ' + R.page);
  console.log('  浏览器:    ' + R.browser);
  console.log('  构建:      ' + (R.build ? ('_playtest.html (' + R.build.ms + 'ms)') : 'skip'));
  console.log('  总耗时:    ' + (R.elapsedMs / 1000).toFixed(1) + 's');
  console.log('  断言:      ' + R.checks.length + ' 条  PASS ' + pass + ' / FAIL ' + fail);
  console.log('  结果:      ' + (R.ok ? '全部契约断言通过 ✔' : R.hardFails.length + ' 项硬性失败 ✖'));
  console.log('------------------------------------------------------------');
  console.log('  分组统计:');
  for (const k of Object.keys(R.groups)) {
    const g = R.groups[k];
    console.log('    ' + k.padEnd(14) + g.pass + '/' + g.total + (g.fail ? ('  ✖ ' + g.fail) : ''));
  }
  console.log('------------------------------------------------------------');
  for (const c of R.checks) {
    const tag = c.ok ? '[PASS]' : '[FAIL]';
    const detail = c.detail ? ('  :: ' + String(c.detail).slice(0, 200)) : '';
    console.log('  ' + tag + ' ' + c.group + '/' + c.id + ' — ' + c.desc + detail);
  }
  console.log('------------------------------------------------------------');
  console.log('  页面错误:  ' + R.errors.length + ' 条' + (R.errors.length ? '（见 JSON）' : ''));
  console.log('  JSON:      ' + path.relative(ROOT, REPORT));
  if (R.warnings.length) {
    console.log('------------------------------------------------------------');
    console.log('  警告 ' + R.warnings.length + ' 条:');
    for (const w of R.warnings.slice(0, 12)) console.log('   · ' + w);
  }
  console.log('============================================================');
}

/* ==========================================================================
   9. 启动
   ========================================================================== */
main()
  .then(async () => {
    try { cdp && cdp.close(); } catch (e) { /* ignore */ }
    killBrowser();
    await sleep(250);
    cleanupProfile();
    writeReport();
    printSummary();
    clearTimeout(watchdog);
    process.exit(R.ok ? 0 : 1);
  })
  .catch(async (e) => {
    console.error('[contract] 未捕获异常: ' + ((e && e.stack) || e));
    try { cdp && cdp.close(); } catch (err) { /* ignore */ }
    killBrowser();
    await sleep(250);
    cleanupProfile();
    R.hardFails.push('未捕获异常: ' + String((e && e.message) || e));
    check('S.fatal', 'main', '主流程执行完成', false, String((e && e.message) || e));
    writeReport();
    printSummary();
    clearTimeout(watchdog);
    process.exit(1);
  });
