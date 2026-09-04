<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/Orbit%20and%20planet%20tint.png">
    <img src="assets/Orbit%20and%20planet%20light.png" width="140" style="border-radius: 28px;" alt="Orrery Calendar app icon">
  </picture>
</p>

<h1 align="center">Orrery Calendar</h1>
<p align="center">A calm, in-browser orrery for exploring where the planets and Moon stood on any day.</p>

---

## About

Orrery Calendar draws the Sun, the eight planets, and the Moon's phase for any date you choose — past, present, or centuries into the future — entirely in your browser. Scrub a timeline, jump to a date, and watch the solar system rearrange itself in real time.

All positions are computed locally with a vendored copy of [Astronomy Engine](https://github.com/cosinekitty/astronomy), so there's no network call, no server, and no tracking involved in showing you the sky. Install it as a Progressive Web App and it keeps working with no network connection at all.

## Features

- **Live orrery chart** — the Sun and 8 planets plotted by true orbital distance and ecliptic longitude, redrawn as you move through time.
- **Moon phase discs** — Northern and Southern hemisphere views with illumination percentage.
- **Scrub timeline** — drag, scroll/wheel, or use arrow keys to glide through days, with month/year tick marks and a date picker for jumping straight to a date.
- **Save & revisit** — bookmark interesting dates and jump back to them anytime from the Saved list, even outside the currently computed range.
- **Customizable display** — toggle orbit rings, planet labels, and a compact Moon view; switch between dark and light appearance.
- **Adjustable date range** — cache anywhere from ±5 to ±100 years of positions, computed once per range and stored in memory.
- **Persistent settings** — display preferences and saved dates are kept in `localStorage`, with an in-memory fallback if storage is unavailable.
- **Installable & offline-first** — add it to your home screen or desktop as a PWA; a service worker precaches every file so it keeps working with no network at all.
- **Zero dependencies** — plain HTML, CSS, and JavaScript with no framework, bundler, or build step.

## Built with

- **Vanilla HTML, CSS, and JavaScript** — no frameworks, bundlers, or build step.
- **[Astronomy Engine](https://github.com/cosinekitty/astronomy)** (vendored, MIT licensed) for on-device astronomical calculations — see [Acknowledgments](#acknowledgments).
- **A small Service Worker** (`sw.js`) for offline caching and installability as a PWA.

## Requirements

Any modern browser (Chrome, Edge, Firefox, Safari). Offline caching and "Add to Home Screen" additionally require Service Worker support and being served over `http(s)://` or `localhost` — opening the file directly (`file://`) still runs the app, just without offline caching.

## Getting started

```bash
git clone https://github.com/rishi-singh26/OrreryCalendar-Web.git
cd OrreryCalendar-Web
python3 -m http.server 8080
```

Then open `http://localhost:8080` in your browser. Any static file server works equally well.

## Project structure

```
OrreryCalendar-Web/
├── index.html             # Markup
├── style.css              # Theme variables, layout, and component styles
├── app.js                 # App logic — state, rendering, and interactions
├── astronomy.js           # Vendored Astronomy Engine (MIT licensed)
├── manifest.webmanifest   # PWA manifest — name, icons, theme colors
├── sw.js                  # Service worker — offline caching
├── pwa.js                 # Registers the service worker
└── assets/                # App icons
```

## Acknowledgments

Planetary and lunar positions are computed using [Astronomy Engine](https://github.com/cosinekitty/astronomy) by Don Cross, MIT licensed — the original license text is preserved at the top of [`astronomy.js`](astronomy.js).
