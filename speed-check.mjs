#!/usr/bin/env node
// Copyright (c) 2026 Blaz Dakic (BH Labs Global). MIT License, see LICENSE.
// store-speed-check: a mobile speed test for a Shopify store, explained in plain language.
// Usage: node speed-check.mjs <url> [more urls] [--runs 3] [--local] [--from report.json] [--json] [--out file.md]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { medianRun, size, summary } from './causes.mjs';

const here = dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(join(here, '.env')); } catch { /* no .env: fine */ }

// Pinned, so a "before" and an "after" run on the same Lighthouse.
const LIGHTHOUSE = 'lighthouse@12.8.2';

const HELP = `store-speed-check: a mobile speed test for a Shopify store, explained in plain language.

  node speed-check.mjs <url> [more urls] [options]

  --runs N          runs per page, 1 to 9; the median run is reported (default 3, PageSpeed 1)
  --local           always use Lighthouse on this computer (needs Google Chrome)
  --from FILE       explain a saved Lighthouse JSON report instead of testing (e.g. from Chrome DevTools)
  --json            print JSON instead of text
  --out FILE        also save the report (text, or JSON with --json) to FILE
  --keep DIR        also save every Lighthouse report as JSON in DIR

  .env (optional): PSI_KEY for the PageSpeed Insights API; STORE_PASSWORD and STORE_HOST for a
  password-protected store (the password is only sent to STORE_HOST); CHROME_PATH and CHROME_FLAGS for Chrome.
  Exit code 1 when any page could not be tested, 2 for wrong options.`;

const usage = (msg) => { console.error(`${msg}\n\n${HELP}`); process.exit(2); };
const args = process.argv.slice(2);
const opt = { urls: [], runs: null, local: false, from: null, json: false, out: null, keep: null };
const value = (i, name) => {
  const v = args[i];
  if (v === undefined || v.startsWith('--')) usage(`${name} needs a value.`);
  return v;
};
for (let i = 0; i < args.length; i++) {
  const v = args[i];
  if (v === '--help' || v === '-h') { console.log(HELP); process.exit(0); }
  else if (v === '--runs') {
    const n = Number(value(++i, '--runs'));
    if (!Number.isInteger(n) || n < 1 || n > 9) usage('--runs must be a whole number from 1 to 9.');
    opt.runs = n;
  }
  else if (v === '--local') opt.local = true;
  else if (v === '--from') opt.from = value(++i, '--from');
  else if (v === '--json') opt.json = true;
  else if (v === '--out') opt.out = value(++i, '--out');
  else if (v === '--keep') opt.keep = value(++i, '--keep');
  else if (v.startsWith('-')) usage(`Unknown option ${v}`);
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && !/^https?:\/\//i.test(v)) usage(`Not a web address: ${v}`);
  else opt.urls.push(v);
}
if (!opt.from && !opt.urls.length) usage('Give at least one store URL, or --from FILE.');
// Checked now, not after minutes of runs.
for (const [name, file] of [['--out', opt.out]]) if (file && !existsSync(dirname(resolvePath(file)))) usage(`${name}: the folder ${dirname(resolvePath(file))} does not exist.`);

const toUrl = (v) => {
  const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
  if (u.username || u.password) throw new Error(`Not a store URL: ${v}`);
  return u;
};
const log = (m) => console.error(m);
const TIMEOUT = 30000;

// Chrome, Lighthouse and the temporary folders that may hold the unlock cookie: stopped and removed on Ctrl+C
// too, not only after a normal run.
const temps = new Set();
const children = new Set();
const stop = (child, signal = 'SIGTERM') => {
  // Lighthouse runs under npx: stop the whole process tree, not only npx.
  if (process.platform === 'win32') { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); return; }
  try { process.kill(-child.pid, signal); } catch { child.kill(signal); }
};
// Chrome may still be writing its profile (which holds the cookie) for a moment after it is stopped: retry.
const remove = (dir) => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { /* reported below */ } };
const cleanup = () => {
  // Lighthouse gets SIGINT so it closes the Chrome it started; our own Chrome is stopped at once.
  for (const c of children) stop(c, c.lighthouse ? 'SIGINT' : 'SIGKILL');
  children.clear();
  for (const d of temps) {
    remove(d);
    if (existsSync(d)) console.error(`Could not remove ${d}; delete it by hand (it may hold the unlock cookie).`);
  }
  temps.clear();
};
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(sig, () => { cleanup(); console.error('Stopped.'); process.exit(code); });
// Also after an unexpected crash: nothing that holds the cookie is left behind.
process.on('exit', cleanup);

const WIN = process.platform === 'win32';
// Starts a program and keeps track of it. On Windows npx is a .cmd file; running npm's npx script with node
// instead avoids a shell, which would read & and % in URLs as commands.
function start(cmd, argv, env) {
  const npxCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
  const [bin, args] = WIN && cmd === 'npx' && existsSync(npxCli) ? [process.execPath, [npxCli, ...argv]] : [cmd, argv];
  const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], env, detached: !WIN });
  child.lighthouse = cmd === 'npx';
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}
function finish(child, timeout) {
  return new Promise((resolve) => {
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    const timer = setTimeout(() => stop(child), timeout);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, err: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, err }); });
  });
}

// Shopify's storefront password. Follows redirects (e.g. to the primary domain) until the store answers,
// or until it sends the visitor to /password. Returns the final page and whether it is locked.
async function resolve(url) {
  let current = new URL(url);
  for (let hop = 0; hop < 6; hop++) {
    const r = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) });
    const location = r.status >= 300 && r.status < 400 && r.headers.get('location');
    if (!location) return { url: current, locked: false };
    const next = new URL(location, current);
    if (/^\/password\/?$/.test(next.pathname)) return { url: current, origin: next.origin, locked: true };
    current = next;
  }
  throw new Error(`Too many redirects from ${url}`);
}
// Cookies by name, with the attributes Shopify set, so Chrome can get them exactly as a browser would.
const cookieHeader = (res, jar = new Map()) => {
  for (const c of res.headers.getSetCookie()) {
    const [pair, ...attrs] = c.split(';');
    const i = pair.indexOf('=');
    const attr = (name) => attrs.map((a) => a.trim()).find((a) => a.toLowerCase().startsWith(name));
    const sameSite = attr('samesite=')?.split('=')[1];
    jar.set(pair.slice(0, i).trim(), {
      value: pair.slice(i + 1).trim(),
      httpOnly: Boolean(attr('httponly')),
      secure: Boolean(attr('secure')),
      path: attr('path=')?.split('=')[1] || '/',
      ...(sameSite && /^(lax|strict|none)$/i.test(sameSite) ? { sameSite: sameSite[0].toUpperCase() + sameSite.slice(1).toLowerCase() } : {}),
    });
  }
  return jar;
};
const jarString = (jar) => [...jar].map(([k, c]) => `${k}=${c.value}`).join('; ');
async function unlock(origin, password) {
  const signal = () => AbortSignal.timeout(TIMEOUT);
  const page = await fetch(`${origin}/password`, { redirect: 'manual', signal: signal() });
  const jar = cookieHeader(page);
  const token = ((await page.text()).match(/name="authenticity_token" value="([^"]+)"/) || [])[1];
  const body = new URLSearchParams({ form_type: 'storefront_password', utf8: '✓', password });
  if (token) body.set('authenticity_token', token);
  const res = await fetch(`${origin}/password`, {
    method: 'POST', redirect: 'manual', body, signal: signal(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: jarString(jar) },
  });
  cookieHeader(res, jar);
  const check = await fetch(`${origin}/`, { redirect: 'manual', signal: signal(), headers: { Cookie: jarString(jar) } });
  if (check.status >= 300 && /\/password\b/.test(check.headers.get('location') || '')) {
    throw new Error('The storefront password was not accepted (STORE_PASSWORD in .env).');
  }
  return jar;
}

// Chrome for a password-protected store. The unlock cookie goes into Chrome's own cookie store, for the store's
// host only, so other hosts never get it and the store's own later requests keep it.
// Same flags as Lighthouse uses when it starts Chrome itself (chrome-launcher defaults).
const CHROME_FLAGS = [
  '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication,PrivacySandboxSettings4',
  '--disable-extensions', '--disable-component-extensions-with-background-pages', '--disable-background-networking',
  '--disable-component-update', '--disable-client-side-phishing-detection', '--disable-sync', '--metrics-recording-only',
  '--disable-default-apps', '--mute-audio', '--no-default-browser-check', '--no-first-run',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
  '--disable-ipc-flooding-protection', '--password-store=basic', '--use-mock-keychain',
  '--force-fieldtrials=*BackgroundTracing/default/', '--disable-hang-monitor', '--disable-prompt-on-repost',
  '--disable-domain-reliability', '--propagate-iph-for-testing', '--headless=new',
];
function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const list = process.platform === 'darwin'
    ? ['', process.env.HOME].flatMap((h) => [`${h}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, `${h}/Applications/Chromium.app/Contents/MacOS/Chromium`])
    : WIN
      ? [process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].filter(Boolean).map((d) => join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];
  return list.find((p) => existsSync(p));
}
// Extra flags from CHROME_FLAGS in .env, e.g. --no-sandbox in a Linux container.
const extraFlags = () => (process.env.CHROME_FLAGS || '').split(/\s+/).filter(Boolean);
// Returns Chrome at once, so the caller can always stop it, then the port once the cookie is set.
function chromeWithCookies(dir, origin, jar, env) {
  const bin = findChrome();
  if (!bin) throw new Error('Google Chrome not found. Install it, or set CHROME_PATH to the Chrome program.');
  const chrome = start(bin, [...CHROME_FLAGS, ...extraFlags(), '--remote-debugging-port=0', `--user-data-dir=${join(dir, 'profile')}`, 'about:blank'], env);
  return { chrome, ready: cookiesInto(chrome, origin, jar) };
}
async function cookiesInto(chrome, origin, jar) {
  const ws = await new Promise((resolve, reject) => {
    let err = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not start')), TIMEOUT);
    chrome.stderr.on('data', (d) => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    chrome.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome stopped (${code}): ${err.trim().split('\n').pop() || ''}`)); });
    chrome.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
  const socket = new WebSocket(ws);
  try {
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Could not connect to Chrome')); });
    const cookies = [...jar].map(([name, c]) => ({ name, value: c.value, url: origin, path: c.path, httpOnly: c.httpOnly, secure: c.secure, ...(c.sameSite ? { sameSite: c.sameSite } : {}) }));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Chrome did not take the cookie')), TIMEOUT);
      socket.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) { clearTimeout(timer); (m.error ? reject(new Error(m.error.message)) : resolve()); } };
      socket.send(JSON.stringify({ id: 1, method: 'Storage.setCookies', params: { cookies } }));
    });
  } finally {
    socket.close();
  }
  return new URL(ws).port;
}

// Lighthouse on this computer: PageSpeed's mobile network and device profile (slow 4G, mid-range phone).
// PageSpeed uses its own CPU slowdown on its servers, so scores still differ.
async function lighthouseLocal(url, access) {
  const dir = mkdtempSync(join(tmpdir(), 'speed-check-'));
  temps.add(dir);
  const file = join(dir, 'report.json');
  const cli = [url, '--quiet', '--only-categories=performance', '--output=json', `--output-path=${file}`];
  // Lighthouse gets no secrets from .env.
  const env = { ...process.env };
  delete env.STORE_PASSWORD;
  delete env.PSI_KEY;
  let chrome = null;
  try {
    if (access) {
      const c = chromeWithCookies(dir, access.origin, access.jar, env);
      chrome = c.chrome;
      cli.push(`--port=${await c.ready}`, '--hostname=127.0.0.1');
    } else {
      cli.push(`--chrome-flags=${['--headless=new', ...extraFlags()].join(' ')}`);
    }
    const { code, err } = await finish(start('npx', ['-y', LIGHTHOUSE, ...cli], env), 240000);
    // Lighthouse exits with an error when the page fails, but still writes the report with the reason.
    if (!existsSync(file)) {
      const why = err.trim().split('\n').filter(Boolean).pop() || `exit code ${code}`;
      throw new Error(`Lighthouse did not run (is Google Chrome installed?): ${why}`);
    }
    const lhr = JSON.parse(readFileSync(file, 'utf8'));
    // The page itself failed (e.g. a 500): another run won't help.
    if (lhr.runtimeError) throw Object.assign(new Error(`Lighthouse could not test the page: ${lhr.runtimeError.message}`), { final: true });
    if (/\/password\/?$/.test(new URL(lhr.finalDisplayedUrl || lhr.finalUrl || url).pathname) && !/\/password\/?$/.test(new URL(url).pathname)) {
      throw new Error('Lighthouse ended on the password page: the store did not stay unlocked');
    }
    return lhr;
  } finally {
    if (chrome) {
      const exited = new Promise((r) => (chrome.exitCode != null || chrome.signalCode ? r() : chrome.once('exit', r)));
      stop(chrome, 'SIGKILL');
      await exited;
    }
    remove(dir);
    if (!existsSync(dir)) temps.delete(dir);
  }
}

// PageSpeed Insights: Google's servers, plus real-user data (Chrome UX Report) when the store has enough visits.
async function pageSpeed(url) {
  const q = new URLSearchParams({ url, strategy: 'mobile', category: 'performance' });
  if (process.env.PSI_KEY) q.set('key', process.env.PSI_KEY);
  const r = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, { signal: AbortSignal.timeout(180000) });
  if (!r.ok) {
    const why = r.status === 429 ? 'too many requests; add PSI_KEY to .env' : (await r.json().catch(() => null))?.error?.message;
    throw Object.assign(new Error(`PageSpeed answered ${r.status}${why ? ` (${why})` : ''}`), { status: r.status });
  }
  const j = await r.json();
  if (!j.lighthouseResult?.audits) throw Object.assign(new Error('PageSpeed returned no Lighthouse result'), { status: 502 });
  const field = j.loadingExperience?.metrics ? {
    scope: j.loadingExperience.origin_fallback ? 'whole store' : 'this page',
    lcp: j.loadingExperience.metrics.LARGEST_CONTENTFUL_PAINT_MS?.percentile ?? null,
    inp: j.loadingExperience.metrics.INTERACTION_TO_NEXT_PAINT?.percentile ?? null,
    cls: j.loadingExperience.metrics.CUMULATIVE_LAYOUT_SHIFT_SCORE?.percentile != null
      ? j.loadingExperience.metrics.CUMULATIVE_LAYOUT_SHIFT_SCORE.percentile / 100 : null,
  } : null;
  return { lhr: j.lighthouseResult, field };
}

function keep(lhr, url, run) {
  if (!opt.keep) return;
  mkdirSync(opt.keep, { recursive: true });
  const name = `${url.host}${url.pathname}${url.search}`.replace(/[^a-z0-9.-]+/gi, '-').replace(/-+$/, '');
  writeFileSync(join(opt.keep, `${name}-run${run}.json`), JSON.stringify(lhr));
}

const LOCAL = 'Lighthouse on this computer';
const PSI = 'PageSpeed Insights';

// The store hosts the password belongs to, from STORE_HOST in .env (comma-separated).
const storeHosts = () => (process.env.STORE_HOST || '').split(',').map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean);

async function test(input) {
  const page = await resolve(toUrl(input));
  const url = page.url;
  let access = null;
  if (page.locked) {
    const host = new URL(page.origin).host.toLowerCase();
    if (!process.env.STORE_PASSWORD) throw new Error(`${host} is password-protected. Put STORE_PASSWORD=… and STORE_HOST=${host} in .env (see .env.example).`);
    if (new URL(page.origin).protocol !== 'https:') throw new Error(`${host} asks for the password over plain http; the password is only sent over https.`);
    if (!storeHosts().includes(host)) throw new Error(`${host} is password-protected and is not STORE_HOST in .env, so the password is not sent to it. Add STORE_HOST=${host} if the password belongs to this store.`);
    access = { origin: page.origin, jar: await unlock(page.origin, process.env.STORE_PASSWORD) };
  }
  // A locked store can only be tested here: PageSpeed can't get past the password.
  let engine = opt.local || page.locked ? LOCAL : PSI;
  const runs = () => opt.runs ?? (engine === LOCAL ? 3 : 1);
  let results = [];
  let failed = [];
  let field = null;
  for (let i = 1; i <= runs(); i++) {
    log(`${url.href}: run ${i} (${engine}) …`);
    if (engine === PSI) {
      try {
        const r = await pageSpeed(url.href);
        keep(r.lhr, url, i);
        results.push(summary(r.lhr));
        field ||= r.field;
        continue;
      } catch (e) {
        // 429 (no API key), server errors, timeouts: start over on this computer. Runs from the two engines are
        // not comparable, so they are never mixed.
        if (e.status && e.status !== 429 && e.status < 500) throw e;
        log(`${e.message}. Starting again with ${LOCAL}.`);
        engine = LOCAL;
        results = [];
        failed = [];
        field = null;
        i = 0;
        continue;
      }
    }
    try {
      const lhr = await lighthouseLocal(url.href, access);
      keep(lhr, url, i);
      results.push(summary(lhr));
    } catch (e) {
      // One failed run doesn't sink the page: the median still holds with at least two good runs.
      log(`  run ${i} failed: ${e.message}`);
      failed.push(e);
      if (e.final) break;
    }
  }
  if (failed.length && results.length < 2) throw failed.at(-1);
  if (failed.length) log(`  ${failed.length} of ${runs()} runs failed; the median is from ${results.length}.`);
  return { ...medianRun(results), engine, runs: results.map((r) => r.score ?? '–'), field };
}

// Text report.
const sec = (ms) => (ms == null ? '–' : `${(ms / 1000).toFixed(1)} s`);
const rate = (v, good, poor) => (v == null ? '' : v <= good ? ' (good)' : v <= poor ? ' (needs work)' : ' (poor)');
function text(r) {
  const device = r.formFactor === 'desktop' ? 'on a desktop computer' : 'on a mobile phone';
  const lines = [
    `## ${r.url}`,
    '',
    `**${r.score == null ? 'No score (Lighthouse could not measure every metric)' : `Score ${r.score}/100`}** ${device} · Lighthouse ${r.lighthouse}, ${r.engine === LOCAL ? 'on this computer' : r.engine}${r.runs.length > 1 ? ` · median of ${r.runs.length} runs (${r.runs.join(', ')})` : ''}`,
    '',
    `- Main content shown (LCP): ${sec(r.lcp)}${rate(r.lcp, 2500, 4000)}`,
    `- First content shown (FCP): ${sec(r.fcp)}${rate(r.fcp, 1800, 3000)}`,
    `- Busy, not responding (TBT): ${r.tbt == null ? '–' : `${Math.round(r.tbt)} ms`}${rate(r.tbt, 200, 600)}`,
    `- Layout jumps (CLS): ${r.cls == null ? '–' : r.cls.toFixed(2)}${rate(r.cls, 0.1, 0.25)}`,
    `- Page weight: ${r.bytes == null ? '–' : size(r.bytes / 1024)} in ${r.requests ?? '–'} requests`,
  ];
  if (r.lcpElement) lines.push(`- Main content element: ${r.lcpElement.label || ''} \`${(r.lcpElement.snippet || '').slice(0, 140)}\``);
  if (r.field) {
    lines.push('', `**Real visitors** (Chrome UX Report, last 28 days, ${r.field.scope}): LCP ${sec(r.field.lcp)}${rate(r.field.lcp, 2500, 4000)} · INP ${r.field.inp ?? '–'} ms${rate(r.field.inp, 200, 500)} · CLS ${r.field.cls?.toFixed(2) ?? '–'}${rate(r.field.cls, 0.1, 0.25)}`);
  }
  lines.push('', '### What slows it down most');
  if (!r.causes.length) lines.push('', 'Nothing big: every check that affects the score passes or costs little.');
  r.causes.forEach((c, i) => lines.push('', `${i + 1}. **${c.title}**: ${c.detail}.`, `   What to do: ${c.fix}`));
  if (r.weight?.length) {
    lines.push('', '### Where the weight comes from', '');
    for (const w of r.weight) lines.push(`- ${w.name}: ${size(w.kb)} in ${w.requests} request${w.requests === 1 ? '' : 's'}${w.unsized ? `, ${w.unsized.files} of them not measured (${size(w.unsized.kb)} uncompressed)` : ''}`);
    if (r.unrecorded) lines.push('', `Not measured: ${r.unrecorded.files} file${r.unrecorded.files === 1 ? '' : 's'} (${size(r.unrecorded.kb)} uncompressed) that Lighthouse recorded without a transfer size, usually theme CSS the store sends early (103 Early Hints). Which files these are can change between pages and days, so compare "Theme files" only between reports where they are the same.`);
  }
  if (r.thirdParties.length) {
    lines.push('', '### Third parties, as Lighthouse names them', '');
    for (const t of r.thirdParties) lines.push(`- ${t.name}: ${t.mainThreadMs} ms of main-thread work, ${t.kb} KB`);
  }
  for (const w of r.warnings || []) lines.push('', `Note: ${w}`);
  return lines.join('\n');
}

const reports = [];
const failures = [];
if (opt.from) {
  try {
    const j = JSON.parse(readFileSync(opt.from, 'utf8'));
    const lhr = j.lighthouseResult || j;
    if (lhr.runtimeError) throw new Error(`Lighthouse could not test the page: ${lhr.runtimeError.message}`);
    if (!lhr.audits || !lhr.categories?.performance) throw new Error('not a Lighthouse report with a Performance category');
    const s = summary(lhr);
    reports.push({ ...s, engine: `saved report ${basename(opt.from)}`, runs: [s.score ?? '–'], field: null });
  } catch (e) {
    failures.push(`${opt.from}: ${e.message}`);
  }
}
// Network errors say only "fetch failed"; the cause has the real reason (DNS, refused, timeout).
const why = (e) => `${e.message}${e.cause?.code ? ` (${e.cause.code})` : e.cause?.message ? ` (${e.cause.message})` : ''}`;
for (const u of opt.urls) {
  try { reports.push(await test(u)); } catch (e) { failures.push(`${u}: ${why(e)}`); }
}

if (reports.length) {
  const today = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
  const body = opt.json ? JSON.stringify(reports, null, 2) : [`# Store speed check (${today})`, ...reports.map(text)].join('\n\n');
  console.log(body);
  if (opt.out) { writeFileSync(opt.out, `${body}\n`); log(`Saved ${opt.out}`); }
}
for (const f of failures) log(`Failed: ${f}`);
process.exit(failures.length ? 1 : 0);
