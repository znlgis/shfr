/* tests/lib/cdp.mjs —— 最小 CDP 驱动（Node 22+，零第三方依赖）
   ---------------------------------------------------------------------------
   从 tests/playtest.mjs 里抽出来的那部分能力，给「产物级黑盒验收」复用：
     · findBrowser()   找 Edge/Chrome
     · launchBrowser() 起一个独立的 headless 实例（独立 profile、随机端口）
     · CDP             WebSocket 上的 send/on 封装
     · evaluate()      在页面里求值（returnByValue + awaitPromise）
     · waitFor()       轮询直到表达式为真

   为什么抽这一层：playtest.mjs 验收的是「源码 dev 构建」，而单文件交付物
   走的是另一条链路（base64 解压 + 动态注入），必须单独黑盒验一次。抽出来
   避免两个脚本各写一份连接逻辑各自漂移。
   --------------------------------------------------------------------------- */
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';

export function findBrowser() {
  const envPaths = [process.env.EDGE_PATH, process.env.CHROME_PATH].filter(Boolean);
  const candidates = envPaths.concat([
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ]);
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch (e) { /* 忽略无权访问的路径 */ }
  }
  return null;
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export class CDP {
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
    this.ws.addEventListener('message', (ev) => this._onMessage(ev));
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error('CDP 连接已关闭'));
      this.pending.clear();
    });
  }
  _onMessage(ev) {
    let msg = null;
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch (e) { return; }
    if (msg.id) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || 'CDP 调用失败'));
      else p.resolve(msg.result);
      return;
    }
    const arr = this.listeners.get(msg.method);
    if (arr) for (const fn of arr.slice()) { try { fn(msg.params); } catch (e) { /* 监听器异常不影响连接 */ } }
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params, timeoutMs) {
    if (this.closed) return Promise.reject(new Error('CDP 连接已关闭'));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP 超时: ' + method));
      }, timeoutMs || 30000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  close() { try { this.ws.close(); } catch (e) { /* 已关闭 */ } }
}

export async function waitPageTarget(port, timeoutMs) {
  const started = Date.now();
  let lastErr = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/json/list');
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && t.url.indexOf('devtools') < 0);
      if (page) return page;
    } catch (e) { lastErr = e; }
    await sleep(150);
  }
  throw new Error('无法连接 CDP 目标' + (lastErr ? '：' + lastErr.message : ''));
}

/**
 * 起一个 headless 浏览器并连上第一个空白页。
 * 返回 { cdp, child, profileDir, port, close() }，调用方负责 close()。
 */
export async function launchBrowser(opts) {
  const o = opts || {};
  const browser = o.browser || findBrowser();
  if (!browser) throw new Error('找不到 Edge/Chrome，可设置环境变量 EDGE_PATH');
  const port = await freePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-cdp-'));
  const view = o.view || { w: 1280, h: 800 };
  const args = [
    '--headless=new',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profileDir,
    '--window-size=' + view.w + ',' + view.h,
    '--force-device-scale-factor=1',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--hide-scrollbars',
    // CI 的 Linux 容器 /dev/shm 往往只有 64MB，Chrome 会整页崩掉；这两个开关
    // 在 Windows 上同样安全，所以不加平台判断，避免只在 CI 上分叉。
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
    'about:blank',
  ];
  const child = spawn(browser, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stderr.on('data', () => { /* 吞掉浏览器日志，避免管道堵塞 */ });
  const pageTarget = await waitPageTarget(port, 20000);
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.opened;
  return {
    cdp,
    child,
    profileDir,
    port,
    async close() {
      try { cdp.close(); } catch (e) { /* 忽略 */ }
      try { child.kill(); } catch (e) { /* 忽略 */ }
      await sleep(200);
      try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { /* Windows 上可能被占用 */ }
    },
  };
}

export async function evaluate(cdp, expression, timeoutMs) {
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

export async function waitFor(cdp, desc, expression, timeoutMs, intervalMs) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const v = await evaluate(cdp, expression, 15000);
      if (v) return v;
      last = v;
    } catch (e) { last = e && e.message; }
    await sleep(intervalMs || 150);
  }
  throw new Error('等待超时：' + desc + '（最后值: ' + JSON.stringify(last) + '）');
}
