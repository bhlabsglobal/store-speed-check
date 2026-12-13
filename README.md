# Store speed check

A mobile speed test for a Shopify store, explained in plain language.

It runs Lighthouse (the engine behind PageSpeed Insights) several times, reports the median run, and lists the three things that slow the page down most, each with a fix that applies to Shopify themes. It also names the third parties (apps, tracking, widgets) and how much each costs.

It is for developers who want a quick, repeatable before/after check of a theme change, and for explaining a speed report to a merchant without the jargon.

```
# Store speed check (2026-12-13)

## https://bh-labs-demo.myshopify.com/products/the-complete-snowboard

**Score 92/100** on a mobile phone · Lighthouse on this computer, Lighthouse 12.8.2 · median of 5 runs (95, 96, 92, 88, 92)

- Main content shown (LCP): 2.8 s (needs work)
- First content shown (FCP): 2.4 s (needs work)
- Busy, not responding (TBT): 13 ms (good)
- Layout jumps (CLS): 0.00 (good)
- Page weight: 2.0 MB in 464 requests

### What slows it down most

1. **Scripts load that the page doesn't use**: 102 KB of unused code, often from apps.
   What to do: Remove apps you no longer use (and their leftover theme code), turn off app embeds that this page does not need.

### Third parties (apps, tracking, widgets)

- Shopify: 0 ms busy, 281 KB
- shop.app: 0 ms busy, 33 KB
```

## Requirements

- Node.js 22 or newer. No packages to install.
- Google Chrome, for tests on your own computer. The first run downloads Lighthouse 12.8.2 through `npx` (pinned, so before and after runs use the same version).

## Usage

```bash
node speed-check.mjs your-store.com
node speed-check.mjs your-store.com your-store.com/products/a-product --runs 5 --out before.md
```

| Option | What it does |
|---|---|
| `--runs N` | Runs per page; the median run is reported (default 3 on your computer, 1 on PageSpeed) |
| `--local` | Always use Lighthouse on your computer instead of the PageSpeed Insights API |
| `--from FILE` | Explain a saved Lighthouse JSON report (for example one exported from Chrome DevTools) |
| `--json` | Print JSON instead of text: per page the score, metrics, causes and third parties |
| `--out FILE` | Also save the text report to a file |
| `--keep DIR` | Also save every Lighthouse report as JSON |

The exit code is 1 when any page could not be tested.

By default the tool asks the PageSpeed Insights API, which also returns real-visitor data (Chrome UX Report) when the store has enough traffic. Without an API key Google often answers "too many requests"; the tool then switches to Lighthouse on your computer. Both simulate a mid-range phone on slow 4G, but the scores are not comparable with each other: a run on a fast laptop usually scores higher than one on Google's servers. Compare like with like. If PageSpeed refuses partway, the tool starts the page again on your computer and never mixes the two.

Copy `.env.example` to `.env` for the optional settings:

- `PSI_KEY`: a [PageSpeed Insights API key](https://developers.google.com/speed/docs/insights/v5/get-started).
- `STORE_PASSWORD`: the storefront password of a password-protected store.

## Password-protected stores

Development and staging stores sit behind Shopify's storefront password. With `STORE_PASSWORD` set, the tool unlocks the store the way a browser does and tests the real pages, on your computer.

Lighthouse sends the unlock cookie with every request of the test, including requests to other hosts (apps, analytics). Use this only on development or staging stores whose password you are allowed to share in that way. The password is never passed to Lighthouse; the cookie is kept in a temporary file during the run (deleted afterwards, also on Ctrl+C) and is removed from every saved report.

## Reading the result

- **Run more than once.** Scores move between runs, often by 10 points or more. Compare medians of the same number of runs, on the same computer and network.
- **Not everything is the theme.** On a standard Shopify store a large part of the weight comes from the platform itself: checkout prefetching, analytics (web pixels) and Shop sign-in. A theme developer can't remove those. The report lists them under third parties as "Shopify", a name that also covers files apps serve from Shopify's CDN.
- **Section CSS is not per page.** Shopify bundles the `{% stylesheet %}` of every section, block and snippet in the theme into one file that loads on every page. Sections a store no longer uses still cost.

## Example: the demo store

The [demo store](https://bh-labs-demo.myshopify.com) (password in the [shopify-sections README](https://github.com/bhlabsglobal/shopify-sections#shopify-sections)) runs Horizon 4.5 with the sections from [shopify-sections](https://github.com/bhlabsglobal/shopify-sections). It is a development store with no apps and no customers, so this shows what Shopify and the theme cost on their own, not a client result.

Measured on 2026-12-13, Lighthouse 12.8.2 on a laptop, median of 5 runs per page:

| | Home page | Product page |
|---|---|---|
| Score | 99 | 92 |
| LCP | 1.8 s | 2.8 s |
| Total blocking time | 0 ms | 13 ms |
| Page weight | 2.1 MB, 448 requests | 2.0 MB, 464 requests |

What the runs show:

- About half of the requests (around 250, 1.1 MB) are Shopify prefetching the checkout. They start about 1.8 s after the page loads, so they add weight but don't delay what the visitor sees.
- The CSS that blocks the first paint is the theme's bundle of section styles: 409 KB before compression, about 52 KB over the network. The three sections from shopify-sections are 13 KB of it; the rest is Horizon.
- The unused JavaScript is Shopify's own: analytics (web pixels manager, about 50 KB) on every page, and the express checkout buttons (portable wallets, about 50 KB) on the product page.

**Test: turning off Shop sign-in.** Settings → Customer accounts → Authentication → Shop, off. Same pages, 5 runs each:

| | Home before | Home after | Product before | Product after |
|---|---|---|---|---|
| Score | 99 | 97 | 92 | 90 |
| Requests | 448 | 381 | 464 | 398 |
| Page weight | 2.1 MB | 1.8 MB | 2.0 MB | 1.8 MB |

Each page got about 280 KB and 66 requests lighter, but the score and load times did not improve: the changes are within run-to-run noise. Shop sign-in loads after the content, so the visitor doesn't wait for it. Turning it off is not worth taking a sign-in option away from shoppers; it was turned back on after the test.

## Tests

```bash
node --test
```

## License

MIT, see [LICENSE](LICENSE).
