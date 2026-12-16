// Copyright (c) 2026 Blaz Dakic (BH Labs Global). MIT License, see LICENSE.
// Turns a Lighthouse result into a short, plain-language summary for a Shopify store.
// Pure functions, no I/O: speed-check.mjs runs the test, this file explains it.

// About 1 KiB costs 5 ms on the slow 4G that Lighthouse mobile simulates (1.6 Mbit/s). Used only to rank causes.
const KIB_MS = 5;
// Savings in KiB, from the audit's numbers (displayValue is formatted for the report's locale, so it is not parsed).
const kib = (audit) => {
  const d = audit?.details || {};
  if (d.overallSavingsBytes) return d.overallSavingsBytes / 1024;
  const items = Array.isArray(d.items) ? d.items : [];
  return items.reduce((sum, i) => sum + (i.wastedBytes || 0), 0) / 1024;
};
const failing = (audit) => audit && typeof audit.score === 'number' && audit.score < 0.9;
const savedMs = (audit, ...metrics) =>
  Math.max(0, ...metrics.map((k) => audit?.metricSavings?.[k] || 0), audit?.details?.overallSavingsMs || 0);
export const size = (k) => (k >= 1000 ? `${(k / 1024).toFixed(1)} MB` : `${Math.round(k)} KB`);

// The biggest causes, ranked by estimated impact. Each has a plain title, the measured detail and a fix for Shopify.
// `pageUrl` tells the store's own domain from other hosts: much of Shopify's code is served from it.
export function causes(audits, pageUrl, limit = 3) {
  const a = audits;
  const out = [];
  const add = (weight, title, detail, fix) => { if (weight >= 150) out.push({ weight, title, detail, fix }); };

  const images = ['image-delivery-insight', 'uses-optimized-images', 'modern-image-formats', 'uses-responsive-images', 'offscreen-images']
    .map((k) => a[k]).filter(failing);
  const imageKib = Math.max(0, ...images.map(kib));
  if (imageKib) {
    add(imageKib * KIB_MS, 'Images are heavier than they need to be', `about ${size(imageKib)} could be saved`,
      "Output images with image_url and a width, and image_tag with widths and sizes: Shopify's CDN then resizes them and serves WebP or AVIF, so phones get small files. Images without a width are not resized.");
  }

  const js = a['unused-javascript'];
  if (failing(js) && kib(js)) {
    // Whose code it is decides the advice: on many stores most of it is Shopify's own, which the theme can't remove.
    const items = Array.isArray(js.details?.items) ? js.details.items : [];
    const shopify = items.filter((i) => isShopify(sourceOf(i.url, pageUrl))).reduce((n, i) => n + (i.wastedBytes || 0), 0) / 1024;
    if (shopify >= kib(js) / 2) {
      add(kib(js) * KIB_MS, "Scripts load that the page doesn't use", `${size(kib(js))} of unused code, ${size(shopify)} of it Shopify's own`,
        "Shopify's own scripts (web pixel manager, express checkout buttons, Shop) can't be removed in the theme; they are part of every store. Check the rest for apps you no longer use and app embeds this page doesn't need.");
    } else {
      add(kib(js) * KIB_MS, "Scripts load that the page doesn't use", `${size(kib(js))} of unused code, often from apps`,
        'Remove apps you no longer use (and their leftover theme code), turn off app embeds that this page does not need.');
    }
  }

  // Only when blocking time is actually poor: main-thread work alone doesn't stop the page from responding.
  const tbt = a['total-blocking-time']?.numericValue || 0;
  const main = a['mainthread-work-breakdown'];
  if (tbt > 200) {
    add(Math.max(tbt, savedMs(main, 'TBT'), savedMs(a['bootup-time'], 'TBT')), 'Scripts keep the phone busy',
      `the page can't respond for ${Math.round(tbt)} ms while scripts run${main?.displayValue ? ` (${main.displayValue} of main-thread work)` : ''}`,
      onlyShopify(a)
        ? "Lighthouse lists no third party outside Shopify with main-thread time here. Look at the theme's own JavaScript first, then at apps that load through Shopify (the Apps group below). Shopify's own scripts can't be removed in the theme."
        : 'Check the third parties and where the weight comes from, below: chat widgets, pop-ups, review and tracking apps are the usual cause. Load them later or drop one.');
  }

  const blocking = a['render-blocking-insight'] || a['render-blocking-resources'];
  if (failing(blocking)) {
    add(savedMs(blocking, 'FCP', 'LCP'), 'Files block the first paint', 'the page stays blank while they load',
      'On Shopify this is usually the theme CSS (base.css and the like) and the compiled file of the {% stylesheet %} tags in sections, blocks and snippets. Keep both lean, add no app CSS to theme.liquid, load scripts with defer.');
  }

  const discovery = a['lcp-discovery-insight'];
  const lazy = a['lcp-lazy-loaded'];
  const lcp = a['largest-contentful-paint']?.numericValue || 0;
  if ((failing(discovery) || failing(lazy)) && lcp > 2500) {
    add(lcp > 4000 ? 800 : 400, 'The main image is found late', 'the browser only sees it after other files, or it is lazy-loaded',
      'For the first image on the page: loading="eager" and fetchpriority="high", never loading="lazy"; no CSS background image.');
  }

  const server = a['document-latency-insight'] || a['server-response-time'];
  if (failing(server)) {
    add(savedMs(server, 'FCP', 'LCP'), 'The server answers slowly', 'every visit starts with a wait',
      "Run the test again first: Shopify's page cache can be empty right after a theme change. If it stays slow, look for slow Liquid with Shopify Theme Inspector (loops over all products or collections, many sections with big product lists).");
  }

  const cls = a['cumulative-layout-shift']?.numericValue || 0;
  if (cls > 0.1) {
    add(600, 'The page jumps while it loads', `layout shift ${cls.toFixed(2)} (good is under 0.1)`,
      'Give images and embeds a fixed ratio (width and height, or aspect-ratio); reserve space for banners that apps insert.');
  }

  const css = a['unused-css-rules'];
  if (failing(css)) {
    add(savedMs(css, 'FCP', 'LCP'), "Styles load that the page doesn't use", `${size(kib(css))} of unused CSS`,
      'Look at which CSS files carry it. The {% stylesheet %} tags of sections, blocks and snippets end up in one compiled file; check whether it holds CSS for sections the page does not show, and delete sections the theme no longer uses.');
  }

  const cache = a['cache-insight'] || a['uses-long-cache-ttl'];
  if (failing(cache) && kib(cache)) {
    add(kib(cache) * KIB_MS * 0.3, 'Returning visitors download files again', `${size(kib(cache))} with short cache times`,
      "Often Shopify's own checkout buttons and Shop scripts, which Shopify caches for minutes on purpose (not fixable in the theme); otherwise third-party files. Theme and image files on Shopify's CDN are cached for a long time.");
  }

  return out.sort((x, y) => y.weight - x.weight).slice(0, limit).map(({ title, detail, fix }) => ({ title, detail, fix }));
}

// Shopify's own entries in that list.
const SHOPIFY_ENTITY = /^(shopify|shop\.app|shop pay)/i;
const onlyShopify = (a) => {
  const list = thirdParties(a, Infinity);
  return list.length > 0 && !list.some((t) => t.mainThreadMs > 0 && !SHOPIFY_ENTITY.test(t.name));
};

// Third parties as Lighthouse names them. Lighthouse 12 has third-party-summary, Lighthouse 13 (PageSpeed and
// Chrome DevTools since late 2025) third-parties-insight; both give main-thread time and transfer size.
// Files served from the store's own domain (checkout prefetch, web pixels) are first party here: see weightBySource.
export function thirdParties(audits, limit = 5) {
  const items = (audits['third-party-summary'] || audits['third-parties-insight'])?.details?.items || [];
  return items
    .map((i) => ({
      name: typeof i.entity === 'string' ? i.entity : i.entity?.text || '?',
      mainThreadMs: Math.round(i.mainThreadTime || 0),
      kb: Math.round((i.transferSize || 0) / 1024),
    }))
    .filter((t) => t.mainThreadMs > 0 || t.kb > 0)
    .sort((x, y) => y.mainThreadMs - x.mainThreadMs || y.kb - x.kb)
    .slice(0, limit);
}

// Where the page weight comes from on a Shopify store, by URL. Lighthouse's third-party list can't show this:
// much of Shopify's own code is served from the store's domain. Patterns checked on a Horizon store, 2026-12.
const SOURCES = [
  ['Checkout prefetch (Shopify)', /\/cdn\/shopifycloud\/checkout-web\/|\/checkouts\/internal\/preloads/],
  ['Express checkout buttons (Shopify)', /\/shopifycloud\/portable-wallets\//],
  ['Shop sign-in and Shop Pay (Shopify)', /^https:\/\/([^/]+\.)?shop\.app\/|\/shopifycloud\/shop-js\/|\/shopifycloud\/arrive-server\/|\/services\/login_with_shop\/|\/static_uploads\/shoplift/],
  // App pixels run in Shopify's web pixel sandbox but belong to the app. /apps/… is an app proxy on the store's domain.
  ['Apps (app blocks, embeds and pixels)', /\/extensions\/|\/apps\/|\/web-pixels[^/]*\/app\//],
  ['Analytics: web pixels and tracking (Shopify)', /\/cdn\/wpm\/|\/web-pixels|\/\.well-known\/shopify\/monorail|\/api\/collect|\.shopifysvc\.com\//],
  ['Other Shopify scripts', /\/shopifycloud\/|cdn\.shopify\.com\/storefront\//],
  ['Theme files', /\/cdn\/shop\/t\/|cdn\.shopify\.com\/s\/files\/.*\/t\/\d+\/(assets|compiled_assets)\//],
  ['Fonts', /\/cdn\/fonts\/|^https:\/\/fonts\.googleapis\.com\/|\.(woff2?|ttf|otf)(\?|$)/],
  ['Images and media', /\/cdn\/shop\/(files|products|collections|articles)\/|\.(jpe?g|png|gif|webp|avif|svg|mp4|webm)(\?|$)/],
];
// Most apps, tags and pixels load from a domain of their own (Klaviyo, Judge.me, Google Tag Manager, Meta). Any file,
// images too, from a host that is neither the store (or a subdomain of it) nor Shopify counts as a third party; only
// fonts stay with the fonts.
const SHOPIFY_HOST = /(^|\.)(shopify\.com|myshopify\.com|shopifysvc\.com|shopifycdn\.(com|net)|shopifycs\.com|shopifyinc\.com|shop\.app)$/;
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
export function sourceOf(url, pageUrl) {
  const host = hostOf(url);
  const found = SOURCES.find(([, re]) => re.test(url || ''))?.[0];
  const store = hostOf(pageUrl);
  const own = host === store || (store && host.endsWith(`.${store}`));
  if (host && !own && !SHOPIFY_HOST.test(host) && found !== 'Fonts') return 'Third parties on their own domain (apps, tags, ads)';
  return found || 'Page, data and other';
}
const isShopify = (source) => /\(Shopify\)$|^Other Shopify/.test(source);
// `unsized` counts the group's files recorded without a transfer size (see unrecorded).
export function weightBySource(audits, pageUrl) {
  const items = audits['network-requests']?.details?.items || [];
  if (!items.length) return [];
  const groups = new Map();
  for (const i of items) {
    const name = sourceOf(i.url, pageUrl);
    const g = groups.get(name) || { name, requests: 0, kb: 0 };
    g.requests++;
    g.kb += (i.transferSize || 0) / 1024;
    if (!i.transferSize && i.resourceSize > 0) g.unsized = { files: (g.unsized?.files || 0) + 1, kb: (g.unsized?.kb || 0) + i.resourceSize / 1024 };
    groups.set(name, g);
  }
  return [...groups.values()].map((g) => ({ ...g, kb: Math.round(g.kb), ...(g.unsized && { unsized: { files: g.unsized.files, kb: Math.round(g.unsized.kb) } }) })).sort((x, y) => y.kb - x.kb);
}

// Files Lighthouse recorded without a transfer size. Shopify sends the theme CSS early with 103 Early Hints;
// those preloads arrive with transferSize 0, so they are missing from the page weight and the groups above.
export function unrecorded(audits) {
  const items = (audits['network-requests']?.details?.items || []).filter((i) => !i.transferSize && i.resourceSize > 0);
  return items.length ? { files: items.length, kb: Math.round(items.reduce((n, i) => n + i.resourceSize, 0) / 1024) } : null;
}

// The LCP element: Lighthouse 12 has largest-contentful-paint-element, Lighthouse 13 a node in lcp-breakdown-insight.
function lcpNode(a) {
  const old = a['largest-contentful-paint-element']?.details?.items?.[0]?.items?.[0]?.node;
  if (old) return old;
  for (const id of ['lcp-breakdown-insight', 'lcp-phases-insight', 'lcp-discovery-insight']) {
    const node = (a[id]?.details?.items || []).find((i) => i?.type === 'node');
    if (node) return node;
  }
  return null;
}

const metric = (a, id) => a[id]?.numericValue ?? null;

// The numbers a store owner needs, from one Lighthouse result (lhr).
export function summary(lhr) {
  const a = lhr.audits;
  const url = lhr.finalDisplayedUrl || lhr.finalUrl || lhr.requestedUrl;
  const lcpElement = lcpNode(a);
  // A newer Lighthouse may rename audits again: say so instead of showing an empty section.
  const warnings = [];
  if (!a['third-party-summary'] && !a['third-parties-insight']) warnings.push(`This Lighthouse ${lhr.lighthouseVersion || ''} report has no third-party data.`);
  if (!lcpElement && a['largest-contentful-paint']?.numericValue) warnings.push('The report does not name the main content element.');
  return {
    url,
    lighthouse: lhr.lighthouseVersion,
    formFactor: lhr.configSettings?.formFactor,
    // null when Lighthouse could not score the page (a metric failed): never shown as 0.
    score: typeof lhr.categories?.performance?.score === 'number' ? Math.round(lhr.categories.performance.score * 100) : null,
    fcp: metric(a, 'first-contentful-paint'),
    lcp: metric(a, 'largest-contentful-paint'),
    tbt: metric(a, 'total-blocking-time'),
    cls: metric(a, 'cumulative-layout-shift'),
    speedIndex: metric(a, 'speed-index'),
    bytes: metric(a, 'total-byte-weight'),
    requests: a['network-requests']?.details?.items?.length ?? null,
    lcpElement: lcpElement ? { label: lcpElement.nodeLabel, snippet: lcpElement.snippet } : null,
    causes: causes(a, url),
    thirdParties: thirdParties(a),
    weight: weightBySource(a, url),
    unrecorded: unrecorded(a),
    warnings,
  };
}

// The run with the median score (scores often move by 10 points between runs). Runs without a score are skipped.
export function medianRun(results) {
  const scored = results.filter((r) => r.score != null);
  if (!scored.length) return results[0];
  const sorted = [...scored].sort((x, y) => x.score - y.score);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}
