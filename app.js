(function () {
  'use strict';

  // ---------- Constants ----------
  var BODIES = ['Mercury', 'Venus', 'Earth', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune'];
  var SCALE = { distance: 1000, angle: 100, moonPhase: 100 };
  var BYTES_PER_DAY = BODIES.length * 4 + 2; // 8 planets * (2 bytes dist + 2 bytes angle) + 2 bytes moon phase = 34
  var DEFAULT_RANGE_YEARS = 20;
  var VALID_RANGES = [5, 10, 15, 20, 50, 100];
  var CHUNK_DAYS = 250; // days computed per tick before yielding back to the browser

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  // ---------- localStorage (defensive: falls back to in-memory if unavailable) ----------
  // localStorage can be blocked (private mode, sandboxed iframes, disabled site data).
  // This fallback keeps the app fully functional, just non-persistent for that
  // session, rather than throwing.
  var storageAvailable = (function () {
    try {
      var k = '__orrery_storage_test__';
      window.localStorage.setItem(k, '1');
      window.localStorage.removeItem(k);
      return true;
    } catch (e) {
      return false;
    }
  })();

  var memoryStore = {};

  function storageGet(key) {
    if (storageAvailable) {
      try { return window.localStorage.getItem(key); } catch (e) { /* fall through */ }
    }
    return Object.prototype.hasOwnProperty.call(memoryStore, key) ? memoryStore[key] : null;
  }

  function storageSet(key, value) {
    if (storageAvailable) {
      try { window.localStorage.setItem(key, value); return; } catch (e) { /* fall through */ }
    }
    memoryStore[key] = value;
  }

  function loadBoolSetting(key, fallback) {
    var raw = storageGet(key);
    if (raw === null) return fallback;
    return raw === '1';
  }
  function saveBoolSetting(key, value) {
    storageSet(key, value ? '1' : '0');
  }

  function loadRangeYears() {
    var n = parseInt(storageGet('orrery.rangeYears'), 10);
    return VALID_RANGES.indexOf(n) === -1 ? DEFAULT_RANGE_YEARS : n;
  }
  function saveRangeYears(years) {
    storageSet('orrery.rangeYears', String(years));
  }

  // Drop malformed entries (older schema, hand-edited storage) so one bad row
  // can't make rendering the Saved list throw.
  function isValidSavedEntry(e) {
    return !!e && typeof e === 'object' &&
      typeof e.id === 'string' &&
      typeof e.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.dateKey) &&
      !isNaN(new Date(e.dateKey + 'T00:00:00Z').getTime()) &&
      !!e.planets && typeof e.planets === 'object' &&
      typeof e.moonPhaseDeg === 'number';
  }

  function loadSavedDates() {
    var raw = storageGet('orrery.savedDates');
    if (!raw) return [];
    try {
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter(isValidSavedEntry) : [];
    } catch (e) {
      return [];
    }
  }
  function persistSavedDates(list) {
    try {
      storageSet('orrery.savedDates', JSON.stringify(list));
    } catch (e) { /* e.g. quota exceeded — the in-memory list still works for this session */ }
  }

  // ---------- "Today" anchored on the device's local calendar day ----------
  // Stored/indexed data is keyed by UTC calendar day for deterministic day-offset
  // math, but "today" should match the user's own local calendar date, not UTC's
  // — otherwise users far from UTC could see a date that isn't actually today for
  // them. This converts local Y/M/D into the equivalent UTC-midnight timestamp.
  function localTodayUTCMidnight() {
    var now = new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  }

  // ---------- Live data computation via the embedded Astronomy Engine ----------
  var computeGeneration = 0; // incremented on every new computation; lets stale
                              // in-flight computations detect they've been
                              // superseded and stop without corrupting state

  function computeRange(years, onProgress) {
    var myGeneration = ++computeGeneration;
    var center = localTodayUTCMidnight();
    var cy = center.getUTCFullYear(), cm = center.getUTCMonth(), cd = center.getUTCDate();
    // Date.UTC handles calendar arithmetic (leap years, month overflow) correctly,
    // so this is safe rather than hand-rolling 365-day-per-year math.
    var startDate = new Date(Date.UTC(cy - years, cm, cd));
    var endDate = new Date(Date.UTC(cy + years, cm, cd));
    var dayCount = Math.round((endDate - startDate) / 86400000);

    var buffer = new Uint8Array(Math.max(0, dayCount) * BYTES_PER_DAY);
    var view = new DataView(buffer.buffer);

    return new Promise(function (resolve, reject) {
      var i = 0;
      function step() {
        if (myGeneration !== computeGeneration) return; // superseded — quietly stop
        try {
          var end = Math.min(dayCount, i + CHUNK_DAYS);
          for (; i < end; i++) {
            var date = new Date(startDate.getTime() + i * 86400000);
            var off = i * BYTES_PER_DAY;
            for (var b = 0; b < BODIES.length; b++) {
              var body = Astronomy.Body[BODIES[b]];
              var dist = Astronomy.HelioDistance(body, date);
              var lon = Astronomy.EclipticLongitude(body, date);
              view.setUint16(off, Math.round(dist * SCALE.distance), true); off += 2;
              view.setUint16(off, Math.round(lon * SCALE.angle), true); off += 2;
            }
            var moon = Astronomy.MoonPhase(date);
            view.setUint16(off, Math.round(moon * SCALE.moonPhase), true); off += 2;
          }
        } catch (err) {
          reject(err);
          return;
        }
        if (onProgress) onProgress(dayCount === 0 ? 1 : i / dayCount);
        if (i < dayCount) {
          setTimeout(step, 0);
        } else {
          resolve({ startDate: startDate, endDate: endDate, dayCount: dayCount, view: view });
        }
      }
      step();
    });
  }

  // ---------- Live dataset state ----------
  var STATE = null; // { startDate, endDate, dayCount, view } — set once computeRange resolves

  function getDayData(rawIndex) {
    var dayIndex = clamp(Math.round(rawIndex), 0, STATE.dayCount - 1);
    var off = dayIndex * BYTES_PER_DAY;
    var planets = {};
    for (var i = 0; i < BODIES.length; i++) {
      var distRaw = STATE.view.getUint16(off, true); off += 2;
      var angRaw = STATE.view.getUint16(off, true); off += 2;
      planets[BODIES[i]] = {
        distanceAU: distRaw / SCALE.distance,
        angleDeg: angRaw / SCALE.angle
      };
    }
    var moonRaw = STATE.view.getUint16(off, true); off += 2;
    var moonPhaseDeg = moonRaw / SCALE.moonPhase;
    var date = new Date(STATE.startDate.getTime() + dayIndex * 86400000);
    return { dayIndex: dayIndex, date: date, planets: planets, moonPhaseDeg: moonPhaseDeg };
  }

  // ---------- DOM refs ----------
  var yearEl = document.getElementById('year');
  var dateEl = document.getElementById('date');
  var svg = document.getElementById('orrery');
  var scrubCanvas = document.getElementById('scrub');
  var todayBtn = document.getElementById('todayBtn');
  var saveBtn = document.getElementById('saveBtn');
  var moonNorthPath = document.getElementById('moonNorthPath');
  var moonSouthPath = document.getElementById('moonSouthPath');
  var moonNorthPct = document.getElementById('moonNorthPct');
  var moonSouthPct = document.getElementById('moonSouthPct');
  var moonNorthLabel = document.getElementById('moonNorthLabel');
  var moonSouthLabel = document.getElementById('moonSouthLabel');
  var moonRow = document.getElementById('moonRow');
  var rangeLabel = document.getElementById('rangeLabel');

  var settingsBtn = document.getElementById('settingsBtn');
  var settingsPanel = document.getElementById('settingsPanel');
  var savedBtn = document.getElementById('savedBtn');
  var savedPanel = document.getElementById('savedPanel');
  var savedList = document.getElementById('savedList');
  var dateBtn = document.getElementById('dateBtn');
  var datePanel = document.getElementById('datePanel');
  var dateInput = document.getElementById('dateInput');

  var orbitsToggle = document.getElementById('orbitsToggle');
  var labelsToggle = document.getElementById('labelsToggle');
  var compactMoonToggle = document.getElementById('compactMoonToggle');
  var themeToggle = document.getElementById('themeToggle');
  var rangeSelect = document.getElementById('rangeSelect');

  var loadingOverlay = document.getElementById('loadingOverlay');
  var loadingText = document.getElementById('loadingText');
  var loadingBarFill = document.getElementById('loadingBarFill');

  // ---------- Orrery geometry ----------
  var CX = 220, CY = 196, R_MIN = 34, R_MAX = 186;
  var MIN_AU = 0.3, MAX_AU = 30.5;

  var SIZE = {
    Mercury: 3, Venus: 5, Earth: 5.2, Mars: 3.6,
    Jupiter: 9, Saturn: 8.5, Uranus: 6, Neptune: 6
  };

  // Nominal semi-major axis per planet (AU), used only to draw a stable
  // orbit ring. Actual daily distance (used for the planet dot itself)
  // varies slightly with orbital eccentricity, which would make a ring
  // drawn from live distance jitter from day to day, so the ring uses
  // this fixed reference value instead.
  var ORBIT_AU = {
    Mercury: 0.387, Venus: 0.723, Earth: 1.000, Mars: 1.524,
    Jupiter: 5.203, Saturn: 9.537, Uranus: 19.191, Neptune: 30.07
  };

  var planetEls = {};
  var orbitGroup = null;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  function auToRadius(au) {
    var t = clamp((au - MIN_AU) / (MAX_AU - MIN_AU), 0, 1);
    return R_MIN + (R_MAX - R_MIN) * Math.sqrt(t);
  }

  function initOrbitRings() {
    orbitGroup = document.createElementNS(SVG_NS, 'g');
    orbitGroup.setAttribute('id', 'orbitRings');
    for (var i = 0; i < BODIES.length; i++) {
      var name = BODIES[i];
      var ring = document.createElementNS(SVG_NS, 'circle');
      ring.setAttribute('class', 'orbit-ring');
      ring.setAttribute('cx', CX);
      ring.setAttribute('cy', CY);
      ring.setAttribute('r', auToRadius(ORBIT_AU[name]));
      orbitGroup.appendChild(ring);
    }
    svg.appendChild(orbitGroup);
  }

  function initOrrery() {
    for (var i = 0; i < BODIES.length; i++) {
      var name = BODIES[i];
      var g = document.createElementNS(SVG_NS, 'g');
      g.setAttribute('class', 'planet');

      var entry = { ring: null };

      if (name === 'Saturn') {
        var ring = document.createElementNS(SVG_NS, 'ellipse');
        ring.setAttribute('class', 'saturn-ring');
        ring.setAttribute('rx', SIZE.Saturn * 1.9);
        ring.setAttribute('ry', SIZE.Saturn * 0.6);
        g.appendChild(ring);
        entry.ring = ring;
      }

      var circle = document.createElementNS(SVG_NS, 'circle');
      circle.setAttribute('r', SIZE[name]);
      circle.setAttribute('class', 'planet-dot');
      g.appendChild(circle);

      var label = document.createElementNS(SVG_NS, 'text');
      label.setAttribute('class', 'planet-label');
      label.textContent = name;
      g.appendChild(label);

      svg.appendChild(g);
      entry.group = g;
      entry.circle = circle;
      entry.label = label;
      planetEls[name] = entry;
    }
  }

  function updateOrrery(day) {
    for (var i = 0; i < BODIES.length; i++) {
      var name = BODIES[i];
      var p = day.planets[name];
      var r = auToRadius(p.distanceAU);
      var rad = p.angleDeg * Math.PI / 180;
      var x = CX + r * Math.cos(rad);
      // Screen y increases downward, so the sine term is negated here:
      // ecliptic longitude increases counter-clockwise (viewed from ecliptic
      // north, the real direction all planets orbit), and without this flip
      // the y-down screen coordinate system would render that as clockwise.
      var y = CY - r * Math.sin(rad);

      var els = planetEls[name];
      els.circle.setAttribute('cx', x);
      els.circle.setAttribute('cy', y);

      if (els.ring) {
        var ringAngle = (p.angleDeg * 0.4 - 20);
        els.ring.setAttribute('cx', x);
        els.ring.setAttribute('cy', y);
        els.ring.setAttribute('transform', 'rotate(' + ringAngle + ' ' + x + ' ' + y + ')');
      }

      var lr = r + SIZE[name] + 13;
      var lx = CX + lr * Math.cos(rad);
      var ly = CY - lr * Math.sin(rad) + 3;
      els.label.setAttribute('x', lx);
      els.label.setAttribute('y', ly);

      var cosA = Math.cos(rad);
      var anchor = cosA > 0.35 ? 'start' : (cosA < -0.35 ? 'end' : 'middle');
      els.label.setAttribute('text-anchor', anchor);
    }
  }

  // ---------- Moon rendering ----------
  // Moon phase silhouette, built as an explicit polygon (sampled points)
  // rather than SVG arc sweep-flags — sweep-flag direction is notoriously
  // easy to get backwards (this shape previously had exactly that bug: the
  // limb and terminator sides were swapped), whereas a signed x-offset per
  // sampled point is unambiguous: +1 is always screen-right, -1 always
  // screen-left, independent of any arc-traversal-direction reasoning.
  //
  // fraction: 0 = new moon, 0.25 = first quarter (waxing), 0.5 = full,
  // 0.75 = last quarter (waning), 1 = new again.
  //
  // outerSign picks which half-circle is the disc's own visible edge (the
  // "limb"): +1 (right) for the whole waxing half of the cycle, -1 (left)
  // for the whole waning half — this is what makes a Northern-Hemisphere
  // waxing crescent/gibbous lit on the right and a waning one lit on the
  // left (verified against Astronomy.MoonPhase's own waxing/waning sign).
  // innerSign is the terminator's bulge direction; it matches outerSign
  // near new moon (fraction < 0.25 or > 0.75, where the two curves nearly
  // coincide, giving ~0% lit) and opposes it near full moon (where they
  // trace complementary halves, giving ~100% lit).
  function moonPathD(cx, cy, r, fraction, segments) {
    segments = segments || 48;
    var f = fraction - Math.floor(fraction);
    var theta = f * 2 * Math.PI;
    var xRadius = Math.abs(Math.cos(theta)) * r;
    var outerSign = f < 0.5 ? 1 : -1;
    var innerSign = (f < 0.25 || f > 0.75) ? outerSign : -outerSign;

    var points = [];
    var i, t, y, x;
    // Outer boundary: the limb half-circle, top (-r) to bottom (+r).
    for (i = 0; i <= segments; i++) {
      t = i / segments;
      y = -r + t * (2 * r);
      x = outerSign * Math.sqrt(Math.max(r * r - y * y, 0));
      points.push([cx + x, cy + y]);
    }
    // Inner boundary: the terminator ellipse arc, bottom back to top,
    // closing the polygon.
    for (i = 0; i <= segments; i++) {
      t = i / segments;
      y = r - t * (2 * r);
      var norm = 1 - (y / r) * (y / r);
      x = innerSign * xRadius * Math.sqrt(Math.max(norm, 0));
      points.push([cx + x, cy + y]);
    }

    var d = 'M ' + points[0][0] + ' ' + points[0][1];
    for (i = 1; i < points.length; i++) {
      d += ' L ' + points[i][0] + ' ' + points[i][1];
    }
    return d + ' Z';
  }

  function updateMoon(day) {
    var fraction = (day.moonPhaseDeg % 360) / 360;
    var d = moonPathD(40, 40, 28, fraction);
    moonNorthPath.setAttribute('d', d);
    moonSouthPath.setAttribute('d', d);

    var illumPct = Math.round((1 - Math.cos(fraction * 2 * Math.PI)) / 2 * 100);
    moonNorthPct.textContent = illumPct + '% illuminated';
    moonSouthPct.textContent = illumPct + '% illuminated';
  }

  function updateMoonLabels() {
    var compact = moonRow.classList.contains('compact-moon');
    moonNorthLabel.textContent = compact ? moonNorthLabel.getAttribute('data-letter') : moonNorthLabel.getAttribute('data-full');
    moonSouthLabel.textContent = compact ? moonSouthLabel.getAttribute('data-letter') : moonSouthLabel.getAttribute('data-full');
  }

  // ---------- Header ----------
  var weekdayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });
  var monthDayFmt = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  var savedDateFmt = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

  function updateHeader(day) {
    yearEl.textContent = String(day.date.getUTCFullYear());
    dateEl.textContent = weekdayFmt.format(day.date) + ', ' + monthDayFmt.format(day.date);
  }

  // ---------- Scrub timeline ----------
  var PX_PER_DAY = 7;
  var ctx = scrubCanvas.getContext('2d');
  var dpr = window.devicePixelRatio || 1;
  var cssWidth = 0, cssHeight = 64;

  function resizeCanvas() {
    cssWidth = scrubCanvas.clientWidth;
    scrubCanvas.width = Math.round(cssWidth * dpr);
    scrubCanvas.height = Math.round(cssHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  var monthAbbrFmt = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });

  // Computed-style lookups force a style recalc, so read them once per theme
  // change instead of on every drag/wheel frame.
  var scrubStyle = null;
  function refreshScrubStyle() {
    var cs = getComputedStyle(document.body);
    scrubStyle = {
      tickMajor: cs.getPropertyValue('--tick-major').trim(),
      tickMinor: cs.getPropertyValue('--tick-minor').trim(),
      tickLabel: cs.getPropertyValue('--tick-label').trim(),
      brass: cs.getPropertyValue('--brass').trim(),
      font: '11px ' + cs.fontFamily
    };
  }

  function drawScrub(dayIndexFloat) {
    if (!STATE) return;
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    var centerX = cssWidth / 2;
    var visibleDays = Math.ceil(cssWidth / 2 / PX_PER_DAY) + 2;
    var roundedCenter = Math.round(dayIndexFloat);

    if (!scrubStyle) refreshScrubStyle();
    var tickMajor = scrubStyle.tickMajor;
    var tickMinor = scrubStyle.tickMinor;
    var tickLabel = scrubStyle.tickLabel;
    var brass = scrubStyle.brass;

    ctx.font = scrubStyle.font;
    ctx.textAlign = 'center';

    for (var offset = -visibleDays; offset <= visibleDays; offset++) {
      var dayIdx = roundedCenter + offset;
      if (dayIdx < 0 || dayIdx >= STATE.dayCount) continue;
      var screenX = centerX + (dayIdx - dayIndexFloat) * PX_PER_DAY;
      if (screenX < -10 || screenX > cssWidth + 10) continue;

      var date = new Date(STATE.startDate.getTime() + dayIdx * 86400000);
      var isMonthStart = date.getUTCDate() === 1;
      var tickH = isMonthStart ? 20 : 8;

      ctx.strokeStyle = isMonthStart ? tickMajor : tickMinor;
      ctx.lineWidth = isMonthStart ? 1.2 : 1;
      ctx.beginPath();
      ctx.moveTo(screenX, cssHeight - 14);
      ctx.lineTo(screenX, cssHeight - 14 - tickH);
      ctx.stroke();

      if (isMonthStart) {
        ctx.fillStyle = tickLabel;
        var label = monthAbbrFmt.format(date);
        if (date.getUTCMonth() === 0) label += ' ' + date.getUTCFullYear();
        ctx.fillText(label, screenX, cssHeight - 14 - tickH - 6);
      }
    }

    ctx.strokeStyle = brass;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(centerX, 2);
    ctx.lineTo(centerX, cssHeight - 4);
    ctx.stroke();
  }

  // ---------- Render loop ----------
  function todayIndex() {
    var t = localTodayUTCMidnight();
    return clamp(Math.round((t - STATE.startDate) / 86400000), 0, STATE.dayCount - 1);
  }

  var dayIndexState = 0;
  var rafPending = false;

  // When set, rendering shows this frozen snapshot instead of the live dataset —
  // used to "peek" at a saved date that falls outside the currently computed
  // range. Any scrub/keyboard/Today/date-picker interaction clears it again.
  var viewingOverride = null;

  function renderAll() {
    if (!STATE) return;
    var day = viewingOverride || getDayData(dayIndexState);
    updateHeader(day);
    updateOrrery(day);
    updateMoon(day);
    drawScrub(dayIndexState);
  }

  function requestRender() {
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(function () {
        rafPending = false;
        renderAll();
      });
    }
  }

  // ---------- Interaction: drag, wheel, keyboard ----------
  var isDragging = false, dragStartX = 0, dragStartIndex = 0;

  scrubCanvas.addEventListener('pointerdown', function (e) {
    if (!STATE) return;
    isDragging = true;
    viewingOverride = null;
    dragStartX = e.clientX;
    dragStartIndex = dayIndexState;
    if (scrubCanvas.setPointerCapture) {
      try { scrubCanvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
    scrubCanvas.classList.add('dragging');
  });

  scrubCanvas.addEventListener('pointermove', function (e) {
    if (!isDragging || !STATE) return;
    var dx = e.clientX - dragStartX;
    dayIndexState = clamp(dragStartIndex - dx / PX_PER_DAY, 0, STATE.dayCount - 1);
    requestRender();
  });

  function endDrag() {
    if (!isDragging) return;
    isDragging = false;
    dayIndexState = Math.round(dayIndexState);
    scrubCanvas.classList.remove('dragging');
    requestRender();
  }
  scrubCanvas.addEventListener('pointerup', endDrag);
  scrubCanvas.addEventListener('pointercancel', endDrag);

  var wheelSnapTimer = null;
  scrubCanvas.addEventListener('wheel', function (e) {
    if (!STATE) return;
    e.preventDefault();
    viewingOverride = null;
    var delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    dayIndexState = clamp(dayIndexState + delta / 30, 0, STATE.dayCount - 1);
    requestRender();
    // Snap to a whole day once scrolling settles, like endDrag does, so the
    // centre line lands on a tick and arrow keys step from a real day.
    clearTimeout(wheelSnapTimer);
    wheelSnapTimer = setTimeout(function () {
      dayIndexState = Math.round(dayIndexState);
      requestRender();
    }, 150);
  }, { passive: false });

  scrubCanvas.addEventListener('keydown', function (e) {
    if (!STATE) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); // don't also scroll the page
      viewingOverride = null;
      var step = e.key === 'ArrowLeft' ? -1 : 1;
      dayIndexState = clamp(Math.round(dayIndexState) + step, 0, STATE.dayCount - 1);
      requestRender();
    }
  });

  todayBtn.addEventListener('click', function () {
    if (!STATE) return;
    viewingOverride = null;
    dayIndexState = todayIndex();
    requestRender();
  });

  window.addEventListener('resize', function () {
    resizeCanvas();
    if (STATE) requestRender();
  });

  // ---------- Generalized popover manager (Settings, Saved, Date) ----------
  var popovers = [];

  function registerPopover(btn, panel, onOpen) {
    var wrap = btn.closest ? btn.closest('.popover-wrap') : btn.parentElement;
    var entry = { btn: btn, panel: panel, wrap: wrap, onOpen: onOpen };
    popovers.push(entry);

    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (panel.classList.contains('open')) {
        closePopover(entry);
      } else {
        closeAllPopovers();
        openPopover(entry);
      }
    });

    return entry;
  }

  function openPopover(entry) {
    entry.panel.hidden = false;
    entry.panel.classList.add('open');
    entry.btn.setAttribute('aria-expanded', 'true');
    if (entry.onOpen) entry.onOpen();
  }

  function closePopover(entry) {
    entry.panel.hidden = true;
    entry.panel.classList.remove('open');
    entry.btn.setAttribute('aria-expanded', 'false');
  }

  function closeAllPopovers() {
    for (var i = 0; i < popovers.length; i++) closePopover(popovers[i]);
  }

  document.addEventListener('click', function (e) {
    for (var i = 0; i < popovers.length; i++) {
      var entry = popovers[i];
      if (entry.panel.classList.contains('open') && entry.wrap && !entry.wrap.contains(e.target)) {
        closePopover(entry);
      }
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var lastBtn = null;
    for (var i = 0; i < popovers.length; i++) {
      if (popovers[i].panel.classList.contains('open')) {
        lastBtn = popovers[i].btn;
        closePopover(popovers[i]);
      }
    }
    if (lastBtn) lastBtn.focus();
  });

  // ---------- Saved dates list ----------
  function renderSavedList() {
    var list = loadSavedDates();
    while (savedList.firstChild) savedList.removeChild(savedList.firstChild);

    if (list.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'saved-empty';
      empty.textContent = 'No saved dates yet.';
      savedList.appendChild(empty);
      return;
    }

    list.forEach(function (entry) {
      var row = document.createElement('div');
      row.className = 'saved-row';

      var rowDateBtn = document.createElement('button');
      rowDateBtn.type = 'button';
      rowDateBtn.className = 'saved-row-date';
      var d = new Date(entry.dateKey + 'T00:00:00Z');
      rowDateBtn.textContent = savedDateFmt.format(d);
      rowDateBtn.addEventListener('click', function () {
        viewSavedEntry(entry);
      });

      var removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'saved-row-remove';
      removeBtn.setAttribute('aria-label', 'Remove saved date');
      removeBtn.textContent = '\u00d7';
      removeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var updated = loadSavedDates().filter(function (x) { return x.id !== entry.id; });
        persistSavedDates(updated);
        renderSavedList();
      });

      row.appendChild(rowDateBtn);
      row.appendChild(removeBtn);
      savedList.appendChild(row);
    });
  }

  function viewSavedEntry(entry) {
    var entryDate = new Date(entry.dateKey + 'T00:00:00Z');
    if (STATE && entryDate >= STATE.startDate && entryDate < STATE.endDate) {
      // Falls inside the currently computed range: do a normal jump so the
      // scrub timeline and further interaction stay fully live/interactive.
      viewingOverride = null;
      dayIndexState = clamp(Math.round((entryDate - STATE.startDate) / 86400000), 0, STATE.dayCount - 1);
    } else {
      // Outside the currently computed range: show the frozen snapshot
      // directly rather than requiring a full range recompute just to view it.
      viewingOverride = { date: entryDate, planets: entry.planets, moonPhaseDeg: entry.moonPhaseDeg };
    }
    requestRender();
    closeAllPopovers();
  }

  saveBtn.addEventListener('click', function () {
    var day = viewingOverride || (STATE ? getDayData(dayIndexState) : null);
    if (!day) return;

    var dateKey = day.date.toISOString().slice(0, 10);
    var list = loadSavedDates().filter(function (e) { return e.dateKey !== dateKey; });
    list.unshift({
      id: dateKey + '-' + Date.now(),
      dateKey: dateKey,
      planets: day.planets,
      moonPhaseDeg: day.moonPhaseDeg,
      savedAt: Date.now()
    });
    persistSavedDates(list);

    if (saveBtn._feedbackTimer) clearTimeout(saveBtn._feedbackTimer);
    saveBtn.textContent = 'Saved';
    saveBtn._feedbackTimer = setTimeout(function () {
      saveBtn.textContent = 'Save';
      saveBtn._feedbackTimer = null;
    }, 1200);
  });

  // ---------- Date picker popover ----------
  function dateStr(d) { return d.toISOString().slice(0, 10); }

  function onDatePanelOpen() {
    if (!STATE) return;
    dateInput.min = dateStr(STATE.startDate);
    dateInput.max = dateStr(new Date(STATE.endDate.getTime() - 86400000));
    var current = viewingOverride || getDayData(dayIndexState);
    dateInput.value = dateStr(current.date);
  }

  dateInput.addEventListener('change', function () {
    if (!STATE || !dateInput.value) return;
    var picked = new Date(dateInput.value + 'T00:00:00Z');
    if (isNaN(picked.getTime())) return;
    viewingOverride = null;
    dayIndexState = clamp(Math.round((picked - STATE.startDate) / 86400000), 0, STATE.dayCount - 1);
    requestRender();
    closeAllPopovers();
  });

  // ---------- Settings ----------
  var themeColorMeta = document.querySelector('meta[name="theme-color"]');
  function applyThemeColorMeta(light) {
    if (themeColorMeta) themeColorMeta.setAttribute('content', light ? '#f1ede3' : '#0a0a0a');
  }

  orbitsToggle.addEventListener('change', function () {
    svg.classList.toggle('hide-orbits', !orbitsToggle.checked);
    saveBoolSetting('orrery.showOrbits', orbitsToggle.checked);
  });

  labelsToggle.addEventListener('change', function () {
    svg.classList.toggle('hide-labels', !labelsToggle.checked);
    saveBoolSetting('orrery.showLabels', labelsToggle.checked);
  });

  compactMoonToggle.addEventListener('change', function () {
    moonRow.classList.toggle('compact-moon', compactMoonToggle.checked);
    updateMoonLabels();
    saveBoolSetting('orrery.smallMoon', compactMoonToggle.checked);
  });

  themeToggle.addEventListener('change', function () {
    document.documentElement.classList.toggle('theme-light', themeToggle.checked);
    saveBoolSetting('orrery.lightMode', themeToggle.checked);
    applyThemeColorMeta(themeToggle.checked);
    scrubStyle = null;
    requestRender();
  });

  // ---------- Loading overlay ----------
  function showLoading(text) {
    loadingText.textContent = text || 'Calculating planetary positions\u2026';
    loadingBarFill.style.width = '0%';
    loadingOverlay.classList.add('visible');
  }
  function updateLoadingProgress(frac) {
    loadingBarFill.style.width = Math.round(clamp(frac, 0, 1) * 100) + '%';
  }
  function hideLoading() {
    loadingOverlay.classList.remove('visible');
  }
  function showLoadingError(msg, autoHideMs) {
    loadingText.textContent = msg;
    loadingOverlay.classList.add('visible');
    if (autoHideMs) setTimeout(hideLoading, autoHideMs);
  }

  function updateRangeLabel() {
    if (!STATE) return;
    var endDisplay = new Date(STATE.endDate.getTime() - 86400000);
    rangeLabel.textContent = dateStr(STATE.startDate) + ' \u2013 ' + dateStr(endDisplay);
  }

  // ---------- Range setting: recompute the whole dataset ----------
  var currentRangeYears = null; // range of the dataset currently in STATE

  function applyNewRange(years, preserveDate) {
    var previousDate = null;
    if (preserveDate) {
      if (viewingOverride) previousDate = viewingOverride.date;
      else if (STATE) previousDate = getDayData(dayIndexState).date;
    }

    rangeSelect.disabled = true;
    showLoading();

    computeRange(years, updateLoadingProgress).then(function (result) {
      STATE = result;
      currentRangeYears = years;
      updateRangeLabel();

      viewingOverride = null;
      if (previousDate && previousDate >= STATE.startDate && previousDate < STATE.endDate) {
        dayIndexState = clamp(Math.round((previousDate - STATE.startDate) / 86400000), 0, STATE.dayCount - 1);
      } else {
        dayIndexState = todayIndex();
      }

      rangeSelect.disabled = false;
      hideLoading();
      resizeCanvas();
      renderAll();
    }).catch(function () {
      // The previous dataset is still intact, so restore its setting and let
      // the error clear itself instead of leaving the overlay stuck on screen.
      rangeSelect.disabled = false;
      if (currentRangeYears !== null) {
        rangeSelect.value = String(currentRangeYears);
        saveRangeYears(currentRangeYears);
      }
      showLoadingError('Could not compute that range. Please try again.', 3000);
    });
  }

  rangeSelect.addEventListener('change', function () {
    var years = parseInt(rangeSelect.value, 10);
    if (VALID_RANGES.indexOf(years) === -1) return;
    saveRangeYears(years);
    applyNewRange(years, true);
  });

  // ---------- Init ----------
  var initialOrbits = loadBoolSetting('orrery.showOrbits', true);
  var initialLabels = loadBoolSetting('orrery.showLabels', true);
  var initialSmallMoon = loadBoolSetting('orrery.smallMoon', false);
  var initialLightMode = loadBoolSetting('orrery.lightMode', false);
  var initialRangeYears = loadRangeYears();

  orbitsToggle.checked = initialOrbits;
  labelsToggle.checked = initialLabels;
  compactMoonToggle.checked = initialSmallMoon;
  themeToggle.checked = initialLightMode;
  rangeSelect.value = String(initialRangeYears);

  document.documentElement.classList.toggle('theme-light', initialLightMode);
  applyThemeColorMeta(initialLightMode);

  registerPopover(settingsBtn, settingsPanel);
  registerPopover(savedBtn, savedPanel, renderSavedList);
  registerPopover(dateBtn, datePanel, onDatePanelOpen);

  initOrbitRings();
  initOrrery();
  svg.classList.toggle('hide-orbits', !initialOrbits);
  svg.classList.toggle('hide-labels', !initialLabels);
  moonRow.classList.toggle('compact-moon', initialSmallMoon);
  updateMoonLabels();
  resizeCanvas();

  if (typeof Astronomy === 'undefined' || typeof Astronomy.HelioDistance !== 'function') {
    showLoadingError('Could not load the astronomy engine. Please reload the page.');
  } else {
    showLoading();
    rangeSelect.disabled = true;
    computeRange(initialRangeYears, updateLoadingProgress).then(function (result) {
      STATE = result;
      currentRangeYears = initialRangeYears;
      updateRangeLabel();
      dayIndexState = todayIndex();
      rangeSelect.disabled = false;
      hideLoading();
      renderAll();
    }).catch(function () {
      rangeSelect.disabled = false;
      showLoadingError('Something went wrong computing planetary data. Please reload the page.');
    });
  }
})();
