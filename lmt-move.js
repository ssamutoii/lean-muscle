// Lean Muscle: GPS tracking for runs, walks and rides, and Bluetooth heart-rate sensors.
// Works in the browser with no app store build. GPS needs the screen on; Bluetooth needs Chrome on Android or a computer.
(function () {
  const R = 6371008.8, rad = d => d * Math.PI / 180;
  function dist(a, b) {
    const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  const fire = () => { try { window.dispatchEvent(new Event('lmt-move')); } catch (e) {} };
  const KEY = 'lmt-run', MAXV = { run: 9, walk: 4, cycle: 25 };

  // ---------- platform helpers, the same on iPhone and Android ----------
  const UA = navigator.userAgent || '', IOS = /iPad|iPhone|iPod/.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
  // Keep the screen on: Screen Wake Lock where it works (Android, iOS 18.4+ home-screen apps), otherwise a tiny silent looping video.
  const awake = { want: 0, lock: null, vid: null };
  async function awakeOn() {
    awake.want++;
    try { if (navigator.wakeLock && !awake.lock) { awake.lock = await navigator.wakeLock.request('screen'); awake.lock.addEventListener('release', () => { awake.lock = null; }); return; } if (awake.lock) return; } catch (e) { awake.lock = null; }
    try {
      if (!awake.vid) { const v = document.createElement('video'); v.src = 'media/awake.mp4'; v.muted = true; v.loop = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.setAttribute('muted', ''); v.setAttribute('aria-hidden', 'true'); v.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0.01;pointer-events:none;left:0;bottom:0'; document.body.appendChild(v); awake.vid = v; }
      const pr = awake.vid.play(); if (pr && pr.catch) pr.catch(() => {});
    } catch (e) {}
  }
  function awakeOff(all) {
    awake.want = all ? 0 : Math.max(0, awake.want - 1); if (awake.want) return;
    try { awake.lock && awake.lock.release(); } catch (e) {} awake.lock = null;
    try { awake.vid && awake.vid.pause(); } catch (e) {}
  }
  // iPhone drops the wake lock when you leave the app; take it again on return or on the next tap.
  const reAwake = () => { if (awake.want && !awake.lock) { awake.want--; awakeOn(); } };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reAwake(); });
  document.addEventListener('pointerdown', reAwake, { passive: true });
  // Sound for timers: iPhone only plays Web Audio after a tap, so unlock it on the first touch.
  let actx = null;
  const unlock = () => { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); const b = actx.createBuffer(1, 1, 22050), src = actx.createBufferSource(); src.buffer = b; src.connect(actx.destination); src.start(0); } catch (e) {} };
  ['pointerdown', 'touchend'].forEach(t => document.addEventListener(t, function once() { unlock(); document.removeEventListener(t, once); }, { passive: true }));
  function beep() {
    try { navigator.vibrate && navigator.vibrate([250, 120, 250]); } catch (e) {}
    try { const c = actx || (actx = new (window.AudioContext || window.webkitAudioContext)()); if (c.state === 'suspended') c.resume(); [0, 0.32].forEach(t0 => { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = 880; o.connect(g); g.connect(c.destination); g.gain.setValueAtTime(0.0001, c.currentTime + t0); g.gain.exponentialRampToValueAtTime(0.25, c.currentTime + t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + t0 + 0.28); o.start(c.currentTime + t0); o.stop(c.currentTime + t0 + 0.3); }); } catch (e) {}
  }
  // Save a file: the share sheet on iPhone (home-screen apps can't download), a normal download elsewhere.
  async function saveFile(name, text, type) {
    const blob = new Blob([text], { type });
    try { if (IOS && navigator.canShare) { const f = new File([blob], name, { type }); if (navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: name }); return 'shared'; } } } catch (e) { if (e && e.name === 'AbortError') return 'cancelled'; }
    try { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); return 'downloaded'; } catch (e) { return 'failed'; }
  }

  // ---------- heart rate ----------
  const hr = { dev: null, ch: null, bpm: null, name: '', state: 'off', err: '', buf: [], last: 0, retry: 0 };
  try { const b = JSON.parse(localStorage.getItem('lmt-hrbuf') || '[]'); if (Array.isArray(b)) hr.buf = b.filter(x => Date.now() - x[0] < 6 * 36e5); } catch (e) {}
  const saveBuf = () => { try { localStorage.setItem('lmt-hrbuf', JSON.stringify(hr.buf.slice(-4000))); } catch (e) {} };
  function onHr(ev) {
    const v = ev.target.value, flags = v.getUint8(0), bpm = flags & 1 ? v.getUint16(1, true) : v.getUint8(1);
    if (!(bpm > 25 && bpm < 240)) return;
    hr.bpm = bpm; hr.last = Date.now();
    const b = hr.buf, t = Date.now();
    if (!b.length || t - b[b.length - 1][0] >= 2000) { b.push([t, bpm]); if (b.length % 15 === 0) saveBuf(); }
    fire();
  }
  async function attach() {
    const srv = await hr.dev.gatt.connect(), s = await srv.getPrimaryService('heart_rate'), ch = await s.getCharacteristic('heart_rate_measurement');
    ch.addEventListener('characteristicvaluechanged', onHr); await ch.startNotifications();
    hr.ch = ch; hr.state = 'on'; hr.err = ''; hr.retry = 0; fire();
  }
  const HR = {
    supported: () => !!(navigator.bluetooth && navigator.bluetooth.requestDevice),
    status: () => ({ state: hr.state, bpm: hr.state === 'on' && Date.now() - hr.last < 8000 ? hr.bpm : null, name: hr.name, err: hr.err }),
    async connect() {
      if (!HR.supported()) { hr.err = 'unsupported'; fire(); return false; }
      try {
        hr.state = 'pairing'; hr.err = ''; fire();
        hr.dev = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
        hr.name = hr.dev.name || 'Heart-rate sensor';
        hr.dev.addEventListener('gattserverdisconnected', () => {
          if (hr.state === 'off') return; hr.state = 'lost'; fire();
          const again = () => { if (hr.state !== 'lost' || hr.retry++ > 20) return; attach().catch(() => setTimeout(again, 3000)); };
          setTimeout(again, 1500);
        });
        await attach(); return true;
      } catch (e) { hr.state = 'off'; hr.err = e && e.name === 'NotFoundError' ? '' : 'Couldn’t connect. Check the sensor is broadcasting heart rate and try again.'; fire(); return false; }
    },
    disconnect() { hr.state = 'off'; try { hr.dev && hr.dev.gatt.connected && hr.dev.gatt.disconnect(); } catch (e) {} hr.bpm = null; saveBuf(); fire(); },
    // Average and max between two times, plus 5-second samples for charts and export.
    between(t0, t1) {
      const s = hr.buf.filter(x => x[0] >= t0 && x[0] <= t1); if (s.length < 5) return null;
      const avg = Math.round(s.reduce((a, x) => a + x[1], 0) / s.length), max = Math.max(...s.map(x => x[1]));
      return { avg, max, n: s.length };
    },
    samples: (t0, t1) => hr.buf.filter(x => x[0] >= t0 && x[0] <= t1)
  };

  // ---------- GPS ----------
  let run = null, watch = null;
  try { run = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
  const persist = () => { try { run ? localStorage.setItem(KEY, JSON.stringify(run)) : localStorage.removeItem(KEY); } catch (e) {} };
  const now = () => Date.now();
  const moving = r => (r.paused ? r.pausedAt : now()) - r.t0 - r.pauseMs;
  let locked = false;
  function lock(on) { if (on && !locked) { locked = true; awakeOn(); } else if (!on && locked) { locked = false; awakeOff(); } }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && run && !run.paused && run.gps && watch == null) startWatch(); });

  function onPos(p) {
    if (!run) return;
    const c = p.coords, pt = [+c.latitude.toFixed(6), +c.longitude.toFixed(6)], t = p.timestamp || now();
    run.acc = Math.round(c.accuracy); run.fix = true;
    if (run.paused || c.accuracy > 35) { fire(); return; }
    const pts = run.pts, last = pts[pts.length - 1];
    if (!last) { pts.push([pt[0], pt[1], t, 0]); persist(); fire(); return; }
    const d = dist(last, pt), dt = (t - last[2]) / 1000;
    if (d < Math.max(4, c.accuracy * 0.4)) { fire(); return; }
    if (dt > 0 && d / dt > (MAXV[run.type] || 12)) { run.jumps = (run.jumps || 0) + 1; if (run.jumps < 4) { fire(); return; } }
    run.jumps = 0; if (dt > 30) run.gap = true;
    const before = run.dist; run.dist += d; pts.push([pt[0], pt[1], t, Math.round(run.dist)]);
    for (let km = Math.floor(before / 1000) + 1; km <= Math.floor(run.dist / 1000); km++) {
      const f = (km * 1000 - before) / d, at = last[2] + f * (t - last[2]), mv = at - run.t0 - run.pauseMs;
      run.splits.push(Math.round(mv / 1000) - run.splits.reduce((a, s) => a + s, 0));
    }
    if (pts.length % 5 === 0) persist(); fire();
  }
  function onErr(e) { if (!run) return; run.gpsErr = e.code === 1 ? 'denied' : 'weak'; fire(); }
  function startWatch() { if (!navigator.geolocation) { run.gpsErr = 'none'; return; } watch = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 }); }
  function stopWatch() { if (watch != null) navigator.geolocation.clearWatch(watch); watch = null; }

  // Keep the route light for saving: drop points that sit on a straight line (within 3 m), max 600 points.
  function simplify(pts) {
    if (pts.length < 3) return pts;
    const keep = new Array(pts.length).fill(false); keep[0] = keep[pts.length - 1] = true;
    const off = (p, a, b) => { const ab = dist(a, b); if (ab < 0.5) return dist(p, a); const s = (dist(a, p) + dist(p, b) + ab) / 2; return 2 * Math.sqrt(Math.max(0, s * (s - ab) * (s - dist(a, p)) * (s - dist(p, b)))) / ab; };
    const go = (i, j, tol) => { let m = -1, mi = 0; for (let k = i + 1; k < j; k++) { const d = off(pts[k], pts[i], pts[j]); if (d > m) { m = d; mi = k; } } if (m > tol) { keep[mi] = true; go(i, mi, tol); go(mi, j, tol); } };
    let tol = 3, out; do { keep.fill(false); keep[0] = keep[pts.length - 1] = true; go(0, pts.length - 1, tol); out = pts.filter((_, i) => keep[i]); tol *= 1.6; } while (out.length > 600);
    return out;
  }

  const RUN = {
    active: () => run,
    start(type, gps) {
      run = { type, gps: !!gps, t0: now(), pauseMs: 0, paused: false, pausedAt: 0, dist: 0, pts: [], splits: [], acc: null, fix: false };
      persist(); lock(true); if (gps) startWatch(); fire();
    },
    pause() { if (!run || run.paused) return; run.paused = true; run.pausedAt = now(); persist(); fire(); },
    resume() { if (!run || !run.paused) return; run.pauseMs += now() - run.pausedAt; run.paused = false; const l = run.pts[run.pts.length - 1]; if (l) run.pts.push([l[0], l[1], now(), l[3], 1]); persist(); fire(); },
    stats() {
      if (!run) return null;
      const sec = Math.max(0, Math.round(moving(run) / 1000)), km = run.dist / 1000, P = run.pts;
      let cur = null; // pace over the last ~250 m
      for (let i = P.length - 2; i >= 0; i--) { const dd = run.dist - P[i][3]; if (dd >= 250) { const dt = (P[P.length - 1][2] - P[i][2]) / 1000; cur = dt > 0 ? dt / (dd / 1000) : null; break; } }
      return { sec, dist: Math.round(run.dist), avgPace: km > 0.05 ? sec / km : null, curPace: cur, splits: run.splits.slice(), acc: run.acc, fix: run.fix, err: run.gpsErr || '', paused: run.paused, gap: !!run.gap, pts: P };
    },
    finish() {
      if (!run) return null; if (run.paused) RUN.resume();
      const s = RUN.stats(), t1 = now(), out = { id: run.t0, ts: new Date(run.t0).toISOString(), end: new Date(t1).toISOString(), type: run.type, sec: s.sec, dist: run.gps ? Math.round(run.dist) : 0, splits: run.splits, route: run.gps ? simplify(run.pts.map(p => [p[0], p[1], Math.round((p[2] - run.t0) / 1000), p[3]])) : [], gps: run.gps, gap: !!run.gap };
      const h = HR.between(run.t0, t1); if (h) out.hr = h;
      RUN.discard(); return out;
    },
    discard() { stopWatch(); run = null; persist(); lock(false); fire(); },
    resumeWatch() { if (run && run.gps && watch == null) { startWatch(); lock(true); } }
  };

  // Route drawing as an SVG path (no map tiles, so it works offline and sends your location nowhere).
  function routeSvg(pts, w, h, opt) {
    opt = opt || {}; if (!pts || pts.length < 2) return '';
    const lat0 = pts[0][0], kx = Math.cos(rad(lat0)), xs = pts.map(p => p[1] * kx), ys = pts.map(p => -p[0]);
    const mnx = Math.min(...xs), mxx = Math.max(...xs), mny = Math.min(...ys), mxy = Math.max(...ys), pad = 14;
    const sc = Math.min((w - pad * 2) / Math.max(1e-9, mxx - mnx), (h - pad * 2) / Math.max(1e-9, mxy - mny));
    const ox = (w - (mxx - mnx) * sc) / 2, oy = (h - (mxy - mny) * sc) / 2;
    const P = xs.map((x, i) => [((x - mnx) * sc + ox).toFixed(1), ((ys[i] - mny) * sc + oy).toFixed(1)]);
    const d = 'M' + P.map(p => p.join(',')).join('L'), a = P[0], b = P[P.length - 1], c = opt.color || '#c6f432';
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" style="display:block" xmlns="http://www.w3.org/2000/svg"><path d="${d}" fill="none" stroke="${c}" stroke-opacity=".25" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="${c}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${a[0]}" cy="${a[1]}" r="6" fill="#0c110a" stroke="${c}" stroke-width="3"/><circle cx="${b[0]}" cy="${b[1]}" r="7" fill="${c}"/></svg>`;
  }

  // TCX file that Strava, Garmin Connect and most training apps can import.
  function tcx(c) {
    const sport = c.type === 'cycle' ? 'Biking' : c.type === 'run' ? 'Running' : 'Other', t0 = Date.parse(c.ts);
    const hrs = HR.samples(t0, Date.parse(c.end || c.ts) + 1);
    const hrAt = t => { let b = null; for (const s of hrs) { if (s[0] > t) break; b = s[1]; } return b; };
    const tp = (c.route || []).map(p => { const t = t0 + p[2] * 1000, h = hrAt(t); return `<Trackpoint><Time>${new Date(t).toISOString()}</Time><Position><LatitudeDegrees>${p[0]}</LatitudeDegrees><LongitudeDegrees>${p[1]}</LongitudeDegrees></Position><DistanceMeters>${p[3]}</DistanceMeters>${h ? `<HeartRateBpm><Value>${h}</Value></HeartRateBpm>` : ''}</Trackpoint>`; }).join('');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="${sport}"><Id>${c.ts}</Id><Lap StartTime="${c.ts}"><TotalTimeSeconds>${c.sec}</TotalTimeSeconds><DistanceMeters>${c.dist || 0}</DistanceMeters><Calories>${c.kcal || 0}</Calories>${c.hr ? `<AverageHeartRateBpm><Value>${c.hr.avg}</Value></AverageHeartRateBpm><MaximumHeartRateBpm><Value>${c.hr.max}</Value></MaximumHeartRateBpm>` : ''}<Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod><Track>${tp}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
  }

  const pace = s => { if (!(s > 0 && isFinite(s) && s < 3600)) return '–:––'; const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
  window.LMTMove = { HR, RUN, routeSvg, tcx, dist, simplify, pace, IOS, awakeOn, awakeOff, beep, saveFile, standalone: () => !!(navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches)) };
})();
