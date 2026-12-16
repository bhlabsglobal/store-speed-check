# Store speed check

A mobile speed test for a Shopify store, explained in plain language.

It runs Lighthouse (the engine behind PageSpeed Insights) several times, reports the median run, and lists up to three things that slow the page down most, each with a fix that applies to Shopify themes. It also splits the page weight by where it comes from: Shopify's own checkout, Shop and analytics code, the theme, apps and other third parties, fonts and images. That separates what a theme developer can change from what comes with the platform.

It is for developers who want a quick, repeatable before/after check of a theme change, and for explaining a speed report to a merchant without the jargon.

```
# Store speed check (2026-12-14)

## https://bh-labs-demo.myshopify.com/products/the-complete-snowboard

**Score 90/100** on a mobile phone · Lighthouse 12.8.2, on this computer · median of 5 runs (85, 96, 85, 90, 91)

- Main content shown (LCP): 3.3 s (needs work)
- First content shown (FCP): 2.2 s (needs work)
- Busy, not responding (TBT): 17 ms (good)
- Layout jumps (CLS): 0.00 (good)
- Page weight: 1.9 MB in 352 requests
- Main content element: Top and bottom view of a snowboard. The top view shows abstract circles and lin… `<img src="https://bh-labs-demo.myshopify.com/cdn/shop/files/Main_589fc064-24a2-4236-…" alt="Top and bottom view of a snowboard. The top view`

### What slows it down most

1. **Images are heavier than they need to be**: about 104 KB could be saved.
   What to do: Output images with image_url and a width, and image_tag with widths and sizes: Shopify's CDN then resizes them and serves WebP or AVIF, so phones get small files. Images without a width are not resized.

2. **Scripts load that the page doesn't use**: 103 KB of unused code, 103 KB of it Shopify's own.
   What to do: Shopify's own scripts (web pixel manager, express checkout buttons, Shop) can't be removed in the theme; they are part of every store. Check the rest for apps you no longer use and app embeds this page doesn't need.

### Where the weight comes from

- Checkout prefetch (Shopify): 834 KB in 129 requests
- Shop sign-in and Shop Pay (Shopify): 272 KB in 80 requests
- Fonts: 159 KB in 4 requests
- Other Shopify scripts: 151 KB in 14 requests
- Images and media: 120 KB in 6 requests
- Theme files: 113 KB in 61 requests, 3 of them not measured (446 KB uncompressed)
- Analytics: web pixels and tracking (Shopify): 95 KB in 48 requests
- Express checkout buttons (Shopify): 92 KB in 2 requests, 1 of them not measured (13 KB uncompressed)
- Page, data and other: 77 KB in 8 requests

Not measured: 4 files (460 KB uncompressed) that Lighthouse recorded without a transfer size, usually theme CSS the store sends early (103 Early Hints). Which files these are can change between pages and days, so compare "Theme files" only between reports where they are the same.

### Third parties, as Lighthouse names them

- Shopify: 324 ms of main-thread work, 299 KB
- shop.app: 0 ms of main-thread work, 26 KB
```

## Requirements

- Node.js 22.4 or newer. No packages to install. Tested on macOS and Linux; Windows should work but is not tested.
- Google Chrome, for tests on your own computer. The first run downloads Lighthouse 12.8.2 through `npx` (pinned, so before and after runs use the same version). For a password-protected store the tool starts Chrome itself; set `CHROME_PATH` if Chrome is not installed in the usual place, and `CHROME_FLAGS` for extra Chrome flags (for example `--no-sandbox` in a Linux container).

## Usage

```bash
node speed-check.mjs your-store.com
node speed-check.mjs your-store.com your-store.com/products/a-product --runs 5 --out before.md
```

| Option | What it does |
|---|---|
| `--runs N` | Runs per page; the median run is reported (default 3 on your computer, 1 on PageSpeed) |
| `--local` | Always use Lighthouse on your computer instead of the PageSpeed Insights API |
| `--from FILE` | Explain a saved Lighthouse JSON report, Lighthouse 12 or 13 (for example one exported from Chrome DevTools or PageSpeed) |
| `--json` | Print JSON instead of text: per page the score, metrics, causes, weight by source and third parties |
| `--out FILE` | Also save the report to a file (text, or JSON with `--json`) |
| `--keep DIR` | Also save every Lighthouse report as JSON |

The exit code is 1 when any page could not be tested and 2 for wrong options. If one run of several fails, the median comes from the others (at least two).

By default the tool asks the PageSpeed Insights API, which also returns real-visitor data (Chrome UX Report) when the store has enough traffic. Without an API key Google often answers "too many requests"; the tool then switches to Lighthouse on your computer (also on server errors and timeouts). Both simulate a mid-range phone on slow 4G, but PageSpeed uses its own CPU slowdown and the computers differ, so the scores are not comparable with each other: a run on a fast laptop usually scores higher than one on Google's servers. Compare like with like. If PageSpeed refuses partway, the tool starts the page again on your computer and never mixes the two.

Copy `.env.example` to `.env` for the optional settings:

- `PSI_KEY`: a [PageSpeed Insights API key](https://developers.google.com/speed/docs/insights/v5/get-started).
- `STORE_PASSWORD` and `STORE_HOST`: the storefront password of a password-protected store, and the store it belongs to (`your-store.myshopify.com`).

## Password-protected stores

Development and staging stores sit behind Shopify's storefront password. With `STORE_PASSWORD` and `STORE_HOST` set, the tool enters the password in the store's password form, the way a browser does, and tests the pages on your computer. The password is only sent to `STORE_HOST`: a password-protected store with another address gets an error, not the password.

Entering the password gives a session cookie that opens the storefront. The tool starts Chrome itself and puts that cookie into Chrome's cookie store for the store's host only, so requests to other hosts (apps, analytics) never carry it and the store's own requests after the page load (sections, recommendations) stay unlocked. Chrome's profile, which holds the cookie, is in a temporary folder that is deleted after each run, also on Ctrl+C. Only a forced kill (`kill -9`) can leave that Chrome and Lighthouse running and the `speed-check-…` folder behind in the system's temporary folder; stop them and delete the folder by hand. The password is never passed to Lighthouse, and saved reports contain neither the password nor the cookie. Use this on development and staging stores.

## Reading the result

- **Run more than once.** Scores move between runs, often by 10 points or more. Compare medians of the same number of runs, on the same computer and network.
- **Not everything is the theme.** On a standard Shopify store much of the weight is the platform itself: checkout prefetching, Shop sign-in and Shop Pay, analytics (web pixels) and the express checkout buttons. A theme developer can't remove those. Much of this code is served from the store's own domain, so Lighthouse counts it as first party and its third-party list doesn't show it; "Where the weight comes from" groups the requests by URL instead. Apps show up in two groups: files that come through Shopify (app blocks, embeds, pixels, app proxies) and files from a domain of their own, together with tag managers, ads and chat. In Lighthouse's list, "Shopify" means Shopify's CDN and services (`cdn.shopify.com`, `shopifysvc.com`), which includes files that apps serve from Shopify's CDN; Shop sign-in shows up separately as "shop.app".
- **Check what the section CSS holds.** Shopify documents that it [subsets `{% stylesheet %}` CSS](https://shopify.dev/docs/storefronts/themes/best-practices/javascript-and-stylesheet-tags) so each page loads only the styles of the files it renders. On the demo store below, the home and product pages loaded the same compiled file, including CSS for sections only the home page uses. Look at your own theme in the browser's network panel before you count on it.
- **Don't trust a single run, especially the first.** The first run downloads Lighthouse and starts from a cold cache, and can score lower.

## Example: the demo store

The [demo store](https://bh-labs-demo.myshopify.com) (password in the [shopify-sections README](https://github.com/bhlabsglobal/shopify-sections#shopify-sections)) runs Horizon 4.5 with the sections from [shopify-sections](https://github.com/bhlabsglobal/shopify-sections). It is a development store with no apps and no customers, so this shows what Shopify and the theme cost on their own, not a client result.

Measured on 2026-12-14, Lighthouse 12.8.2 on a laptop (Apple silicon), median of 5 runs per page:

| | Home page | Product page |
|---|---|---|
| Score (all runs) | 95 (90, 97, 95, 89, 97) | 90 (85, 96, 85, 90, 91) |
| LCP | 2.6 s | 3.3 s |
| Total blocking time | 17 ms | 17 ms |
| Page weight | 1.6 MB, 275 requests | 1.9 MB, 352 requests |

Scores moved by up to 11 points between runs of the same page, on the same computer.

What the runs show:

- The biggest single item is Shopify prefetching the checkout: 0.6 to 0.8 MB in 58 to 129 requests per run here, and up to 1 MB in 211 requests on another computer. The requests start when the page has finished loading and keep going in the background, so they add weight but don't delay what the visitor sees. How many of them a run records depends on when Lighthouse stops listening, which is also why the page weight moves between runs.
- Shop sign-in adds about 280 KB in 80 requests on both pages, analytics (web pixels) about 95 KB, and the express checkout buttons 92 KB on the product page. The theme's own files are about 110 KB, plus about 60 KB of CSS (`base.css` and the compiled section CSS) that the store sends early with 103 Early Hints; Lighthouse records those without a size, so the report lists them separately.
- The CSS that blocks the first paint is the theme's `base.css` and the compiled CSS of the sections (409 KB before compression, about 52 KB over the network), plus the express checkout buttons' CSS on the product page. Home and product page load the same compiled file.
- The unused JavaScript is Shopify's own: analytics (web pixels manager, about 50 KB) on every page, and the express checkout buttons (portable wallets, about 50 KB) on the product page.

**Test: turning off Shop sign-in** (2026-12-13, laptop, 5 runs per page). Settings → Customer accounts → Authentication → Manage → Sign in with Shop, off. The demo store doesn't use Shop Pay; with Shop Pay active, Sign in with Shop [can only be removed by turning off Shop Pay](https://help.shopify.com/en/manual/online-sales-channels/shop/sign-in-features).

| | Home before | Home after | Product before | Product after |
|---|---|---|---|---|
| Score | 99 | 97 | 92 | 90 |
| Requests | 448 | 381 | 464 | 398 |
| Page weight | 2.1 MB | 1.8 MB | 2.0 MB | 1.8 MB |

These runs used an earlier version of this tool, whose runs lasted longer and recorded more of the checkout prefetch, so their request counts are higher than in the table above.

Each page got about 280 KB and 66 requests lighter, but five runs showed no measurable change in score or load times: scores moved by up to 13 points between runs of the same page, more than the difference. Turning it off was not worth taking a sign-in option away from shoppers, so it was turned back on after the test.

## Tests

```bash
node --test
```

## License

MIT, see [LICENSE](LICENSE).
