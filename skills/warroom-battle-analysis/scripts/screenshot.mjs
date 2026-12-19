import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const htmlPath = process.argv[2];
const pngPath = process.argv[3];
const port = 9337;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'warroom-shot-'));

const chrome = spawn(
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getPageTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(200);
  }
  throw new Error('Chrome CDP not ready');
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const fn of listeners) fn(msg);
    }
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  return {
    ws,
    ready,
    send(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    once(method) {
      return new Promise((resolve) => {
        const fn = (msg) => {
          if (msg.method === method) {
            listeners.splice(listeners.indexOf(fn), 1);
            resolve(msg.params);
          }
        };
        listeners.push(fn);
      });
    },
  };
}

try {
  const target = await getPageTarget();
  const cdp = connect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1240,
    height: 1200,
    deviceScaleFactor: 2,
    mobile: false,
  });
  const loaded = cdp.once('Page.loadEventFired');
  const url = 'file://' + encodeURI(htmlPath);
  await cdp.send('Page.navigate', { url });
  await loaded;
  await cdp.send('Runtime.evaluate', {
    expression:
      'document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true',
    awaitPromise: true,
    returnByValue: true,
  });
  await sleep(500);
  const metrics = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = document.documentElement;
      const b = document.body;
      const el = document.querySelector('.card');
      const r = el.getBoundingClientRect();
      return {
        width: 1240,
        height: Math.ceil(Math.max(d.scrollHeight, b.scrollHeight, r.bottom)),
        cardHeight: Math.ceil(r.height)
      };
    })()`,
    returnByValue: true,
  });
  const { height } = metrics.result.value;
  console.log('layout', metrics.result.value);
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    fromSurface: true,
    clip: { x: 0, y: 0, width: 1240, height, scale: 1 },
  });
  fs.writeFileSync(pngPath, Buffer.from(shot.data, 'base64'));
  console.log('wrote', pngPath, fs.statSync(pngPath).size, 'bytes');
  await cdp.send('Browser.close').catch(() => {});
  cdp.ws.close();
} finally {
  setTimeout(() => {
    try {
      chrome.kill('SIGKILL');
    } catch {}
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {}
  }, 500);
}
