#!/usr/bin/env node
// Copyright (c) 2026 Blaz Dakic (BH Labs Global). MIT License, see LICENSE.
// store-speed-check: a mobile speed test for a Shopify store, explained in plain language.
// Usage: node speed-check.mjs <url> [more urls] [--runs 3] [--local] [--from report.json] [--json] [--out file.md]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
  --out FILE        also save the text report to FILE
  --keep DIR        also save every Lighthouse report as JSON in DIR (the unlock cookie is removed)

  .env (optional): PSI_KEY for the PageSpeed Insights API, STORE_PASSWORD for a password-protected store.
  Exit code 1 when any page could not be tested.`;

const usage = (msg) => { console.error(`${msg}\n\n${HELP}`); process.exit(1); };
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
  else if (v.startsWith('--')) usage(`Unknown option ${v}`);
  else opt.urls.push(v);
}
if (!opt.from && !opt.urls.length) usage('Give at least one store URL, or --from FILE.');

const toUrl = (v) => {
  const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error(`Not a store URL: ${v}`);
  return u;
};
const log = (m) => console.error(m);
const TIMEOUT = 30000;

// Temporary folders that may hold the unlock cookie: removed on Ctrl+C too, not only after a normal run.
const temps = new Set();
const cleanup = () => { for (const d of temps) rmSync(d, { recursive: true, force: true }); temps.clear(); };
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanup(); process.exit(130); });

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
const cookieHeader = (res, jar = new Map()) => {
  for (const c of res.headers.getSetCookie()) { const [pair] = c.split(';'); const i = pair.indexOf('='); jar.set(pair.slice(0, i), pair.slice(i + 1)); }
  return jar;
};
const jarString = (jar) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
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
  return jarString(jar);
}

// Lighthouse on this computer: same settings as PageSpeed mobile (simulated slow 4G, mid-range phone).
function lighthouseLocal(url, cookie) {
  const dir = mkdtempSync(join(tmpdir(), 'speed-check-'));
  temps.add(dir);
  const file = join(dir, 'report.json');
  const cli = [url, '--quiet', '--only-categories=performance', '--chrome-flags=--headless=new', '--output=json', `--output-path=${file}`];
  if (cookie) {
    // In a file, not on the command line, so other processes can't read it. Deleted right after the run.
    const headers = join(dir, 'headers.json');
    writeFileSync(headers, JSON.stringify({ Cookie: cookie }), { mode: 0o600 });
    cli.push(`--extra-headers=${headers}`);
  }
  // Lighthouse gets no secrets from .env.
  const env = { ...process.env };
  delete env.STORE_PASSWORD;
  delete env.PSI_KEY;
  try {
    try {
      execFileSync('npx', ['-y', LIGHTHOUSE, ...cli], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 240000, env });
    } catch (e) {
      // Lighthouse exits with an error when the page fails, but still writes the report with the reason.
      if (!existsSync(file)) {
        const why = String(e.stderr || '').trim().split('\n').filter(Boolean).pop() || e.message.split('\n')[0];
        throw new Error(`Lighthouse did not run (is Google Chrome installed?): ${why}`);
      }
    }
    const lhr = JSON.parse(readFileSync(file, 'utf8'));
    // Lighthouse copies the extra headers into its report: never keep the cookie.
    if (lhr.configSettings) delete lhr.configSettings.extraHeaders;
    if (lhr.runtimeError) throw new Error(`Lighthouse could not test the page: ${lhr.runtimeError.message}`);
    return lhr;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    temps.delete(dir);
  }
}

// PageSpeed Insights: Google's servers, plus real-user data (Chrome UX Report) when the store has enough visits.
async function pageSpeed(url) {
  const q = new URLSearchParams({ url, strategy: 'mobile', category: 'performance' });
  if (process.env.PSI_KEY) q.set('key', process.env.PSI_KEY);
  const r = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, { signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw Object.assign(new Error(`PageSpeed answered ${r.status}${r.status === 429 ? ' (too many requests; add PSI_KEY to .env)' : ''}`), { status: r.status });
  const j = await r.json();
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
  const name = `${url.host}${url.pathname}`.replace(/[^a-z0-9.-]+/gi, '-').replace(/-+$/, '');
  writeFileSync(join(opt.keep, `${name}-run${run}.json`), JSON.stringify(lhr));
}

const LOCAL = 'Lighthouse on this computer';
const PSI = 'PageSpeed Insights';

async function test(input) {
  const page = await resolve(toUrl(input));
  const url = page.url;
  let cookie = null;
  if (page.locked) {
    if (!process.env.STORE_PASSWORD) throw new Error(`${url.host} is password-protected. Put STORE_PASSWORD=… in .env (see .env.example).`);
    cookie = await unlock(page.origin, process.env.STORE_PASSWORD);
  }
  // A locked store can only be tested here: PageSpeed can't get past the password.
  let engine = opt.local || page.locked ? LOCAL : PSI;
  let results = [];
  let field = null;
  for (let i = 1; i <= (opt.runs ?? (engine === LOCAL ? 3 : 1)); i++) {
    log(`${url.href}: run ${i} (${engine}) …`);
    if (engine === PSI) {
      try {
        const r = await pageSpeed(url.href);
        keep(r.lhr, url, i);
        results.push(summary(r.lhr));
        field ||= r.field;
        continue;
      } catch (e) {
        if (e.status !== 429) throw e;
        // Start over on this computer: runs from the two engines are not comparable, so they are never mixed.
        log(`${e.message}. Starting again with ${LOCAL}.`);
        engine = LOCAL;
        results = [];
        field = null;
        i = 0;
        continue;
      }
    }
    const lhr = lighthouseLocal(url.href, cookie);
    keep(lhr, url, i);
    results.push(summary(lhr));
  }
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
    `**${r.score == null ? 'No score (Lighthouse could not measure every metric)' : `Score ${r.score}/100`}** ${device} · ${r.engine}, Lighthouse ${r.lighthouse}${r.runs.length > 1 ? ` · median of ${r.runs.length} runs (${r.runs.join(', ')})` : ''}`,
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
  if (r.thirdParties.length) {
    lines.push('', '### Third parties (apps, tracking, widgets)', '');
    for (const t of r.thirdParties) lines.push(`- ${t.name}: ${t.blockingMs} ms busy, ${t.kb} KB`);
  }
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
    reports.push({ ...s, engine: `saved report ${opt.from}`, runs: [s.score ?? '–'], field: null });
  } catch (e) {
    failures.push(`${opt.from}: ${e.message}`);
  }
}
for (const u of opt.urls) {
  try { reports.push(await test(u)); } catch (e) { failures.push(`${u}: ${e.message}`); }
}

if (opt.json) console.log(JSON.stringify(reports, null, 2));
else if (reports.length) {
  const today = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
  const body = [`# Store speed check (${today})`, ...reports.map(text)].join('\n\n');
  console.log(body);
  if (opt.out) { writeFileSync(opt.out, `${body}\n`); log(`Saved ${opt.out}`); }
}
for (const f of failures) log(`Failed: ${f}`);
process.exit(failures.length ? 1 : 0);
