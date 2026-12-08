#!/usr/bin/env node
/**
 * tests/artifact.e2e.mjs —— 单文件交付物的黑盒验收（负责人：Lead）
 * ---------------------------------------------------------------------------
 * tests/playtest.mjs 验的是「源码 → dev.html」这条链路（模块以 <script src> 逐个加载）。
 * 真正的交付物 dist/山海森之突袭_V1.html 走的是另一条链路：
 *   base64 载荷 → deflate 解压 → JSON.parse → 动态注入 <style>/<script>
 * 这条链路一旦坏了，playtest 依然全绿，用户双击却只看到一片空白。
 * 所以这里单独黑盒验一次，两种解压路径都覆盖：
 *   1. 原生 DecompressionStream（现代浏览器）
 *   2. 纯 JS inflate（?pgfast=js 强制，模拟老浏览器）
 *
 * 用法：
 *   node tests/artifact.e2e.mjs            # 先构建再验
 *   node tests/artifact.e2e.mjs --no-build  # 直接验已有产物
 *
 * 退出码：0 全部通过；1 有失败；2 环境错误。
 * ---------------------------------------------------------------------------
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { launchBrowser, evaluate, waitFor, sleep, findBrowser } from './lib/cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACT = path.join(ROOT, 'dist', '山海森之突袭_V1.html');
const BUDGET = 1100000;          // 单文件体积预算（字节）
const argv = process.argv.slice(2);
const NO_BUILD = argv.includes('--no-build');

const results = [];
function check(id, desc, ok, detail) {
  results.push({ id, desc, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? '  [PASS] ' : '  [FAIL] ') + id + ' — ' + desc + (detail !== undefined ? '  :: ' + detail : ''));
  return !!ok;
}

async function visit(url, label) {
  console.log('\n[artifact] ' + label + '\n  url: ' + url);
  const b = await launchBrowser({ view: { w: 1280, h: 800 } });
  const errors = [];
  b.cdp.on('Runtime.exceptionThrown', (p) => {
    const d = p && p.exceptionDetails;
    const desc = d && d.exception && d.exception.description ? d.exception.description : (d && d.text) || '未知异常';
    errors.push('exceptionThrown: ' + String(desc).slice(0, 300));
  });
  b.cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p && p.type === 'error') {
      const msg = (p.args || []).map((a) => (a.value !== undefined ? String(a.value) : (a.description || ''))).join(' ');
      errors.push('console.error: ' + msg.slice(0, 300));
    }
  });
  try {
    await Promise.all([b.cdp.send('Page.enable'), b.cdp.send('Runtime.enable')]);
    await b.cdp.send('Page.navigate', { url });
    await waitFor(b.cdp, '页面加载完成', 'document.readyState === "complete"', 40000, 200);

    // 1) 载荷脚本应当被启动器摘除（留在 DOM 里说明解压路径没跑完）
    const payloadGone = await waitFor(b.cdp, '载荷被摘除', '!document.getElementById("pg-zip")', 20000, 100)
      .then(() => true).catch(() => false);
    check('payload-consumed', label + '：载荷脚本已被摘除（解压链路跑完）', payloadGone);

    // 2) 解出来的 CSS 必须真的进了 <head>，而且是**完整那一份**不是启动屏兜底那一小段。
    //    只数 <style> 标签个数是不够的：build 内联的启动屏 CSS 本身就占一个标签，
    //    把注入内容清空后标签依旧在，这条断言会假绿（M19 就是这么漏的）。
    //    改成数规则条数：实测完整 CSS 424 条规则，启动屏兜底只有 10 条，阈值取 200。
    const cssStats = await evaluate(b.cdp, `(() => {
      let rules = 0;
      for (const sheet of document.styleSheets) {
        try { rules += sheet.cssRules ? sheet.cssRules.length : 0; } catch (e) { /* 跨域表读不到，跳过 */ }
      }
      return JSON.stringify({ tags: document.head.querySelectorAll('style').length, rules });
    })()`).catch((e) => 'ERR ' + e.message);
    let css = null;
    try { css = JSON.parse(cssStats); } catch (e) { css = null; }
    check('css-injected', label + '：完整 CSS 已注入（规则数 > 200，不只启动屏兜底）',
      !!(css && css.rules > 200), cssStats && String(cssStats).slice(0, 120));

    // 3) 游戏脚本必须真的跑起来了
    const booted = await waitFor(b.cdp, '游戏脚本执行', 'typeof window.PG === "object" && !!window.PG.game', 30000, 150)
      .then(() => true).catch(() => false);
    check('js-injected', label + '：解压出的 JS 已执行（window.PG.game 存在）', booted);

    if (booted) {
      // 4) 启动屏最终必须收起（否则用户看到的是永远转圈的加载页）
      const bootHidden = await waitFor(b.cdp,
        '启动屏收起',
        '(() => { const b = document.getElementById("boot"); if (!b) return true; const cs = getComputedStyle(b); return b.classList.contains("done") || cs.display === "none" || cs.opacity === "0"; })()',
        40000, 200).then(() => true).catch(() => false);
      check('boot-dismissed', label + '：启动屏已收起（进入标题界面）', bootHidden);

      // 5) 标题界面真的渲染出来（不是白屏）
      const titleOk = await evaluate(b.cdp, `(() => {
        const scr = document.querySelector('.scr-title');
        const on = scr && (scr.classList.contains('on') || getComputedStyle(scr).display !== 'none');
        const btn = document.querySelector('.btn-start');
        return JSON.stringify({ on: !!on, btn: !!btn, texts: (document.body.innerText || '').slice(0, 120) });
      })()`).catch((e) => 'ERR ' + e.message);
      let t = null;
      try { t = JSON.parse(titleOk); } catch (e) { t = null; }
      check('title-rendered', label + '：标题界面已渲染（.scr-title on + .btn-start）',
        !!(t && t.on && t.btn), titleOk && String(titleOk).slice(0, 160));

      // 6) 运行时不能有未处理异常
      check('no-js-errors', label + '：运行时无 JS 错误', errors.length === 0,
        errors.length ? errors.slice(0, 3).join(' | ') : 'clean');
    }
  } finally {
    await b.close();
  }
}

async function main() {
  if (!findBrowser()) {
    console.error('[artifact] 找不到 Edge/Chrome，可设置环境变量 EDGE_PATH');
    process.exit(2);
  }
  if (!NO_BUILD) {
    console.log('[artifact] 构建单文件产物 ...');
    execFileSync(process.execPath, ['build.mjs'], { cwd: ROOT, stdio: 'inherit' });
  }
  if (!fs.existsSync(ARTIFACT)) {
    console.error('[artifact] 缺少产物 ' + ARTIFACT);
    process.exit(2);
  }

  const bytes = fs.statSync(ARTIFACT).size;
  check('budget', '单文件产物 <= ' + BUDGET + ' B', bytes <= BUDGET, bytes + ' B');

  const base = pathToFileURL(ARTIFACT).href;
  await visit(base + '?diff=normal', '原生解压');
  await visit(base + '?diff=normal&pgfast=js', '纯 JS 解压（老浏览器回退）');

  const failed = results.filter((r) => !r.ok);
  console.log('\n------------------------------------------------------------');
  console.log(failed.length ? '  ' + failed.length + ' 项未通过' : '  全部通过（' + results.length + ' 项）');
  console.log('------------------------------------------------------------');
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error('[artifact] 失败: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
