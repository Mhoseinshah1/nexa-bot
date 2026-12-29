/** Run with node tests/web/shots/admin-regression.mjs after building @nexa/web. */
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { FIXTURES } from './index.ts';
import { launchChrome, openPage, startServer, delay } from '../../../scripts/web-shots/harness.mjs';

// This driver runs in its own node process. Modify only its local fixture responses.
const weights = [3636, 909, 2182, 909, 364, 545, 364, 182, 364, 145, 36, 182, 109, 55, 18];
const fixture = (path) => FIXTURES.find((f) => f.path === path).body;
const wheel = fixture('/lucky-wheel');
wheel.animationMs = 1000;
wheel.draft = weights.map((chanceBps, i) => ({
  ...wheel.draft[0],
  id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
  title: 'جایزه ' + (i + 1),
  chanceBps,
}));
const system = fixture('/system/readiness');
system.status = 'degraded';
system.dependencies[0].status = 'down';

const server = await startServer();
const chrome = await launchChrome();
async function capture(page, name) {
  const dir = '.web-shots/admin-regression';
  await mkdir(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(dir + '/' + name + '.png', Buffer.from(data, 'base64'));
}

async function open(route, width) {
  const page = await openPage(chrome.cdp, {
    url: 'http://127.0.0.1:' + server.port + route,
    width,
    height: 844,
    theme: width < 400 ? 'dark' : 'light',
    timeoutMs: 20000,
    now: server.now,
  });
  const selector = route === '/system' ? '.system-stats .status-dot' : '.gr-spin button';
  const deadline = Date.now() + 20000;
  while (!(await page.evaluate(`!!document.querySelector('${selector}')`))) {
    if (Date.now() > deadline) {
      throw new Error(JSON.stringify({ route, errors: page.errors, missed: server.unfixtured() }));
    }
    await delay(100);
  }
  assert.ok(await page.settle());
  return page;
}

try {
  for (const width of [320, 360, 390, 430]) {
    const page = await open('/system', width);
    const result = await page.evaluate(`(() => {
 const label=document.querySelector('.system-stats .status-dot > span');
 const rect=label.getBoundingClientRect();
 const card=label.closest('.stat').getBoundingClientRect();
 return {text:label.textContent,overflow:Math.max(0,card.left-rect.left,rect.right-card.right,label.scrollWidth-label.clientWidth)};
 })()`);
    await capture(page, 'system-' + width);
    process.stdout.write(JSON.stringify({ width, result }) + '\n');
    assert.equal(result.text, 'اختلال در وابستگی');
    assert.ok(result.overflow <= 1);
    await page.close();
  }
  for (const width of [1918, 390]) {
    const page = await open('/lucky-wheel', width);
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    await page.evaluate(
      `document.querySelector('.gr-dial').scrollIntoView({block:'center',behavior:'instant'})`,
    );
    const measure = () =>
      page.evaluate(`(() => {
 const center=(selector)=>{const r=document.querySelector(selector).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]};
 const pivot=center('.gr-rotor > circle');
 const error=Math.max(...['.gr-hub','.gr-dial svg'].flatMap(s=>center(s).map((v,i)=>Math.abs(v-pivot[i]))));
 const main=document.querySelector('main#main');
 return {error, scroll:[scrollX,scrollY,main.scrollLeft,main.scrollTop],winner:document.querySelector('.gr-win > span:nth-child(2)')?.textContent};
 })()`);
    let start = 0;
    let maxError = 0;
    for (const [i, w] of weights.entries()) {
      const before = await measure();
      await page.evaluate(
        `(() => {const old=Math.random; try { Math.random=()=>${(start + w / 2) / 10000}; document.querySelector('.gr-spin button').click(); } finally {Math.random=old;} })()`,
      );
      await delay(500);
      const mid = await measure();
      await delay(550);
      const stop = await measure();
      await delay(100);
      const after = await measure();
      if (i === 2) await capture(page, 'wheel-' + width);
      for (const sample of [before, mid, stop, after]) {
        maxError = Math.max(maxError, sample.error);
        assert.ok(sample.error <= 1, JSON.stringify(sample));
        assert.deepEqual(sample.scroll, before.scroll);
      }
      assert.equal(after.winner, wheel.draft[i].title);
      start += w;
    }
    process.stdout.write(JSON.stringify({ width, stops: weights.length, maxError }) + '\n');
    await page.close();
  }
} finally {
  server.close();
  await chrome.close();
}
