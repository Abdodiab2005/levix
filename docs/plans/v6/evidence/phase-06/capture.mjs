// Phase 06c — Connection screen capture and layout-check harness.
//
// Starts the real control panel against an isolated temp data dir with a fake
// session manager, then drives the built SPA through every Connection state in
// headless Chrome. Screenshots and checks.json land in <out>.
//
//   node capture.mjs <playwright-path> <out-dir>
//
// The first argument is the Playwright package directory or entry file (the
// orchestrator supplies it). The second is optional and defaults to ./out
// beside this script. No network is used: the test fixture refuses external
// hosts and the WhatsApp image transport is faked.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../../../../', import.meta.url)).replace(/\/$/, '');
const outDir = resolve(process.argv[3] || join(here, 'out'));
mkdirSync(outDir, { recursive: true });

const playwrightPath = process.argv[2];
if (!playwrightPath) {
  console.error('usage: node capture.mjs <playwright-path> [out-dir]');
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(playwrightPath));

// Refuse every non-local TCP/UDP destination before anything else loads.
await import(pathToFileURL(join(root, 'tests/fixtures/no-external-network.cjs')));

const h = await import(pathToFileURL(join(root, 'tests/harness.mjs')));
h.useTempDataDir('levix-phase06-capture');

const { default: routes, setSession } = await import(
  pathToFileURL(join(root, 'src/routes/dashboard.api.esm.js'))
);
const { app, server, io, dashboardJson, requireLoginApi, noStore, installFinalHandlers } = h.require(
  './app.cjs'
);
// The panel reads /plus/status on every load. Mount the real router, as
// src/bootstrap/panel.js does, so a public build answers it ("not offered").
const { createPlusRouter } = await import(pathToFileURL(join(root, 'src/routes/plus.api.esm.js')));
const plusApi = createPlusRouter({
  entitlement: h.require('./src/extensions/entitlement/index.cjs'),
  extensionStatus: () => ({ state: 'absent' }),
});
app.use('/dashboard/api', requireLoginApi, noStore, plusApi);
app.use('/dashboard/api', requireLoginApi, noStore, dashboardJson, routes);
installFinalHandlers();

// --- fake WhatsApp session -------------------------------------------------
// Same shape src/core/session.js#getState() publishes. Every state below is a
// complete snapshot, because the frontend merges socket snapshots over HTTP.
const NAME = 'Test Account';
const ABOUT = 'Ready to help';
const ACCOUNT_ID = '15551234567@s.whatsapp.net';
const SINCE = 1765000000000;

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
  'base64'
);
const provider = h.require('./src/utils/providerUrl.cjs');
const originalFetch = provider.safeProviderFetch;
provider.safeProviderFetch = async () => new Response(png, { headers: { 'content-type': 'image/png' } });

const fakeSocket = {
  user: { id: ACCOUNT_ID, name: NAME },
  async profilePictureUrl() {
    return 'https://mmg.whatsapp.net/fixture.png';
  },
  async fetchStatus() {
    return [{ id: ACCOUNT_ID, status: { status: ABOUT } }];
  },
};

const QR_TEXT = '2@phase06-fixture-qr-string-that-is-long-enough-to-render,3,4,5';

/** Complete SessionStatus snapshot for one state, matching the backend. */
function snapshotFor(state) {
  const base = {
    state,
    stage: state,
    status: state,
    attemptId: '1',
    since: SINCE,
    attempt: 0,
    maxAttempts: 5,
    nextRetryAt: null,
    canStart: true,
    canStop: false,
    canUnlink: true,
    linked: false,
    proxy: null,
    proxyChanged: false,
    connected: false,
    transportConnected: false,
    runtimeReady: false,
    receivedPendingNotifications: false,
    consentRequired: false,
    isOnline: true,
    terminal: false,
    hasQr: false,
    hasPairingCode: false,
    pairingMethod: 'qr',
    pairingPhone: null,
    reason: null,
    detail: null,
    lastDisconnect: null,
    user: null,
    qr: null,
    pairingCode: null,
    retryInSeconds: null,
  };

  switch (state) {
    case 'connected':
      return {
        ...base,
        stage: 'ready',
        connected: true,
        transportConnected: true,
        runtimeReady: true,
        canStart: false,
        canStop: true,
        linked: true,
        user: { id: ACCOUNT_ID, name: NAME },
      };
    case 'reconnecting':
      return {
        ...base,
        stage: 'reconnecting',
        linked: true,
        canStart: false,
        canStop: true,
        attempt: 2,
        retryInSeconds: 15,
      };
    case 'retry_exhausted':
      return {
        ...base,
        stage: 'retry_exhausted',
        linked: true,
        canStart: true,
        canStop: false,
        terminal: true,
        attempt: 5,
      };
    case 'logged_out':
      return {
        ...base,
        stage: 'logged_out',
        linked: false,
        canStart: true,
        canStop: false,
        canUnlink: false,
        terminal: true,
      };
    case 'error':
      return {
        ...base,
        stage: 'error',
        linked: false,
        canStart: false,
        canStop: false,
        canUnlink: true,
        terminal: true,
        reason: 'unlink_incomplete',
      };
    case 'waiting_for_qr':
      return {
        ...base,
        stage: 'awaiting_qr',
        linked: false,
        canStart: false,
        canStop: true,
        hasQr: true,
        qr: QR_TEXT,
        pairingMethod: 'qr',
      };
    case 'consent_required':
      return {
        ...base,
        stage: 'consent_required',
        linked: false,
        canStart: false,
        canStop: false,
        canUnlink: true,
        consentRequired: true,
        reason: 'terms_changed',
      };
    case 'disconnected':
      return {
        ...base,
        stage: 'disconnected',
        linked: true,
        canStart: true,
        canStop: false,
      };
    case 'idle':
    default:
      return {
        ...base,
        stage: 'idle',
        linked: false,
        canStart: true,
        canStop: false,
        canUnlink: false,
      };
  }
}

let snapshot = snapshotFor('idle');
const manager = {
  get socket() {
    return snapshot.connected ? fakeSocket : null;
  },
  getState: () => snapshot,
  get qr() {
    return snapshot.qr ?? null;
  },
  get pairingCode() {
    return snapshot.pairingCode ?? null;
  },
};
setSession(manager);
io.on('connection', (socket) => socket.emit('session', snapshot));

const { base } = await h.listen(server);

// --- driving and checking --------------------------------------------------
const STATES = [
  'connected',
  'reconnecting',
  'retry_exhausted',
  'logged_out',
  'error',
  'waiting_for_qr',
  'consent_required',
  'disconnected',
  'idle',
];
const WIDE = { width: 1280, height: 900, size: '1280x900' };
const PHONE = { width: 375, height: 812, size: '375x812' };

const SHOTS = [];
for (const state of STATES) SHOTS.push({ state, lang: 'en', theme: 'light', ...WIDE });
for (const state of STATES) SHOTS.push({ state, lang: 'ar', theme: 'dark', ...PHONE });
for (const lang of ['pt-BR', 'es-419']) {
  for (const state of ['connected', 'reconnecting']) {
    SHOTS.push({ state, lang, theme: 'dark', ...PHONE });
  }
}
for (const state of ['connected', 'reconnecting', 'error']) {
  SHOTS.push({ state, lang: 'en', theme: 'light', ...PHONE, largeText: true });
}

const RAW_KEY = /^[a-z]+(?:[A-Z][a-z0-9]+)+$/;

function shotName(shot) {
  return `${shot.state}--${shot.lang}-${shot.theme}-${shot.size}${shot.largeText ? '-largetext' : ''}.png`;
}

/** Wait until the React screen has applied the session snapshot. */
async function settle(page, state, lang) {
  await page.locator('main .rounded-2xl').first().waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(
    () =>
      Boolean(document.querySelector('main')) &&
      document.querySelectorAll('main button').length > 0 &&
      !document.querySelector('main .animate-pulse'),
    undefined,
    { timeout: 15000 }
  );

  if (state === 'connected') {
    await page.getByText(NAME, { exact: true }).first().waitFor({ timeout: 15000 });
    await page.getByText(ABOUT, { exact: true }).first().waitFor({ timeout: 15000 });
  }

  if (state === 'waiting_for_qr') {
    // The QR image alt text is translated (connectionQrAlt). Older builds had
    // one English string, so fall back to the generated data-URL image.
    let alt = null;
    try {
      alt = JSON.parse(
        readFileSync(resolve(root, 'i18n', lang, 'dashboard.json'), 'utf8')
      ).connectionQrAlt;
    } catch {}
    if (alt) await page.getByAltText(alt, { exact: true }).waitFor({ timeout: 15000 });
    else await page.locator('img[src^="data:image"]').first().waitFor({ timeout: 15000 });
  }

  if (state === 'reconnecting') {
    await page.getByText(/15\s*s|15\s*ثانية|15\s*seg|15\s*s\./).first().waitFor({ timeout: 15000 });
  }

  if (state === 'consent_required') {
    const dialog = page.getByRole('dialog');
    await dialog.waitFor({ timeout: 15000 });
    // The consent dialog auto-opens. Close it so the Connection screen itself
    // (the card that explains the requirement) is what the shot records.
    await dialog.locator('button').first().click();
    await dialog.waitFor({ state: 'hidden', timeout: 15000 });
  }

  await page.evaluate(
    () =>
      new Promise((resolveReady) =>
        requestAnimationFrame(() => requestAnimationFrame(resolveReady))
      )
  );
}

async function runChecks(page, shot, errors) {
  const data = await page.evaluate((rawKeySource) => {
    const rawKey = new RegExp(rawKeySource);
    const styleTag = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/;
    const isVisible = (el) => {
      if (!(el instanceof Element)) return false;
      if (el.closest('[aria-hidden="true"]')) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      if (Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const accessibleName = (el) => {
      const aria = (el.getAttribute('aria-label') || '').trim();
      if (aria) return aria;
      const labelledBy = (el.getAttribute('aria-labelledby') || '').trim();
      if (labelledBy) {
        const text = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent || '')
          .join(' ')
          .trim();
        if (text) return text;
      }
      const title = (el.getAttribute('title') || '').trim();
      if (title) return title;
      const text = (el.innerText || el.textContent || '').trim();
      if (text) return text;
      const image = el.querySelector('img[alt]');
      if (image && image.alt.trim()) return image.alt.trim();
      return '';
    };

    const unnamed = [];
    for (const el of document.querySelectorAll('button, [role="button"], a[href]')) {
      if (!isVisible(el)) continue;
      if (!accessibleName(el)) {
        unnamed.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}`);
      }
    }

    const small = [];
    for (const el of document.querySelectorAll('button')) {
      if (!isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      const width = Math.round(rect.width * 100) / 100;
      const height = Math.round(rect.height * 100) / 100;
      if (width < 40 || height < 40) {
        small.push(`${accessibleName(el) || '(unnamed)'} ${width}x${height}`);
      }
    }

    const badTexts = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      const text = (node.textContent || '').trim();
      if (
        text &&
        parent &&
        !styleTag.test(parent.tagName) &&
        isVisible(parent) &&
        (rawKey.test(text) || text.includes('undefined') || text.includes('[object') || text.includes('{seconds}'))
      ) {
        badTexts.push(text.slice(0, 120));
      }
      node = walker.nextNode();
    }

    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      dir: document.documentElement.getAttribute('dir'),
      unnamed,
      small,
      badTexts,
    };
  }, RAW_KEY.source);

  const label = `${shot.state} ${shot.size}`;
  const results = [];
  const add = (name, ok, detail) => {
    const check = { name, ok: Boolean(ok), detail: ok ? null : detail || null };
    results.push(check);
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label} ${name}${ok ? '' : ` — ${detail || ''}`}`);
  };

  add(
    'no-horizontal-overflow',
    data.scrollWidth <= data.innerWidth,
    `scrollWidth ${data.scrollWidth} > innerWidth ${data.innerWidth}`
  );
  const expectedDir = shot.lang === 'ar' ? 'rtl' : 'ltr';
  add(
    'document-direction',
    data.dir === expectedDir,
    `expected html[dir="${expectedDir}", got ${JSON.stringify(data.dir)}`
  );
  add('accessible-names', data.unnamed.length === 0, data.unnamed.slice(0, 8).join(' | '));
  add('button-touch-target', data.small.length === 0, data.small.slice(0, 8).join(' | '));
  add('no-raw-i18n-text', data.badTexts.length === 0, data.badTexts.slice(0, 8).join(' | '));
  add('no-page-errors', errors.length === 0, errors.slice(0, 5).join(' | '));

  return results;
}

// --- run -------------------------------------------------------------------
let browser;
let totalChecks = 0;
let totalPass = 0;
let totalFail = 0;
const report = {
  generatedAt: new Date().toISOString(),
  command: `node capture.mjs ${process.argv.slice(2).join(' ')}`.trim(),
  shots: [],
};

try {
  browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  const context = await browser.newContext({
    viewport: { width: WIDE.width, height: WIDE.height },
    deviceScaleFactor: 1,
  });
  // A missing favicon is not a Connection-screen failure.
  await context.route('**/favicon.ico', (route) => route.fulfill({ status: 204, body: '' }));

  const setupPage = await context.newPage();
  await setupPage.request.post(`${base}/setup`, {
    form: { password: 'isolated-browser-password', confirm: 'isolated-browser-password' },
    headers: { Origin: base },
  });
  await setupPage.close();

  console.log(`capture: ${SHOTS.length} shots -> ${outDir}`);
  console.log(`command: ${report.command}`);

  for (const shot of SHOTS) {
    snapshot = snapshotFor(shot.state);
    io.emit('session', snapshot);

    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
    page.on('response', (response) => {
      if (response.status() >= 400) errors.push(`http ${response.status()}: ${new URL(response.url()).pathname}`);
    });
    page.on('console', (message) => {
      // The browser's own "Failed to load resource" line carries no URL; the
      // response listener above names it, so it is not counted twice.
      if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(`console: ${message.text()}`);
    });

    await page.addInitScript(
      ({ lang, theme }) => {
        try {
          localStorage.setItem('levix_tour_v1_done', '1');
          localStorage.setItem('levix_lang', lang);
          localStorage.setItem('levix_theme', theme);
        } catch {
          // about:blank has no storage; the real origin will.
        }
      },
      { lang: shot.lang, theme: shot.theme }
    );

    await page.setViewportSize({ width: shot.width, height: shot.height });
    await page.goto(`${base}/#connection`, { waitUntil: 'domcontentloaded' });
    await settle(page, shot.state, shot.lang);

    if (shot.largeText) {
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '24px';
      });
      await page.evaluate(
        () =>
          new Promise((resolveReady) =>
            requestAnimationFrame(() => requestAnimationFrame(resolveReady))
          )
      );
    }

    const file = shotName(shot);
    await page.screenshot({ path: join(outDir, file), fullPage: true });

    const checks = await runChecks(page, shot, errors);
    for (const check of checks) {
      totalChecks += 1;
      if (check.ok) totalPass += 1;
      else totalFail += 1;
    }
    report.shots.push({
      file,
      state: shot.state,
      lang: shot.lang,
      theme: shot.theme,
      size: shot.size,
      largeText: Boolean(shot.largeText),
      checks,
    });

    await page.close();
  }
} catch (error) {
  totalFail += 1;
  console.error(`FAIL harness — ${error?.stack || error}`);
} finally {
  provider.safeProviderFetch = originalFetch;
  try {
    await browser?.close();
  } catch {}
  try {
    setSession(null);
  } catch {}
  try {
    await new Promise((resolveClose) => io.close(resolveClose));
  } catch {}
  if (server.listening) {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

report.totalChecks = totalChecks;
report.totalPass = totalPass;
report.totalFail = totalFail;
writeFileSync(join(outDir, 'checks.json'), `${JSON.stringify(report, null, 2)}\n`);

console.log('\nSHOT SUMMARY');
console.log('state lang theme size file pass fail');
for (const shot of report.shots) {
  const pass = shot.checks.filter((check) => check.ok).length;
  const fail = shot.checks.length - pass;
  console.log(`${shot.state} ${shot.lang} ${shot.theme} ${shot.size} ${shot.file} ${pass} ${fail}`);
}
console.log(`\n${totalChecks} checks, ${totalPass} PASS, ${totalFail} FAIL`);
console.log(`checks.json: ${join(outDir, 'checks.json')}`);

process.exitCode = totalFail ? 1 : 0;
