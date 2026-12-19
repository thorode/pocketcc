import fs from 'node:fs';

const mdPath = process.argv[2];
const htmlPath = process.argv[3];
const md = fs.readFileSync(mdPath, 'utf8');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(text) {
  let t = esc(text);
  const codes = [];
  t = t.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000CODE${codes.length - 1}\u0000`;
  });
  t = t.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/\*(.+?)\*/g, '<em>$1</em>');
  t = t.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return t;
}

const lines = md.split(/\r?\n/);
let html = '';
let i = 0;
let inUl = false;
let inOl = false;
const closeLists = () => {
  if (inUl) {
    html += '</ul>\n';
    inUl = false;
  }
  if (inOl) {
    html += '</ol>\n';
    inOl = false;
  }
};

while (i < lines.length) {
  const line = lines[i];
  if (!line.trim()) {
    closeLists();
    i++;
    continue;
  }

  if (/^---+\s*$/.test(line)) {
    closeLists();
    html += '<hr>\n';
    i++;
    continue;
  }

  if (line.startsWith('|')) {
    closeLists();
    const tableLines = [];
    while (i < lines.length && lines[i].startsWith('|')) tableLines.push(lines[i++]);
    const parseRow = (l) =>
      l
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim());
    const header = parseRow(tableLines[0]);
    const bodyRows = tableLines.slice(2).map(parseRow);
    html += '<div class="table-wrap"><table><thead><tr>';
    html += header.map((c) => `<th>${inline(c)}</th>`).join('');
    html += '</tr></thead><tbody>';
    for (const r of bodyRows) {
      html += '<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>';
    }
    html += '</tbody></table></div>\n';
    continue;
  }

  const h = line.match(/^(#{1,6})\s+(.*)$/);
  if (h) {
    closeLists();
    const lvl = h[1].length;
    html += `<h${lvl}>${inline(h[2])}</h${lvl}>\n`;
    i++;
    continue;
  }

  if (line.startsWith('> ')) {
    closeLists();
    html += `<blockquote>${inline(line.slice(2))}</blockquote>\n`;
    i++;
    continue;
  }

  if (/^- /.test(line)) {
    if (inOl) {
      html += '</ol>\n';
      inOl = false;
    }
    if (!inUl) {
      html += '<ul>\n';
      inUl = true;
    }
    html += `<li>${inline(line.slice(2))}</li>\n`;
    i++;
    continue;
  }

  if (/^\d+\. /.test(line)) {
    if (inUl) {
      html += '</ul>\n';
      inUl = false;
    }
    if (!inOl) {
      html += '<ol>\n';
      inOl = true;
    }
    html += `<li>${inline(line.replace(/^\d+\. /, ''))}</li>\n`;
    i++;
    continue;
  }

  closeLists();
  const p = [];
  while (
    i < lines.length &&
    lines[i].trim() &&
    !lines[i].startsWith('|') &&
    !lines[i].startsWith('> ') &&
    !/^#{1,6} /.test(lines[i]) &&
    !/^---+\s*$/.test(lines[i]) &&
    !/^- /.test(lines[i]) &&
    !/^\d+\. /.test(lines[i])
  ) {
    p.push(lines[i++]);
  }
  const isFooter = p.length === 1 && /^\*(?!\*).*\*$/.test(p[0].trim());
  html += `<p${isFooter ? ' class="footer-note"' : ''}>${p.map((x) => inline(x)).join(' ')}</p>\n`;
}

const page = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>战报 4976432253105215495 核心差距分析</title>
<style>
  :root {
    --ink: #1d2433;
    --muted: #5d6a80;
    --line: #e3e8f0;
    --accent: #c0392b;
    --accent-2: #1f6feb;
    --bg: #eef2f7;
    --card: #ffffff;
    --soft: #f7f9fc;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--bg); }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
    color: var(--ink);
    line-height: 1.72;
    -webkit-font-smoothing: antialiased;
  }
  .page {
    width: 1240px;
    margin: 0 auto;
    padding: 34px 34px 40px;
  }
  .card {
    background: var(--card);
    border: 1px solid #dce3ee;
    border-radius: 20px;
    box-shadow: 0 14px 40px rgba(28, 43, 70, 0.10);
    padding: 46px 54px 44px;
  }
  h1 {
    font-size: 34px;
    line-height: 1.3;
    margin: 0 0 12px;
    letter-spacing: 0.2px;
    color: #131b2c;
  }
  h1::after {
    content: "";
    display: block;
    width: 84px;
    height: 6px;
    margin-top: 18px;
    border-radius: 999px;
    background: linear-gradient(90deg, #c0392b, #f39c12);
  }
  h2 {
    font-size: 23px;
    margin: 36px 0 14px;
    padding: 9px 0 9px 16px;
    border-left: 5px solid var(--accent);
    background: linear-gradient(90deg, #fff5f3, rgba(255,255,255,0));
    border-radius: 4px;
    color: #162033;
    page-break-after: avoid;
  }
  h3 {
    font-size: 18px;
    margin: 24px 0 10px;
    color: #1b2a44;
    page-break-after: avoid;
  }
  h4 {
    font-size: 16.5px;
    margin: 20px 0 8px;
    color: #223654;
    page-break-after: avoid;
  }
  p { margin: 10px 0; font-size: 15.5px; }
  p:first-of-type { font-size: 16px; color: #26324a; }
  strong { color: #b3261e; font-weight: 700; }
  em { font-style: normal; font-weight: 600; color: #1f6feb; }
  code {
    font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
    font-size: 0.9em;
    background: #f0f4fa;
    color: #24406b;
    border: 1px solid #dbe4f0;
    border-radius: 5px;
    padding: 1px 6px;
    white-space: nowrap;
  }
  blockquote {
    margin: 14px 0 8px;
    padding: 12px 16px;
    background: #f3f7ff;
    border: 1px solid #d7e3f8;
    border-left: 5px solid var(--accent-2);
    border-radius: 8px;
    color: #2c4163;
    font-size: 14.5px;
  }
  ul, ol { margin: 10px 0 12px; padding-left: 24px; }
  li { margin: 6px 0; font-size: 15.5px; }
  li::marker { color: #c0392b; font-weight: 700; }
  hr {
    border: 0;
    border-top: 1px dashed #cdd7e5;
    margin: 30px 0 6px;
  }
  .table-wrap {
    margin: 14px 0 18px;
    border: 1px solid var(--line);
    border-radius: 12px;
    overflow: hidden;
    box-shadow: 0 3px 12px rgba(30, 50, 80, 0.05);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 14.5px;
    background: #fff;
  }
  th {
    background: #1e2d47;
    color: #fff;
    font-weight: 600;
    text-align: left;
    padding: 11px 14px;
    letter-spacing: 0.2px;
  }
  td {
    padding: 10px 14px;
    border-top: 1px solid var(--line);
    vertical-align: top;
  }
  tbody tr:nth-child(even) td { background: #fafbfe; }
  td:not(:first-child), th:not(:first-child) { text-align: right; }
  td:first-child, th:first-child { text-align: left; }
  td strong { color: #b3261e; }
  .footer-note {
    margin-top: 22px;
    padding-top: 14px;
    border-top: 1px solid var(--line);
    color: var(--muted);
    font-size: 13px;
    text-align: right;
  }
  .footer-note em { color: var(--muted); font-weight: 400; }
</style>
</head>
<body>
  <div class="page">
    <main class="card">
${html}
    </main>
  </div>
</body>
</html>`;

fs.writeFileSync(htmlPath, page);
console.log('wrote', htmlPath, 'html chars', page.length);
