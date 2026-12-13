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
export function causes(audits, limit = 3) {
  const a = audits;
  const out = [];
  const add = (weight, title, detail, fix) => { if (weight >= 150) out.push({ weight, title, detail, fix }); };

  const images = ['image-delivery-insight', 'uses-optimized-images', 'modern-image-formats', 'uses-responsive-images', 'offscreen-images']
    .map((k) => a[k]).filter(failing);
  const imageKib = Math.max(0, ...images.map(kib));
  if (imageKib) {
    add(imageKib * KIB_MS, 'Images are heavier than they need to be', `about ${size(imageKib)} could be saved`,
      "Output images with image_url and a width, and image_tag with widths and sizes: Shopify's CDN then resizes them and serves WebP or AVIF, so phones get small files. Images with hard-coded URLs skip this.");
  }

  const js = a['unused-javascript'];
  if (failing(js) && kib(js)) {
    add(kib(js) * KIB_MS, "Scripts load that the page doesn't use", `${size(kib(js))} of unused code, often from apps`,
      'Remove apps you no longer use (and their leftover theme code), turn off app embeds that this page does not need.');
  }

  const boot = a['bootup-time'];
  const main = a['mainthread-work-breakdown'];
  if (failing(boot) || failing(main)) {
    add(Math.max(savedMs(boot, 'TBT'), savedMs(main, 'TBT')), 'Scripts keep the phone busy',
      `${(boot || main).displayValue || ''} of JavaScript work before the page responds`.trim(),
      'Check the third parties below: chat widgets, pop-ups, review and tracking apps are the usual cause. Load them later or drop one. "Shopify" there is mostly the platform (checkout, analytics, Shop login), but also apps that serve files from Shopify\'s CDN.');
  }

  const blocking = a['render-blocking-insight'] || a['render-blocking-resources'];
  if (failing(blocking)) {
    add(savedMs(blocking, 'FCP', 'LCP'), 'Files block the first paint', 'the page stays blank while they load',
      'On Shopify this is the theme CSS and the bundle of every {% stylesheet %} in the theme. Keep both lean, add no app CSS to theme.liquid, load scripts with defer.');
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
      "Run the test again first: Shopify's page cache is often empty right after a theme change and on password-protected stores. If it stays slow, look for slow Liquid with Shopify Theme Inspector (loops over all products or collections, many sections with big product lists).");
  }

  const cls = a['cumulative-layout-shift']?.numericValue || 0;
  if (cls > 0.1) {
    add(600, 'The page jumps while it loads', `layout shift ${cls.toFixed(2)} (good is under 0.1)`,
      'Give images and embeds a fixed ratio (width and height, or aspect-ratio); reserve space for banners that apps insert.');
  }

  const css = a['unused-css-rules'];
  if (failing(css)) {
    add(savedMs(css, 'FCP', 'LCP'), "Styles load that the page doesn't use", `${size(kib(css))} of unused CSS`,
      'Shopify bundles the {% stylesheet %} of every section, block and snippet into one file on every page, so unused sections still cost. Delete sections the theme no longer uses.');
  }

  const cache = a['cache-insight'] || a['uses-long-cache-ttl'];
  if (failing(cache) && kib(cache)) {
    add(kib(cache) * KIB_MS * 0.3, 'Returning visitors download files again', `${size(kib(cache))} with short cache times`,
      'Usually third-party files; Shopify caches its own CDN files for a long time. Fewer third parties fixes it.');
  }

  return out.sort((x, y) => y.weight - x.weight).slice(0, limit).map(({ title, detail, fix }) => ({ title, detail, fix }));
}

// Third parties that kept the main thread busy, with their names as Lighthouse knows them (apps included).
export function thirdParties(audits, limit = 5) {
  const items = audits['third-party-summary']?.details?.items || [];
  return items
    .map((i) => ({
      name: typeof i.entity === 'string' ? i.entity : i.entity?.text || '?',
      blockingMs: Math.round(i.blockingTime || 0),
      kb: Math.round((i.transferSize || 0) / 1024),
    }))
    .filter((t) => t.blockingMs > 0 || t.kb > 0)
    .sort((x, y) => y.blockingMs - x.blockingMs || y.kb - x.kb)
    .slice(0, limit);
}

const metric = (a, id) => a[id]?.numericValue ?? null;

// The numbers a store owner needs, from one Lighthouse result (lhr).
export function summary(lhr) {
  const a = lhr.audits;
  const lcpElement = a['largest-contentful-paint-element']?.details?.items?.[0]?.items?.[0]?.node;
  return {
    url: lhr.finalDisplayedUrl || lhr.finalUrl || lhr.requestedUrl,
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
    causes: causes(a),
    thirdParties: thirdParties(a),
  };
}

// The run with the median score (scores often move by 10 points between runs). Runs without a score are skipped.
export function medianRun(results) {
  const scored = results.filter((r) => r.score != null);
  if (!scored.length) return results[0];
  const sorted = [...scored].sort((x, y) => x.score - y.score);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}
