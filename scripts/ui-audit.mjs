#!/usr/bin/env node
/**
 * 面板窄屏布局审计页生成器（UI 宽度契约的自查工具，零新依赖）。
 *
 * 为什么需要它：字段类型的 render 是纯字符串，`ui-snapshot` 只能锁 HTML 结构，
 * 锁不住「360px 视口下这一行会不会溢出」。本脚本把 tests/fixtures/ui-snapshots
 * 里的全部真实渲染夹具塞进真实 PANEL_CSS 面板骨架，在 iframe 里模拟
 * 320/360/430/1000 四档视口，逐夹具量化：面板横向溢出、卡片内容区横向滚动、
 * 子元素越出面板右缘、文字被省略号硬截断。
 *
 * 用法：
 *   node scripts/ui-audit.mjs               # 生成 .reviewtmp/ui-audit.html 并在 8141 端口提供页面
 *   node scripts/ui-audit.mjs --port=NN     # 换端口
 *   node scripts/ui-audit.mjs --no-serve    # 只重新生成页面后退出（服务已开着时用）
 * 页面顶部是逐档汇总；每档下面是逐夹具 iframe（带夹具名），可肉眼复核。
 *
 * 判据（与 docs/ui-width.md 的契约一致）：
 *   - 面板 / 卡片内容区横向溢出 > 1px = FAIL；
 *   - 文字被硬截断：有 title 记 WARN（桌面可 hover 看全文、触屏仍不可达），无 title 记 FAIL；
 *   - 纯二维表允许卡内横滑（.pc-sec-body 的 overflow-x:auto），但溢出量会在报告里列出，
 *     便于确认「横滑是设计声明过的」而不是意外。
 */
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PANEL_CSS } from '../extension/src/core/ui/panel-css.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const fixtureDir = join(root, 'tests/fixtures/ui-snapshots');

/** 审计视口：320 是游戏 WebView 下限，360 是主流手机，430 是大屏手机，1000 用于面板 520 桌面档 */
const WIDTHS = [320, 360, 430, 1000];

/** 从 tests/fixtures/ui-snapshots 读取全部夹具（manifest.json 只是清单，跳过） */
function loadFixtures() {
  return readdirSync(fixtureDir)
    .filter((f) => f.endsWith('.html'))
    .sort()
    .map((f) => ({
      name: f.replace(/\.html$/, ''),
      html: readFileSync(join(fixtureDir, f), 'utf8'),
    }));
}

/** JSON 内嵌进 <script> 时把 `<` 转义，避免正文里的 `</script>` 提前闭合标签 */
function embed(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * 生成审计页：页面顶部汇总，下面按视口 × 夹具渲染 iframe。
 * iframe 的 width 即模拟视口（面板的 100vw / vw 单位都按它计算），
 * 因此不需要真的改浏览器窗口大小。
 * @param {{name: string, html: string}[]} fixtures 夹具清单
 * @param {string} css 真实 PANEL_CSS
 * @returns {string} 完整 HTML
 */
function buildPage(fixtures, css) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>pocketcc UI 窄屏审计</title>
<style>
  body{margin:0;background:#0b0f16;color:#cfe3ff;font:12px/1.6 system-ui}
  #report{padding:12px 16px;border-bottom:1px solid rgba(120,180,255,.25)}
  #report h1{font-size:15px;margin:0 0 8px}
  #report h2{font-size:13px;margin:12px 0 4px;color:#9ecbff}
  #report pre{white-space:pre-wrap;margin:2px 0;font-size:11px}
  .bad{color:#ff9a8a}.warn{color:#ffd479}.ok{color:#8fe3a0}
  .row{margin:0 8px 18px}
  .row h3{font-size:12px;margin:12px 4px 4px;color:#9ecbff;font-weight:500}
  iframe{border:1px dashed rgba(120,180,255,.35);display:block;background:#1a2030}
</style></head>
<body><div id="report"></div><div id="frames"></div>
<script>
const CSS = ${embed(css)};
const FIXTURES = ${embed(fixtures)};
const WIDTHS = ${embed(WIDTHS)};

const isSection = (h) => /^<div class="pc-sec/.test(h.trim());

/** 夹具外面套真实面板骨架：顶部 TAB + 卡片 + 内容区（与 360 实机的结构一致） */
function panelHTML(fx) {
  const inner = isSection(fx.html)
    ? fx.html
    : '<div class="pc-sec open"><div class="pc-sec-head"><span class="pc-chev">▶</span>' +
      '<span class="pc-sec-title">字段</span></div><div class="pc-sec-body">' + fx.html + '</div></div>';
  return '<div class="pc-panel" style="position:static;max-height:none">' +
    '<div class="pc-tabs"><div class="pc-tabscroll"><div class="pc-tabbar">' +
    '<button class="pc-tab active">日常</button><button class="pc-tab">战斗</button>' +
    '<button class="pc-tab">地图</button></div></div>' +
    '<div class="pc-tabpanes"><div class="pc-pane" style="max-height:none">' + inner +
    '</div></div></div></div>';
}

/** 单个夹具的宽度体检：返回失败项与告警项 */
function measure(doc) {
  const panel = doc.querySelector('.pc-panel');
  const pr = panel.getBoundingClientRect();
  const out = { panelOver: Math.max(0, panel.scrollWidth - panel.clientWidth), bodyOver: [], bleed: [], trunc: [] };
  doc.querySelectorAll('.pc-sec-body').forEach((b) => {
    const over = b.scrollWidth - b.clientWidth;
    if (over > 1) out.bodyOver.push(over);
  });
  doc.querySelectorAll('.pc-panel *').forEach((el) => {
    const r = el.getBoundingClientRect();
    const over = Math.round(r.right - pr.right);
    if (over > 1 && r.width > 0) {
      const cls = el.className && el.className.baseVal === undefined ? String(el.className) : el.tagName;
      out.bleed.push({ cls: cls.slice(0, 40), over });
    }
    const cs = doc.defaultView.getComputedStyle(el);
    if (el.children.length === 0 && el.textContent.trim() && el.scrollWidth > el.clientWidth + 1 &&
        (cs.overflow === 'hidden' || cs.textOverflow === 'ellipsis')) {
      out.trunc.push({
        cls: String(el.className || el.tagName).slice(0, 40),
        text: el.textContent.trim().slice(0, 10),
        title: el.title ? 1 : 0,
      });
    }
  });
  out.bleed.sort((a, b) => b.over - a.over);
  out.bleed = out.bleed.slice(0, 3);
  return out;
}

const results = {};
const frames = document.getElementById('frames');
for (const w of WIDTHS) {
  results[w] = {};
  for (const fx of FIXTURES) {
    const holder = document.createElement('div');
    holder.className = 'row';
    holder.innerHTML = '<h3>' + fx.name + ' @' + w + '</h3>';
    const f = document.createElement('iframe');
    f.width = w;
    f.height = w >= 1000 ? 520 : 300;
    holder.appendChild(f);
    frames.appendChild(holder);
    const d = f.contentDocument;
    d.open();
    d.write('<!doctype html><html><head><meta charset="utf-8"><style>' + CSS +
      '</style></head><body style="margin:0">' + panelHTML(fx) + '</body></html>');
    d.close();
    results[w][fx.name] = measure(d);
  }
}
window.__AUDIT__ = results;

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const lines = [];
for (const w of WIDTHS) {
  const fails = [];
  const warns = [];
  for (const [name, r] of Object.entries(results[w])) {
    const hard = r.panelOver > 1 || r.bodyOver.length || r.bleed.some((b) => b.over > 4) ||
      r.trunc.some((t) => !t.title);
    const soft = r.trunc.filter((t) => t.title);
    if (hard) {
      const t = r.trunc.filter((x) => !x.title).map((x) => '『' + x.text + '』').join('');
      fails.push(name + '  panel+' + r.panelOver + '  card+' + (r.bodyOver.join('/') || 0) +
        '  bleed+' + (r.bleed[0] ? r.bleed[0].over : 0) + (t ? '  无 title 截断:' + t : ''));
    }
    if (soft.length) warns.push(name + '  ' + soft.map((x) => '『' + x.text + '』').join(''));
  }
  lines.push('<h2>' + w + 'px  ' + (fails.length ? '<span class="bad">' + fails.length + ' 项未通过</span>'
    : '<span class="ok">0 项未通过</span>') + (warns.length ? '  <span class="warn">' + warns.length + ' 项截断(有 title)</span>' : '') + '</h2>');
  fails.forEach((s) => lines.push('<pre class="bad">FAIL  ' + esc(s) + '</pre>'));
  warns.forEach((s) => lines.push('<pre class="warn">WARN  ' + esc(s) + '</pre>'));
}
document.getElementById('report').innerHTML =
  '<h1>pocketcc UI 窄屏审计（' + FIXTURES.length + ' 个夹具 × ' + WIDTHS.length + ' 档视口）</h1>' +
  '<div>判据：面板/卡片横向溢出、无 title 的硬截断 = FAIL；有 title 的截断 = WARN（触屏仍不可达，建议修）。' +
  ' 纯二维表允许卡内横滑，量值见 FAIL 行的 card+。</div>' + lines.join('');
</script></body></html>`;
}

const fixtures = loadFixtures();
const page = buildPage(fixtures, PANEL_CSS);
const outDir = join(root, '.reviewtmp');
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'ui-audit.html');
writeFileSync(outFile, page);

if (process.argv.includes('--no-serve')) {
  console.log('已生成 ' + outFile + '（' + fixtures.length + ' 个夹具）');
  process.exit(0);
}

const portArg = process.argv.find((a) => a.startsWith('--port='));
const basePort = Number((portArg || '--port=8141').split('=')[1]) || 8141;

const server = createServer((req, res) => {
  try {
    // 每请求现读：重新生成后刷新即可看到新页面，避免服务进程持有旧快照
    const html = readFileSync(outFile);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
  } catch {
    res.writeHead(500);
    res.end('audit page missing');
  }
});
/** 当前尝试的端口（被占用时逐个 +1，最多试 10 个） */
let port = basePort;
let retries = 0;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && retries < 10) {
    retries++;
    port = basePort + retries;
    console.warn('端口 ' + (port - 1) + ' 被占用，改试 ' + port);
    server.listen(port, '127.0.0.1');
    return;
  }
  console.error('ui-audit server error:', e.message);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(
    'UI 审计页: http://127.0.0.1:' + port + '/  （' + fixtures.length + ' 个夹具，Ctrl+C 退出）',
  );
  console.log('页面顶部汇总 320/360/430/1000 四档的溢出与截断；改完字段后重跑本命令再刷新。');
});
