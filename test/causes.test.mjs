// Run with: node --test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { causes, medianRun, summary, thirdParties } from '../causes.mjs';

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

test('third parties sorted by blocking time, names from entities', () => {
  const list = thirdParties({ 'third-party-summary': { details: { items: [
    { entity: { text: 'Chat app' }, blockingTime: 30, transferSize: 4096 },
    { entity: 'Reviews app', blockingTime: 220, transferSize: 102400 },
    { entity: { text: 'Idle' }, blockingTime: 0, transferSize: 0 },
  ] } } });
  assert.deepEqual(list, [
    { name: 'Reviews app', blockingMs: 220, kb: 100 },
    { name: 'Chat app', blockingMs: 30, kb: 4 },
  ]);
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
