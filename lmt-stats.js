// Lean Muscle: week/month analytics, muscle volume, balance and calorie estimates.
// Pure functions over the saved data so they can be tested outside the app.
(function () {
  const TZ = 'Australia/Melbourne';
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const day = ts => fmt.format(new Date(ts));                         // 'YYYY-MM-DD' in Melbourne
  const dUTC = s => new Date(s + 'T00:00:00Z');
  const add = (s, n) => new Date(dUTC(s).getTime() + n * 864e5).toISOString().slice(0, 10);
  const between = (a, b) => Math.round((dUTC(b) - dUTC(a)) / 864e5);
  const monday = s => add(s, -((dUTC(s).getUTCDay() + 6) % 7));

  const SRC = {
    dose: ['Weekly sets and muscle growth, dose-response meta-analysis', 'https://pubmed.ncbi.nlm.nih.gov/27433992/'],
    volume: ['Training volume and growth, 2024 meta-regression (counts indirect sets as half)', 'https://sportrxiv.org/index.php/server/preprint/view/460'],
    freq: ['Training each muscle twice a week, meta-analysis', 'https://pubmed.ncbi.nlm.nih.gov/27102172/'],
    met: ['2024 Adult Compendium of Physical Activities (energy cost of exercise)', 'https://pubmed.ncbi.nlm.nih.gov/38242596/'],
    keytel: ['Calories from heart rate (Keytel et al. 2005)', 'https://pubmed.ncbi.nlm.nih.gov/15966347/'],
    hrmax: ['Age-predicted maximum heart rate (Tanaka et al. 2001)', 'https://pubmed.ncbi.nlm.nih.gov/11153730/']
  };

  const MUSCLES = ['Chest', 'Front delts', 'Side delts', 'Rear delts', 'Upper back', 'Lats', 'Biceps', 'Triceps', 'Forearms', 'Abs', 'Quads', 'Hamstrings', 'Glutes', 'Calves'];
  const PUSH = ['Chest', 'Front delts', 'Triceps'], PULL = ['Lats', 'Upper back', 'Rear delts', 'Biceps'];

  // A set counts 1 for the muscles named first on the exercise and 0.5 for the rest.
  function weights(mus, muscles) {
    const out = {};
    String(mus || '').split('·').forEach((seg, i) => muscles(seg).forEach(m => { out[m] = Math.max(out[m] || 0, i === 0 ? 1 : 0.5); }));
    return out;
  }
  const primary = (mus, muscles) => Object.entries(weights(mus, muscles)).filter(([, w]) => w === 1).map(([m]) => m);

  function setsByMuscle(history, EX, muscles, from, to) {
    const out = {};
    history.forEach(h => {
      const d = h.melIso ? h.melIso.slice(0, 10) : day(h.ts); if (d < from || d > to) return;
      h.exercises.forEach(e => { const ex = EX[e.id]; if (!ex || !e.sets.length) return; const w = weights(ex.mus, muscles); Object.keys(w).forEach(m => out[m] = (out[m] || 0) + w[m] * e.sets.length); });
    });
    return out;
  }

  // ---------- calories ----------
  const age = p => p && p.birthYear ? new Date().getFullYear() - p.birthYear : null;
  // Keytel 2005: kcal per minute from average heart rate, weight (kg), age and sex.
  function keytel(hr, kg, a, sex, min) {
    if (!(hr > 60 && kg > 30 && a > 15 && min > 0)) return null;
    const k = sex === 'female' ? (-20.4022 + 0.4472 * hr - 0.1263 * kg + 0.074 * a) : (-55.0969 + 0.6309 * hr + 0.1988 * kg + 0.2017 * a);
    return k > 0 ? Math.round(k / 4.184 * min) : null;
  }
  const CARDIO = {
    run: { name: 'Run', icon: 'person-simple-run', gps: true, met: null },
    walk: { name: 'Walk', icon: 'person-simple-walk', gps: true, met: null },
    cycle: { name: 'Ride', icon: 'bicycle', gps: true, met: 7.0 },
    row: { name: 'Row', icon: 'waves', gps: false, met: 5.0 },
    elliptical: { name: 'Elliptical', icon: 'person-simple-ski', gps: false, met: 5.0 },
    other: { name: 'Other cardio', icon: 'heartbeat', gps: false, met: 5.0 }
  };
  // ACSM: walking VO2 = 0.1·speed + 3.5, running VO2 = 0.2·speed + 3.5 (speed in m/min, VO2 in ml/kg/min). 1 L O2 ≈ 5 kcal.
  function cardioKcal(c, kg, prof, sex) {
    const min = (c.sec || 0) / 60; if (!(min > 0)) return null;
    const hr = c.hr && c.hr.avg, k = keytel(hr, kg, age(prof), sex, min); if (k) return { kcal: k, how: 'hr' };
    if (!(kg > 30)) return null;
    let vo2;
    if ((c.type === 'run' || c.type === 'walk') && c.dist > 0) { const v = c.dist / min; vo2 = (c.type === 'run' ? 0.2 : 0.1) * v + 3.5; }
    else vo2 = (CARDIO[c.type] || CARDIO.other).met * 3.5 || 8 * 3.5 * (c.type === 'run' ? 1 : 0.5);
    return { kcal: Math.round(vo2 * kg / 1000 * 5 * min), how: 'est' };
  }
  // Strength sessions: 3.5 METs (Compendium 02054), or Keytel when a heart-rate sensor was connected.
  function liftKcal(h, kg, prof, sex) {
    const sets = h.exercises.reduce((a, e) => a + e.sets.length, 0), min = h.durationMin || Math.round(sets * 2.5);
    if (!(min > 0)) return null;
    const k = keytel(h.hr && h.hr.avg, kg, age(prof), sex, min); if (k) return { kcal: k, how: 'hr' };
    return kg > 30 ? { kcal: Math.round(3.5 * kg * min / 60), how: 'est' } : null;
  }
  function weightAt(body, ts) { let w = null; (body || []).forEach(b => { if (b.ts <= ts || w == null) w = b.kg; }); return w; }

  // ---------- periods ----------
  function period(kind, off, now) {
    const today = day(now || Date.now());
    if (kind === 'month') {
      const [y, m] = today.split('-').map(Number), t = new Date(Date.UTC(y, m - 1 + off, 1)), from = t.toISOString().slice(0, 10);
      const to = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
      return { kind, from, to, today, days: Array.from({ length: between(from, to) + 1 }, (_, i) => add(from, i)), label: new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(t) };
    }
    const from = add(monday(today), off * 7), to = add(from, 6), f = s => new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(dUTC(s));
    return { kind, from, to, today, days: Array.from({ length: 7 }, (_, i) => add(from, i)), label: off === 0 ? 'This week' : off === -1 ? 'Last week' : `${f(from)} – ${f(to)}` };
  }

  const e1 = s => s.w * (1 + s.r / 30);
  // Personal records: the first session that beats the best estimated 1-rep max you had before it.
  function prsByDay(history) {
    const best = {}, out = [];
    [...history].sort((a, b) => a.ts < b.ts ? -1 : 1).forEach(h => h.exercises.forEach(e => {
      if (!e.sets.length) return; const top = e.sets.reduce((a, s) => e1(s) > e1(a) ? s : a, e.sets[0]), v = e1(top);
      if (best[e.id] != null && v > best[e.id] + 0.01 && top.w > 0) out.push({ day: h.melIso.slice(0, 10), id: e.id, name: e.name, w: top.w, r: top.r, e1: v });
      best[e.id] = Math.max(best[e.id] || 0, v);
    }));
    return out;
  }
  const vol = h => Math.round(h.exercises.reduce((a, e) => a + e.sets.reduce((b, s) => b + s.w * s.r, 0), 0));

  function summary(D, per, sex) {
    const H = D.history.filter(h => { const d = h.melIso.slice(0, 10); return d >= per.from && d <= per.to; });
    const C = (D.cardio || []).filter(c => { const d = day(c.ts); return d >= per.from && d <= per.to; });
    const prof = D.profile || {}, cal = { kcal: 0, hr: 0, est: 0, missing: 0 };
    const tally = r => { if (!r) { cal.missing++; return 0; } cal.kcal += r.kcal; cal[r.how]++; return r.kcal; };
    const byDay = {}; per.days.forEach(d => byDay[d] = { day: d, vol: 0, sets: 0, lift: 0, cardio: 0, cmin: 0, kcal: 0 });
    H.forEach(h => { const b = byDay[h.melIso.slice(0, 10)]; b.vol += vol(h); b.sets += h.exercises.reduce((a, e) => a + e.sets.length, 0); b.lift++; b.kcal += tally(liftKcal(h, weightAt(D.body, h.ts), prof, sex)); });
    C.forEach(c => { const b = byDay[day(c.ts)]; b.cardio++; b.cmin += Math.round(c.sec / 60); b.kcal += tally(c.kcal ? { kcal: c.kcal, how: c.kcalHow || 'est' } : cardioKcal(c, weightAt(D.body, c.ts), prof, sex)); });
    const prs = prsByDay(D.history).filter(p => p.day >= per.from && p.day <= per.to);
    return {
      sessions: H.length, cardio: C.length, sets: H.reduce((a, h) => a + h.exercises.reduce((b, e) => b + e.sets.length, 0), 0),
      volume: H.reduce((a, h) => a + vol(h), 0), minutes: H.reduce((a, h) => a + (h.durationMin || 0), 0) + C.reduce((a, c) => a + Math.round(c.sec / 60), 0),
      dist: C.reduce((a, c) => a + (c.dist || 0), 0), activeDays: Object.values(byDay).filter(b => b.lift || b.cardio).length,
      kcal: Math.round(cal.kcal), kcalFrom: cal, prs, days: per.days.map(d => byDay[d])
    };
  }

  // Weeks in a row (Monday to Sunday) with at least `goal` lifting sessions. This week only counts once it's met.
  function streak(D, goal, now) {
    const H = D.history; if (!H.length) return { cur: 0, best: 0 };
    const wk = {}; H.forEach(h => { const m = monday(h.melIso.slice(0, 10)); wk[m] = (wk[m] || 0) + 1; });
    const first = Object.keys(wk).sort()[0], thisW = monday(day(now || Date.now()));
    let best = 0, run = 0;
    for (let m = first; m <= thisW; m = add(m, 7)) { if ((wk[m] || 0) >= goal) { run++; best = Math.max(best, run); } else if (m !== thisW) run = 0; }
    return { cur: run, best };
  }

  // ---------- plan volume, balance and automatic adjustments ----------
  function planned(tplSessions, days, SESS, EX, muscles, exFor) {
    const out = {}, f = days / tplSessions.length;
    tplSessions.forEach(i => SESS[i].slots.forEach(sl => { const w = weights(exFor(sl).mus, muscles); Object.keys(w).forEach(m => out[m] = (out[m] || 0) + w[m] * sl.sets * f); }));
    return out;
  }
  // Average hard sets per week over the last 4 weeks (or since you started, if sooner).
  function recentWeekly(D, EX, muscles, now) {
    const today = day(now || Date.now()), from = add(today, -27);
    if (!D.history.length) return { sets: {}, weeks: 0 };
    const first = D.history.map(h => h.melIso.slice(0, 10)).sort()[0], span = Math.max(7, between(first > from ? first : from, today) + 1);
    const raw = setsByMuscle(D.history, EX, muscles, from, today), weeks = span / 7, out = {};
    MUSCLES.forEach(m => out[m] = Math.round((raw[m] || 0) / weeks * 2) / 2);
    return { sets: out, weeks: Math.round(weeks * 10) / 10, sessions: D.history.filter(h => h.melIso.slice(0, 10) >= from).length, since: first };
  }
  function balance(D, ctx) {
    const { EX, muscles, SESS, tpl, days, exFor, now } = ctx;
    const R = recentWeekly(D, EX, muscles, now), P = planned(tpl, days, SESS, EX, muscles, exFor), enough = R.sessions >= 3 && R.weeks >= 1.5;
    const rows = MUSCLES.map(m => {
      const a = R.sets[m] || 0, p = Math.round((P[m] || 0) * 2) / 2;
      let level = a < 4 ? 'low' : a < 10 ? 'build' : a <= 20 ? 'ideal' : 'high';
      return { m, a, p, level, behind: enough && p >= 2 && a < p * 0.7 };
    });
    const sum = list => list.reduce((s, m) => s + (R.sets[m] || 0), 0);
    const push = sum(PUSH), pull = sum(PULL), quad = R.sets.Quads || 0, post = (R.sets.Hamstrings || 0) + (R.sets.Glutes || 0) * 0.5;
    const tips = [];
    if (enough) {
      rows.filter(r => r.behind).slice(0, 3).forEach(r => tips.push({ kind: 'behind', m: r.m, text: `${r.m}: ${fmtN(r.a)} sets a week against ${fmtN(r.p)} planned. These exercises are being skipped or cut short.` }));
      rows.filter(r => !r.behind && r.level === 'low' && r.p >= 4).slice(0, 2).forEach(r => tips.push({ kind: 'low', m: r.m, text: `${r.m}: ${fmtN(r.a)} sets a week. Most growth studies used 10 or more.` }));
      rows.filter(r => r.level === 'high').slice(0, 2).forEach(r => tips.push({ kind: 'high', m: r.m, text: `${r.m}: ${fmtN(r.a)} sets a week. Above about 20, extra sets add little growth but more fatigue.` }));
      if (push > 4 && pull > 0 && push / pull > 1.4) tips.push({ kind: 'ratio', m: 'Upper back', text: `Pushing outweighs pulling (${fmtN(push)} vs ${fmtN(pull)} sets). Coaches usually keep pulling at least equal for shoulder health; direct evidence for an exact ratio is limited.` });
      if (quad > 4 && quad / Math.max(1, post) > 1.6) tips.push({ kind: 'ratio', m: 'Hamstrings', text: `Quads get ${fmtN(quad)} sets but hamstrings and glutes only about ${fmtN(post)}. Add a hinge or leg curl to even out the back of your legs.` });
    }
    // Automatic set changes for upcoming sessions. Only for a muscle-building goal, with at least 3 sessions and
    // 80% of planned sessions done over the last few weeks, and normal recovery. A muscle under 10 sets a week that
    // isn't being skipped gets +1 set on one exercise (lowest muscles first); a muscle over 20 gets −1.
    // Most growth studies found more weekly sets meant more growth up to roughly 10–20 sets; skipping is a tip, not a change.
    const prof = D.profile || {}, goal = prof.goal || 'muscle', auto = prof.autoBal !== false;
    const consistent = R.sessions >= 0.8 * days * Math.min(4, R.weeks);
    const adjust = [];
    if (enough && auto && consistent && ['muscle', 'shred'].includes(goal) && !D.reduceNext && !(prof.exp === 'new' && D.block === 0)) {
      rows.filter(r => r.a > 20).forEach(r => adjust.push({ m: r.m, d: -1 }));
      rows.filter(r => r.a < 10 && r.p >= 3 && !r.behind).sort((x, y) => x.a / x.p - y.a / y.p).forEach(r => adjust.push({ m: r.m, d: 1 }));
    }
    return { rows, push, pull, tips, adjust, enough, consistent, weeks: R.weeks, sessions: R.sessions, planned: P };
  }
  // Which exercises in a session get one more or one fewer set, from balance().adjust (in priority order).
  // At most two changes per session, never above 4 or below 2 sets.
  function slotDeltas(sess, adjust, EX, muscles, exFor) {
    const out = {}; let n = 0;
    (adjust || []).forEach(({ m, d }) => {
      if (n >= 2) return;
      const sl = sess.slots.find(s => !out[s.id] && primary(exFor(s).mus, muscles).includes(m) && (d > 0 ? s.sets < 4 : s.sets > 2));
      if (sl) { out[sl.id] = { d, m }; n++; }
    });
    return out;
  }

  function timeline(D, EX, muscles, mode, n, now) {
    const today = day(now || Date.now()), cols = [];
    if (mode === 'days') for (let i = n - 1; i >= 0; i--) { const d = add(today, -i); cols.push({ from: d, to: d, label: String(+d.slice(8)), sub: 'MTWTFSS'[(dUTC(d).getUTCDay() + 6) % 7] }); }
    else for (let i = n - 1; i >= 0; i--) { const f = add(monday(today), -7 * i); cols.push({ from: f, to: add(f, 6), label: String(+f.slice(8)), sub: new Intl.DateTimeFormat('en-AU', { month: 'short', timeZone: 'UTC' }).format(dUTC(f)) }); }
    cols.forEach(c => c.sets = setsByMuscle(D.history, EX, muscles, c.from, c.to));
    return cols;
  }

  const fmtN = n => (Math.round(n * 2) / 2).toString();
  window.LMTStats = { SRC, MUSCLES, day, add, monday, between, weights, primary, setsByMuscle, keytel, CARDIO, cardioKcal, liftKcal, weightAt, period, summary, streak, prsByDay, planned, recentWeekly, balance, slotDeltas, timeline, vol, age, fmtN };
})();
