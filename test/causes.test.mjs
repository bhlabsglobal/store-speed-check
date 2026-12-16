// Run with: node --test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { causes, medianRun, sourceOf, summary, thirdParties, unrecorded, weightBySource } from '../causes.mjs';

const fail = (extra = {}) => ({ score: 0.3, ...extra });

test('ranks causes by estimated impact and keeps three', () => {
  const list = causes({
    'image-delivery-insight': fail({ details: { overallSavingsBytes: 900 * 1024 } }), // 900 KB → 4500
    'unused-javascript': fail({ details: { overallSavingsBytes: 200 * 1024 } }), // 200 KB → 1000
    'render-blocking-insight': fail({ metricSavings: { FCP: 300, LCP: 450 } }), // 450
    'cumulative-layout-shift': { numericValue: 0.3 }, // 600
  });
  assert.deepEqual(list.map((c) => c.title), [
    'Images are heavier than they need to be',
    "Scripts load that the page doesn't use",
    'The page jumps while it loads',
  ]);
  assert.match(list[0].detail, /900 KB/);
  assert.ok(list.every((c) => c.fix.length > 20), 'every cause has a fix');
});

test('passing or small audits are not causes', () => {
  assert.deepEqual(causes({
    'image-delivery-insight': { score: 1, details: { overallSavingsBytes: 900 * 1024 } },
    'unused-javascript': fail({ details: { overallSavingsBytes: 10 * 1024 } }), // 50 < 150
    'cumulative-layout-shift': { numericValue: 0.05 },
  }), []);
});

test('adds up wasted bytes when details have no total, and ignores the display value', () => {
  const items = [{ wastedBytes: 700 * 1024 }, { wastedBytes: 534 * 1024 }];
  const [c] = causes({ 'unused-javascript': fail({ displayValue: 'Est savings of 1.234,5 KiB', details: { items } }) });
  assert.match(c.detail, /1\.2 MB/);
});

test('late main image only counts when LCP is slow', () => {
  const late = { 'lcp-lazy-loaded': fail() };
  assert.equal(causes({ ...late, 'largest-contentful-paint': { numericValue: 2000 } }).length, 0);
  assert.equal(causes({ ...late, 'largest-contentful-paint': { numericValue: 5000 } })[0].title, 'The main image is found late');
});

test('third parties sorted by main-thread time, names from entities (Lighthouse 12)', () => {
  const list = thirdParties({ 'third-party-summary': { details: { items: [
    { entity: { text: 'Chat app' }, mainThreadTime: 30, transferSize: 4096 },
    { entity: 'Reviews app', mainThreadTime: 220, transferSize: 102400 },
    { entity: { text: 'Idle' }, mainThreadTime: 0, transferSize: 0 },
  ] } } });
  assert.deepEqual(list, [
    { name: 'Reviews app', mainThreadMs: 220, kb: 100 },
    { name: 'Chat app', mainThreadMs: 30, kb: 4 },
  ]);
});

// Shapes copied from a real Lighthouse 13.8.0 report (third-party-summary and the LCP element audit are gone).
test('Lighthouse 13: third parties and the LCP element come from the insight audits', () => {
  const s = summary({
    lighthouseVersion: '13.8.0',
    categories: { performance: { score: 0.88 } },
    audits: {
      'largest-contentful-paint': { numericValue: 2100 },
      'third-parties-insight': { details: { type: 'table', isEntityGrouped: true, items: [
        { entity: 'Shopify', mainThreadTime: 12, transferSize: 74164, subItems: { type: 'subitems', items: [] } },
      ] } },
      'lcp-breakdown-insight': { details: { type: 'list', items: [
        { type: 'table', items: [{ subpart: 'timeToFirstByte', duration: 197 }] },
        { type: 'node', nodeLabel: 'Hero image', snippet: '<img class="hero">' },
      ] } },
    },
  });
  assert.deepEqual(s.thirdParties, [{ name: 'Shopify', mainThreadMs: 12, kb: 72 }]);
  assert.deepEqual(s.lcpElement, { label: 'Hero image', snippet: '<img class="hero">' });
  assert.deepEqual(s.warnings, []);
});

test('a report without third-party data says so instead of showing nothing', () => {
  const s = summary({ lighthouseVersion: '14.0.0', categories: { performance: { score: 0.9 } }, audits: {} });
  assert.match(s.warnings.join(' '), /no third-party data/);
});

test('weight by source: Shopify platform code on the store domain is not counted as theme', () => {
  const req = (url, kb) => ({ url, transferSize: kb * 1024 });
  const w = weightBySource({ 'network-requests': { details: { items: [
    req('https://s.myshopify.com/cdn/shopifycloud/checkout-web/assets/a.js', 600),
    req('https://s.myshopify.com/cdn/shopifycloud/checkout-web/assets/b.js', 400),
    req('https://s.myshopify.com/cdn/wpm/b1.js', 90),
    req('https://shop.app/pay/hop', 4),
    req('https://cdn.shopify.com/shopifycloud/shop-js/modules/v2/loader.js', 20),
    req('https://s.myshopify.com/cdn/shop/t/4/assets/base.css?v=1', 60),
    req('https://cdn.shopify.com/extensions/abc/reviews.js', 30),
    req('https://s.myshopify.com/cdn/shop/files/hero.jpg?width=800', 120),
    req('https://s.myshopify.com/products/board', 50),
  ] } } });
  const by = Object.fromEntries(w.map((g) => [g.name, g]));
  assert.deepEqual(by['Checkout prefetch (Shopify)'], { name: 'Checkout prefetch (Shopify)', requests: 2, kb: 1000 });
  assert.equal(by['Shop sign-in and Shop Pay (Shopify)'].kb, 24);
  assert.equal(by['Analytics: web pixels and tracking (Shopify)'].kb, 90);
  assert.equal(by['Theme files'].kb, 60);
  assert.equal(by['Apps (app blocks, embeds and pixels)'].kb, 30);
  assert.equal(by['Images and media'].kb, 120);
  assert.equal(by['Page, data and other'].kb, 50);
  assert.equal(w[0].name, 'Checkout prefetch (Shopify)', 'largest first');
});

test('weight by source: scripts on an app\'s own domain are third parties, the store and Shopify are not', () => {
  const page = 'https://www.store.example/products/board';
  const third = 'Third parties on their own domain (apps, tags, ads)';
  for (const url of ['https://static.klaviyo.com/onsite/js/klaviyo.js', 'https://cdn.judge.me/loader.js', 'https://www.googletagmanager.com/gtm.js?id=G-1',
    'https://connect.facebook.net/en_US/fbevents.js', 'https://other.example/apps/foo.js', 'https://cdn.judge.me/photo.jpg']) assert.equal(sourceOf(url, page), third, url);
  assert.equal(sourceOf('https://store.example/apps/reviews/widget.js', page), 'Apps (app blocks, embeds and pixels)', 'app proxy on the store');
  assert.equal(sourceOf('https://cdn.shopify.com/extensions/abc/reviews.js', page), 'Apps (app blocks, embeds and pixels)');
  assert.equal(sourceOf('https://fonts.gstatic.com/s/inter.woff2', page), 'Fonts');
  assert.equal(sourceOf('https://fonts.googleapis.com/css2?family=Inter', page), 'Fonts');
  assert.equal(sourceOf('https://checkout.store.example/x.js', page), 'Page, data and other', 'a subdomain of the store');
  assert.equal(sourceOf('https://store.example/cdn/shop/t/4/assets/base.css', page), 'Theme files');
  assert.equal(sourceOf('https://store.example/products/board.js', page), 'Page, data and other');
  assert.equal(sourceOf('data:image/gif;base64,R0', page), 'Page, data and other');
});

test('weight by source: files without a transfer size are named in their group', () => {
  const [theme] = weightBySource({ 'network-requests': { details: { items: [
    { url: 'https://s.myshopify.com/cdn/shop/t/4/assets/base.css', transferSize: 0, resourceSize: 40 * 1024 },
    { url: 'https://s.myshopify.com/cdn/shop/t/4/assets/theme.js', transferSize: 10 * 1024, resourceSize: 30 * 1024 },
  ] } } });
  assert.deepEqual(theme, { name: 'Theme files', requests: 2, kb: 10, unsized: { files: 1, kb: 40 } });
});

test('unused JavaScript on a store with its own domain: Shopify\'s code there is still Shopify\'s', () => {
  const items = [{ url: 'https://www.brand.example/cdn/wpm/b1.js', wastedBytes: 50 * 1024 }];
  const [c] = summary({ finalDisplayedUrl: 'https://www.brand.example/', audits: { 'unused-javascript': fail({ details: { items } }) } }).causes;
  assert.match(c.detail, /50 KB of it Shopify's own/);
});

test('busy phone: without third-party main-thread time, the advice is not about apps', () => {
  const busy = (items) => causes({ 'total-blocking-time': { numericValue: 400 }, 'third-parties-insight': { details: { items } } })[0].fix;
  assert.match(busy([{ entity: 'Shopify', mainThreadTime: 500, transferSize: 1 }, { entity: 'shop.app', mainThreadTime: 1, transferSize: 1 }]), /^Lighthouse lists no third party outside Shopify/);
  assert.match(busy([]), /chat widgets/, 'no third-party data: nothing is claimed about apps');
  assert.match(busy([{ entity: 'Klaviyo', mainThreadTime: 300, transferSize: 1 }]), /chat widgets/);
});

test('unused JavaScript that is mostly Shopify\'s own gets no "remove apps" advice', () => {
  const unused = (items) => causes({ 'unused-javascript': fail({ details: { items } }) })[0];
  const own = unused([
    { url: 'https://s.myshopify.com/cdn/wpm/b1.js', wastedBytes: 50 * 1024 },
    { url: 'https://s.myshopify.com/cdn/shopifycloud/portable-wallets/latest/portable-wallets.en.js', wastedBytes: 53 * 1024 },
  ]);
  assert.match(own.detail, /103 KB of it Shopify's own/);
  assert.doesNotMatch(own.fix, /^Remove apps/);
  const apps = unused([{ url: 'https://cdn.shopify.com/extensions/abc/reviews.js', wastedBytes: 90 * 1024 }]);
  assert.match(apps.detail, /often from apps/);
});

test('files without a recorded transfer size are reported, not silently left out', () => {
  const items = [
    { url: 'https://s.myshopify.com/cdn/shop/t/4/compiled_assets/styles.css', transferSize: 0, resourceSize: 419298 },
    { url: 'https://s.myshopify.com/cdn/shop/t/4/assets/base.css', transferSize: 0, resourceSize: 36681 },
    { url: 'https://s.myshopify.com/', transferSize: 50000, resourceSize: 200000 },
  ];
  assert.deepEqual(unrecorded({ 'network-requests': { details: { items } } }), { files: 2, kb: 445 });
  assert.equal(unrecorded({ 'network-requests': { details: { items: [items[2]] } } }), null);
});

test('busy scripts only count when blocking time is poor', () => {
  const main = { score: 0, displayValue: '6.3 s', metricSavings: { TBT: 200 } };
  assert.equal(causes({ 'mainthread-work-breakdown': main, 'total-blocking-time': { numericValue: 188 } }).length, 0);
  const [c] = causes({ 'mainthread-work-breakdown': main, 'total-blocking-time': { numericValue: 650 } });
  assert.equal(c.title, 'Scripts keep the phone busy');
  assert.match(c.detail, /650 ms/);
});

test('median run of three, lower middle of two, runs without a score skipped', () => {
  assert.equal(medianRun([{ score: 90 }, { score: 70 }, { score: 80 }]).score, 80);
  assert.equal(medianRun([{ score: 90 }, { score: 70 }]).score, 70);
  assert.equal(medianRun([{ score: null }, { score: 90 }, { score: 70 }]).score, 70);
});

test('a result Lighthouse could not score has no score, not 0', () => {
  assert.equal(summary({ categories: { performance: { score: null } }, audits: {} }).score, null);
});

test('summary reads the main numbers from a Lighthouse result', () => {
  const s = summary({
    finalDisplayedUrl: 'https://example.myshopify.com/',
    lighthouseVersion: '12.8.2',
    categories: { performance: { score: 0.874 } },
    audits: {
      'largest-contentful-paint': { numericValue: 2400 },
      'cumulative-layout-shift': { numericValue: 0 },
      'network-requests': { details: { items: [{}, {}] } },
    },
  });
  assert.equal(s.score, 87);
  assert.equal(s.lcp, 2400);
  assert.equal(s.cls, 0);
  assert.equal(s.requests, 2);
  assert.deepEqual(s.causes, []);
});
