/* Motor cuantitativo del Portfolio Lab. Funciones puras: corren en el navegador y en Node (tests). */
(function (g) {
  "use strict";
  const DAYS = 252;
  const sum = a => a.reduce((s, x) => s + x, 0);
  const mean = a => sum(a) / a.length;
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const matVec = (M, v) => M.map(r => dot(r, v));
  const std = a => { const m = mean(a); return Math.sqrt(sum(a.map(x => (x - m) ** 2)) / (a.length - 1)); };
  const quantile = (a, q) => {
    const s = [...a].sort((x, y) => x - y), p = (s.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p);
    return s[lo] + (s[hi] - s[lo]) * (p - lo);
  };

  /* series: {ticker: {s: indice_inicio, v: [precios|null]}} -> retornos simples sobre fechas comunes.
     Los huecos puntuales se rellenan con el último precio; antes del primer dato no se inventa nada. */
  function alignReturns(dates, series, tickers, from, to) {
    const full = tickers.map(t => {
      const out = new Array(dates.length).fill(null);
      const { s, v } = series[t];
      let last = null, lastReal = -1;
      for (let i = 0; i < v.length; i++) if (v[i] != null) lastReal = i;
      for (let i = 0; i <= lastReal; i++) { if (v[i] != null) last = v[i]; out[s + i] = last; }
      return out;
    });
    const rows = [], rdates = [];
    for (let i = 1; i < dates.length; i++) {
      if ((from && dates[i] <= from) || (to && dates[i] > to)) continue;
      if (full.every(c => c[i] != null && c[i - 1] != null)) {
        rows.push(full.map(c => c[i] / c[i - 1] - 1));
        rdates.push(dates[i]);
      }
    }
    return { dates: rdates, rows, cols: tickers.map((_, j) => rows.map(r => r[j])) };
  }

  /* Covarianza anualizada con shrinkage hacia correlación constante. */
  function covariance(cols, shrink = 0.2) {
    const n = cols.length, T = cols[0].length;
    const mu = cols.map(mean), sd = cols.map(std);
    const S = cols.map((a, i) => cols.map((b, j) => {
      let s = 0; for (let t = 0; t < T; t++) s += (a[t] - mu[i]) * (b[t] - mu[j]);
      return s / (T - 1);
    }));
    let rsum = 0, k = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { rsum += S[i][j] / (sd[i] * sd[j] || 1); k++; }
    const rbar = k ? rsum / k : 0;
    return S.map((r, i) => r.map((x, j) => DAYS * (i === j ? x : (1 - shrink) * x + shrink * rbar * sd[i] * sd[j])));
  }
  const correlation = cov => cov.map((r, i) => r.map((x, j) => x / Math.sqrt(cov[i][i] * cov[j][j] || 1)));
  const portVol = (w, cov) => Math.sqrt(Math.max(0, dot(w, matVec(cov, w))));
  function riskContrib(w, cov) {
    const m = matVec(cov, w), v = dot(w, m);
    return w.map((x, i) => (v > 0 ? x * m[i] / v : 0));
  }

  function metrics(r, rf = 0, bench = null) {
    const n = r.length;
    let eq = 1, peak = 1, mdd = 0;
    for (const x of r) { eq *= 1 + x; peak = Math.max(peak, eq); mdd = Math.min(mdd, eq / peak - 1); }
    const cagr = Math.pow(eq, DAYS / n) - 1, vol = std(r) * Math.sqrt(DAYS), ex = mean(r) * DAYS - rf;
    const down = Math.sqrt(mean(r.map(x => Math.min(0, x - rf / DAYS) ** 2))) * Math.sqrt(DAYS);
    const var95 = quantile(r, 0.05), tail = r.filter(x => x <= var95);
    const out = {
      n, total: eq - 1, cagr, vol, sharpe: vol ? ex / vol : null, sortino: down ? ex / down : null,
      mdd, calmar: mdd ? cagr / -mdd : null, var95, cvar95: tail.length ? mean(tail) : var95, beta: null, alpha: null, r2: null, te: null
    };
    if (bench) {
      const mb = mean(bench), mr = mean(r);
      let c = 0, vb = 0; for (let i = 0; i < n; i++) { c += (r[i] - mr) * (bench[i] - mb); vb += (bench[i] - mb) ** 2; }
      if (vb > 0) {
        out.beta = c / vb;
        out.alpha = mr * DAYS - (rf + out.beta * (mb * DAYS - rf));
        const corr = c / (n - 1) / (std(r) * std(bench) || 1);
        out.r2 = corr * corr;
        out.te = std(r.map((x, i) => x - bench[i])) * Math.sqrt(DAYS);
      }
    }
    return out;
  }

  /* Retorno esperado: prior CAPM (rf + beta*ERP) mezclado con la media histórica (peso wHist). */
  function expectedReturns(cols, bench, rf, erp = 0.05, wHist = 0.25) {
    const mb = mean(bench), vb = sum(bench.map(x => (x - mb) ** 2));
    return cols.map(c => {
      const mc = mean(c); let cv = 0; for (let i = 0; i < c.length; i++) cv += (c[i] - mc) * (bench[i] - mb);
      return (1 - wHist) * (rf + (cv / vb) * erp) + wHist * mc * DAYS;
    });
  }

  /* Proyección sobre {lo<=w<=hi, suma(w)=total} por bisección. */
  function project(v, lo, hi, total) {
    let a = Math.min(...v.map((x, i) => x - hi[i])), b = Math.max(...v.map((x, i) => x - lo[i]));
    const clip = t => v.map((x, i) => Math.min(hi[i], Math.max(lo[i], x - t)));
    for (let k = 0; k < 100; k++) { const m = (a + b) / 2; if (sum(clip(m)) > total) a = m; else b = m; }
    return clip((a + b) / 2);
  }

  /* Límites: fixed = {indice: peso}. El tope por activo se relaja si no alcanza para sumar 100%. */
  function bounds(n, maxW = 1, fixed = {}, uncapped = []) {
    const fx = sum(Object.values(fixed)), free = n - Object.keys(fixed).length, total = 1;
    if (fx > 1 + 1e-9) throw new Error("Las posiciones fijas suman más de 100%.");
    if (free === 0 && Math.abs(fx - 1) > 1e-6) throw new Error("No quedan activos libres para completar la cartera.");
    const cap = free ? Math.max(maxW, (1 - fx) / free) : maxW;
    const lo = new Array(n).fill(0), hi = new Array(n).fill(cap);
    for (const i of uncapped) hi[i] = 1;
    for (const [i, w] of Object.entries(fixed)) lo[i] = hi[i] = w;
    return { lo, hi, total };
  }

  /* max mu'w - gamma/2 w'Σw, long-only con límites (gradiente proyectado acelerado). */
  function solveMV(cov, mu, gamma, bd, w0) {
    const n = cov.length;
    const L = gamma * Math.max(...cov.map(r => sum(r.map(Math.abs)))) || 1;
    let w = project(w0 || new Array(n).fill(1 / n), bd.lo, bd.hi, bd.total), y = w.slice(), t = 1;
    for (let it = 0; it < 4000; it++) {
      const gr = matVec(cov, y).map((x, i) => gamma * x - mu[i]);
      const next = project(y.map((x, i) => x - gr[i] / L), bd.lo, bd.hi, bd.total);
      let diff = 0; for (let i = 0; i < n; i++) diff = Math.max(diff, Math.abs(next[i] - w[i]));
      const restart = dot(gr, next.map((x, i) => x - w[i])) > 0;
      const tn = restart ? 1 : (1 + Math.sqrt(1 + 4 * t * t)) / 2;
      y = next.map((x, i) => x + (restart ? 0 : (t - 1) / tn) * (x - w[i]));
      w = next; t = tn;
      if (diff < 1e-8 && it > 20) break;
    }
    return w;
  }

  function frontier(cov, mu, bd, points = 90) {
    const zero = mu.map(() => 0), out = [];
    let w = solveMV(cov, zero, 1, bd);
    out.push(w);
    for (let k = 0; k < points; k++) {
      const gamma = Math.pow(10, 3 - 4.5 * k / (points - 1));
      w = solveMV(cov, mu, gamma, bd, w);
      out.push(w);
    }
    return out.map(x => ({ w: x, vol: portVol(x, cov), ret: dot(x, mu) }));
  }
  const maxSharpe = (front, rf) => front.reduce((b, p) => ((p.ret - rf) / p.vol > (b.ret - rf) / b.vol ? p : b));

  /* Mejor cartera con volatilidad <= objetivo (bisección sobre la aversión al riesgo).
     Si ni la de mínima varianza alcanza, se agrega caja (T-Bill). */
  function targetVol(cov, mu, bd, target, rf) {
    const mv = solveMV(cov, mu.map(() => 0), 1, bd), mvVol = portVol(mv, cov);
    if (mvVol > target + 1e-6) {
      const k = target / mvVol;
      return { w: mv.map(x => x * k), cash: 1 - k, vol: target, ret: k * dot(mv, mu) + (1 - k) * rf };
    }
    let lo = -3, hi = 4, best = mv, w = mv;   // log10(gamma): más gamma = menos riesgo
    for (let k = 0; k < 40 && hi - lo > 1e-4; k++) {
      const m = (lo + hi) / 2;
      w = solveMV(cov, mu, Math.pow(10, m), bd, w);
      if (portVol(w, cov) <= target) { hi = m; if (dot(w, mu) > dot(best, mu)) best = w; } else lo = m;
    }
    return { w: best, cash: 0, vol: portVol(best, cov), ret: dot(best, mu) };
  }

  /* Paridad de riesgo (ERC) por descenso coordinado. */
  function riskParity(cov) {
    const n = cov.length, b = 1 / n;
    let x = cov.map((r, i) => 1 / Math.sqrt(r[i]));
    for (let it = 0; it < 500; it++) for (let i = 0; i < n; i++) {
      const c = dot(cov[i], x) - cov[i][i] * x[i];
      x[i] = (-c + Math.sqrt(c * c + 4 * cov[i][i] * b)) / (2 * cov[i][i]);
    }
    const s = sum(x); return x.map(v => v / s);
  }

  /* HRP (López de Prado), linkage simple + bisección recursiva. */
  function hrp(cov) {
    const n = cov.length, C = correlation(cov);
    const D = C.map(r => r.map(c => Math.sqrt(Math.max(0, 0.5 * (1 - c)))));
    let cl = cov.map((_, i) => [i]);
    while (cl.length > 1) {
      let best = [0, 1], bd = Infinity;
      for (let i = 0; i < cl.length; i++) for (let j = i + 1; j < cl.length; j++) {
        let d = Infinity; for (const a of cl[i]) for (const b of cl[j]) d = Math.min(d, D[a][b]);
        if (d < bd) { bd = d; best = [i, j]; }
      }
      const [i, j] = best, m = cl[i].concat(cl[j]);
      cl = cl.filter((_, k) => k !== i && k !== j); cl.push(m);
    }
    const w = new Array(n).fill(1);
    const cvar = it => {
      const iv = it.map(i => 1 / cov[i][i]), s = sum(iv), p = iv.map(v => v / s);
      let v = 0; it.forEach((a, x) => it.forEach((b, y) => { v += p[x] * p[y] * cov[a][b]; })); return v;
    };
    const split = it => {
      if (it.length < 2) return;
      const h = it.length >> 1, l = it.slice(0, h), r = it.slice(h), vl = cvar(l), vr = cvar(r), a = 1 - vl / (vl + vr);
      l.forEach(i => { w[i] *= a; }); r.forEach(i => { w[i] *= 1 - a; });
      split(l); split(r);
    };
    split(cl[0]);
    return w;
  }

  function inverse(M) {
    const n = M.length, A = M.map((r, i) => r.concat(M.map((_, j) => (i === j ? 1 : 0))));
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      if (Math.abs(A[p][c]) < 1e-14) throw new Error("Matriz singular (¿activos duplicados?).");
      [A[c], A[p]] = [A[p], A[c]];
      const d = A[c][c]; A[c] = A[c].map(x => x / d);
      for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c]; A[r] = A[r].map((x, k) => x - f * A[c][k]); }
    }
    return A.map(r => r.slice(n));
  }

  /* Black-Litterman con vistas absolutas [{i, q, conf}] (conf 0..1). prior = retornos de equilibrio. */
  function blackLitterman(cov, prior, views, tau = 0.05) {
    if (!views.length) return prior.slice();
    const A = inverse(cov.map(r => r.map(x => x * tau))), b = matVec(A, prior);
    for (const { i, q, conf } of views) {
      const c = Math.min(0.99, Math.max(0.01, conf)), om = tau * cov[i][i] * (1 - c) / c;
      A[i][i] += 1 / om; b[i] += q / om;
    }
    return matVec(inverse(A), b);
  }

  /* Backtest: rebalanceo "d" (diario), "m", "q", "y" o "n" (nunca). */
  function backtest(rows, dates, w, rebal = "q", cashRate = 0) {
    const cash = 1 - sum(w), tgt = w.concat(cash), eq = [], rets = [];
    const period = d => rebal === "m" ? d.slice(0, 7) : rebal === "q" ? d.slice(0, 4) + Math.floor((+d.slice(5, 7) - 1) / 3)
      : rebal === "y" ? d.slice(0, 4) : rebal === "d" ? d : "";
    let h = tgt.slice(), v = 1;
    rows.forEach((r, t) => {
      if (t && period(dates[t]) !== period(dates[t - 1])) h = tgt.map(x => x * v);
      h = h.map((x, i) => x * (1 + (i < r.length ? r[i] : cashRate / DAYS)));
      const nv = sum(h); rets.push(nv / v - 1); v = nv; eq.push(v);
    });
    return { rets, eq };
  }

  function drawdownSeries(eq) { let p = 1; return eq.map(v => { p = Math.max(p, v); return v / p - 1; }); }

  /* Monte Carlo por bootstrap de bloques de 21 días. Semilla fija: mismo input, mismo resultado.
     flow = {start, monthly (aporte; negativo = retiro), goal} */
  function monteCarlo(rets, years, paths = 2000, seed = 7, adjust = 0, flow = {}) {
    let s = seed >>> 0;
    const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const B = 21, months = Math.round(years * 12), start = flow.start == null ? 1 : flow.start, monthly = flow.monthly || 0;
    const byMonth = Array.from({ length: months + 1 }, () => []);
    let ruin = 0;
    for (let p = 0; p < paths; p++) {
      let v = start, broke = false; byMonth[0].push(v);
      for (let m = 1; m <= months; m++) {
        const st = Math.floor(rnd() * (rets.length - B));
        for (let k = 0; k < B; k++) v *= 1 + rets[st + k] + adjust / DAYS;
        v += monthly; if (v <= 0) { v = 0; broke = true; }
        byMonth[m].push(v);
      }
      if (broke) ruin++;
    }
    const end = byMonth[months], invested = start + Math.max(0, monthly) * months + Math.min(0, monthly) * months;
    return {
      bands: [0.05, 0.25, 0.5, 0.75, 0.95].map(q => byMonth.map(a => quantile(a, q))),
      pLoss: end.filter(x => x < invested).length / paths, pRuin: ruin / paths,
      pGoal: flow.goal ? end.filter(x => x >= flow.goal).length / paths : null
    };
  }

  /* Retornos compuestos por año y por mes. */
  function calendar(rets, dates) {
    const years = {}, months = {};
    rets.forEach((r, i) => {
      const y = dates[i].slice(0, 4), m = +dates[i].slice(5, 7) - 1;
      months[y] = months[y] || new Array(12).fill(null);
      months[y][m] = (1 + (months[y][m] || 0)) * (1 + r) - 1;
      years[y] = (1 + (years[y] || 0)) * (1 + r) - 1;
    });
    return { years, months };
  }

  /* Las peores caídas: desde el máximo, piso y fecha de recuperación (null si sigue abierta). */
  function drawdowns(rets, dates, top = 5) {
    const out = []; let v = 1, peak = 1, peakDate = dates[0], cur = null;
    rets.forEach((r, i) => {
      v *= 1 + r;
      if (v >= peak) { if (cur) { cur.end = dates[i]; out.push(cur); cur = null; } peak = v; peakDate = dates[i]; return; }
      const d = v / peak - 1;
      if (!cur) cur = { start: peakDate, trough: dates[i], depth: d, end: null };
      if (d < cur.depth) { cur.depth = d; cur.trough = dates[i]; }
    });
    if (cur) out.push(cur);
    return out.sort((a, b) => a.depth - b.depth).slice(0, top);
  }

  function rolling(rets, window = DAYS) {
    const out = []; let acc = 0; const lg = rets.map(r => Math.log1p(r));
    for (let i = 0; i < lg.length; i++) { acc += lg[i]; if (i >= window) acc -= lg[i - window]; if (i >= window - 1) out.push(Math.expm1(acc * DAYS / window)); }
    return out;
  }

  /* Modelos tácticos, se revisan el primer día de cada mes solo con datos previos.
     kind: "mom" (los N con mejor último año) | "dual" (idem, y solo si le ganan a la tasa) | "sma" (sobre su media de 10 meses) */
  function tactical(rows, dates, kind, N = 3, rf = 0) {
    const n = rows[0].length, idx = [new Array(n).fill(1)], ends = [];
    rows.forEach(r => idx.push(idx[idx.length - 1].map((v, j) => v * (1 + r[j]))));
    const signal = t => { // con precios hasta t (idx[t])
      const w = new Array(n).fill(0);
      if (kind === "sma") {
        const last = ends.filter(e => e <= t).slice(-10);
        for (let j = 0; j < n; j++) if (idx[t][j] > sum(last.map(e => idx[e][j])) / last.length) w[j] = 1 / n;
      } else {
        const mom = idx[t].map((v, j) => v / idx[t - DAYS][j] - 1), top = [...mom.keys()].sort((a, b) => mom[b] - mom[a]).slice(0, Math.min(N, n));
        top.forEach(j => { if (kind === "mom" || mom[j] > rf) w[j] = 1 / top.length; });
      }
      return w;
    };
    for (let t = 1; t < rows.length; t++) if (dates[t].slice(0, 7) !== dates[t - 1].slice(0, 7)) ends.push(t);
    let h = null, v = 1; const rets = [], od = [];
    for (let t = DAYS; t < rows.length; t++) {
      if (!h || dates[t].slice(0, 7) !== dates[t - 1].slice(0, 7)) { const w = signal(t); h = w.concat(1 - sum(w)).map(x => x * v); }
      h = h.map((x, j) => x * (1 + (j < n ? rows[t][j] : rf / DAYS)));
      const nv = sum(h); rets.push(nv / v - 1); v = nv; od.push(dates[t]);
    }
    return { rets, dates: od, now: rows.length >= DAYS ? signal(rows.length) : null };
  }

  /* OLS con intercepto: y ~ X (X = lista de columnas). */
  function regress(y, X) {
    const Z = [y.map(() => 1), ...X], XtX = Z.map(a => Z.map(b => dot(a, b))), beta = matVec(inverse(XtX), Z.map(a => dot(a, y)));
    const fit = y.map((_, t) => sum(Z.map((c, j) => c[t] * beta[j]))), m = mean(y);
    const r2 = 1 - sum(y.map((v, t) => (v - fit[t]) ** 2)) / sum(y.map(v => (v - m) ** 2));
    return { alpha: beta[0] * DAYS, betas: beta.slice(1), r2 };
  }

  /* Completar cartera (retornos semanales). Un activo solo entra si, mezclado con la cartera que ya hay,
     SUBE el retorno esperado Y BAJA la volatilidad, y además lo cumplió con datos reales en cada mitad
     del período. La plata sale en proporción de las posiciones libres; las fijas no se tocan.
     o = {base, w0, fixed:[t], cand, ret:{t:[r]}, bench, k, rf, erp, wHist, cap, uncapped:[t]} */
  function completar(o) {
    const W = 52, { ret, bench, rf } = o, set = o.base.slice(), w = o.w0.slice(), added = [], mb = mean(bench), vb = sum(bench.map(x => (x - mb) ** 2));
    const moments = {};
    const mom = t => moments[t] || (moments[t] = (() => {
      const r = ret[t], m = mean(r); let c = 0, v = 0;
      for (let i = 0; i < r.length; i++) { c += (r[i] - m) * (bench[i] - mb); v += (r[i] - m) ** 2; }
      return { m, mu: (1 - o.wHist) * (rf + (c / vb) * o.erp) + o.wHist * m * W, sq: v };
    })());
    const T = bench.length, half = T >> 1;
    const stat = (r, a, b) => { let s = 0, q = 0; for (let i = a; i < b; i++) { s += r[i]; q += r[i] * r[i]; } const n = b - a, m = s / n; return { m: m * W, sd: Math.sqrt(Math.max(0, (q - n * m * m) / (n - 1)) * W) }; };
    const corr = (x, y) => { const a = mom(x), b = mom(y); let c = 0; for (let i = 0; i < T; i++) c += (ret[x][i] - a.m) * (ret[y][i] - b.m); return c / Math.sqrt(a.sq * b.sq); };
    const mix = new Array(T);
    while (added.length < o.k) {
      const free = set.map((t, j) => (o.fixed.includes(t) ? 0 : w[j])), F = sum(free);
      if (F < 0.01) break;
      const p = ret[set[0]].map((_, i) => sum(set.map((t, j) => w[j] * ret[t][i])));
      const q = p.map((_, i) => sum(set.map((t, j) => free[j] * ret[t][i])) / F);
      const mup = sum(set.map((t, j) => w[j] * mom(t).mu)), muq = sum(set.map((t, j) => free[j] * mom(t).mu)) / F;
      const all = stat(p, 0, T), h1 = stat(p, 0, half), h2 = stat(p, half, T), list = [];
      for (const t of o.cand) {
        if (set.includes(t)) continue;
        const r = ret[t], muc = mom(t).mu, top = Math.min(F, o.uncapped.includes(t) ? 0.6 : o.cap);
        let best = null;
        for (let k = 1; k <= 8; k++) {
          const a = top * k / 8, mu = mup + a * (muc - muq);
          if (mu < mup + 0.001) continue;
          for (let i = 0; i < T; i++) mix[i] = p[i] + a * (r[i] - q[i]);
          const s = stat(mix, 0, T);
          if (s.sd > all.sd - 0.002 || s.m < all.m) continue;
          const a1 = stat(mix, 0, half), a2 = stat(mix, half, T);
          if (a1.m < h1.m || a1.sd > h1.sd || a2.m < h2.m || a2.sd > h2.sd) continue;
          const gain = (mu - rf) / s.sd - (mup - rf) / all.sd;
          if (!best || gain > best.gain) best = { t, a, gain };
        }
        if (best) list.push(best);
      }
      list.sort((a, b) => b.gain - a.gain);
      const libre = x => set.every(s => corr(x.t, s) <= 0.9); // sin casi-duplicados
      const faltaEtf = added.filter(t => (o.etf || []).includes(t)).length < (o.minEtf || 0);
      const pick = (faltaEtf && list.find(x => o.etf.includes(x.t) && libre(x))) || list.find(libre);
      if (!pick) break;
      set.forEach((t, j) => { w[j] -= pick.a * free[j] / F; });
      set.push(pick.t); w.push(pick.a); added.push(pick.t);
    }
    return { set, w, added };
  }

  /* De la frontera, la de mejor Sharpe que no rinde menos que r0 ni se mueve más que v0. Si no hay, w0. */
  function mejorar(cov, mu, bd, w0, rf) {
    const r0 = dot(w0, mu), v0 = portVol(w0, cov);
    const ok = frontier(cov, mu, bd, 90).filter(p => p.ret >= r0 - 1e-6 && p.vol <= v0 + 1e-6);
    const w = ok.length ? maxSharpe(ok, rf).w : w0;
    return (dot(w, mu) - rf) / portVol(w, cov) >= (r0 - rf) / v0 ? w : w0;
  }

  /* "YPF 26000", "AMZN 25%", "MU", "AVGO 2000 fijo" */
  function parsePortfolio(text) {
    const out = [], bad = [];
    for (const raw of text.split(/\n|;/)) {
      const line = raw.trim(); if (!line) continue;
      const m = line.match(/^([A-Za-z][A-Za-z0-9.\-]*)\s*[,:\s]?\s*(?:U?S?\$)?\s*([\d.,]+\s*[kKmM%]?)?\s*(fijo|fija|!)?$/i);
      if (!m) { bad.push(line); continue; }
      let amt = null, pct = false;
      if (m[2]) {
        let s = m[2].replace(/\s/g, ""), mult = 1;
        if (/%$/.test(s)) { pct = true; s = s.slice(0, -1); }
        if (/k$/i.test(s)) { mult = 1e3; s = s.slice(0, -1); }
        if (/m$/i.test(s)) { mult = 1e6; s = s.slice(0, -1); }
        // 26.000 / 26,000 = miles; 12,5 / 12.5 = decimal
        s = /^\d{1,3}([.,]\d{3})+$/.test(s) && !mult.toString().startsWith("1000") ? s.replace(/[.,]/g, "") : s.replace(",", ".");
        amt = Number(s) * mult; if (!isFinite(amt)) { bad.push(line); continue; }
      }
      const t = m[1].toUpperCase(), prev = out.find(p => p.t === t);
      if (prev) { if (amt != null) prev.amt = (prev.amt || 0) + amt; } else out.push({ t, amt, pct, fixed: !!m[3] });
    }
    return { positions: out, bad };
  }

  const api = { DAYS, sum, mean, std, dot, quantile, alignReturns, covariance, correlation, portVol, riskContrib, metrics, expectedReturns,
    project, bounds, solveMV, frontier, maxSharpe, targetVol, riskParity, hrp, inverse, blackLitterman, backtest, drawdownSeries, monteCarlo, regress, completar, mejorar, calendar, drawdowns, rolling, tactical, parsePortfolio };
  if (typeof module !== "undefined") module.exports = api; else g.PM = api;
})(this);
