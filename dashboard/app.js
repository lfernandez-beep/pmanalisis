(function () {
  "use strict";
  const $ = s => document.querySelector(s);
  const pct = (x, d = 1) => (x == null || !isFinite(x) ? "–" : (x * 100).toFixed(d) + "%");
  const num = (x, d = 2) => (x == null || !isFinite(x) ? "–" : x.toFixed(d));
  const usd = x => (x < 0 ? "−" : "") + "US$ " + Math.round(Math.abs(x)).toLocaleString("es-AR");
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const STRATS = { p8: "Perfil conservador (vol ≤ 8%)", p12: "Perfil moderado (vol ≤ 12%)", p18: "Perfil agresivo (vol ≤ 18%)",
    ms: "Máximo Sharpe", mv: "Mínima volatilidad", erc: "Paridad de riesgo", hrp: "HRP", ew: "Partes iguales" };
  const ALIAS = { PAMP: "PAM", YPFD: "YPF" };
  const LOCAL = { PAM: "PAMP", YPF: "YPFD" };
  const FACTORS = ["SPY", "IWM", "IWD", "IWF", "MTUM", "IEF"];
  const TIPOS = { equity: "Acción", etf: "ETF", bond_etf: "Bonos" };
  const MC = { start: 0, monthly: 0, years: 10, goal: 0 }, TACT = { n: 3 };
  let INDEX, AR = null, HOLD = null, R = null, tab = "Diagnóstico", seq = 0;
  const cache = {};

  const getJSON = async (url, optional) => {
    try { const r = await fetch(url, { cache: "no-cache" }); if (!r.ok) throw new Error(url + ": HTTP " + r.status); return await r.json(); }
    catch (e) { if (optional) return null; throw e; }
  };
  const serie = async t => cache[t] || (cache[t] = await getJSON(`data/p/${encodeURIComponent(t)}.json`));
  const lastPrice = t => { const s = cache[t]; if (s) for (let i = s.v.length - 1; i >= 0; i--) if (s.v[i] != null) return s.v[i]; return null; };

  /* ---------- carteras guardadas en este navegador ---------- */
  const KEY = "portfoliolab.v2";
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const nueva = (name, rows = []) => ({ id: uid(), name, rows, views: "" });
  const validar = d => (d && Array.isArray(d.list) ? d.list : [])
    .filter(c => c && typeof c.name === "string" && Array.isArray(c.rows))
    .map(c => ({ id: String(c.id || uid()).replace(/\W/g, ""), name: c.name, views: String(c.views || ""),
      rows: c.rows.filter(r => r && /^[A-Z][A-Z0-9.\-]*$/.test(r.t)).map(r => ({ t: r.t, q: Math.max(0, +r.q || 0), u: r.u === "sh" ? "sh" : "usd", fixed: !!r.fixed })) }));
  function cargar() {
    let d = null;
    try { d = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* sin storage */ }
    const list = validar(d);
    if (!list.length) list.push(nueva("Mi cartera"));
    return { list, active: list.some(c => c.id === (d && d.active)) ? d.active : list[0].id };
  }
  let DB = cargar();
  const guardar = () => { try { localStorage.setItem(KEY, JSON.stringify(DB)); } catch (e) { toast("Este navegador no deja guardar: exportá un respaldo."); } };
  const P = () => DB.list.find(c => c.id === DB.active);
  const value = r => (r.u === "sh" ? r.q * (lastPrice(r.t) || 0) : r.q);

  /* ---------- cálculo ---------- */
  const CASHLIKE = ["VGSH", "SHY", "BIL", "SGOV"]; // T-Bills y Treasuries cortos: sin tope
  const uncapped = tk => tk.map((t, i) => (CASHLIKE.includes(t) ? i : -1)).filter(i => i >= 0);
  function weightsFor(key, cov, mu, fixed, tope, rf, tickers) {
    const n = mu.length, bd = PM.bounds(n, tope, fixed, uncapped(tickers));
    const free = [...Array(n).keys()].filter(i => !(i in fixed)), left = 1 - PM.sum(Object.values(fixed));
    if (key === "erc" || key === "hrp" || key === "ew") {
      let base = new Array(free.length).fill(1 / free.length);
      const sub = free.map(i => free.map(j => cov[i][j]));
      if (key === "erc" && free.length > 1) base = PM.riskParity(sub);
      if (key === "hrp" && free.length > 1) base = PM.hrp(sub);
      const w = new Array(n).fill(0); free.forEach((i, k) => { w[i] = base[k] * left; });
      Object.entries(fixed).forEach(([i, v]) => { w[i] = v; });
      return { w, cash: 0 };
    }
    if (key === "mv") return { w: PM.solveMV(cov, mu.map(() => 0), 1, bd), cash: 0 };
    if (key === "ms") return { w: PM.maxSharpe(PM.frontier(cov, mu, bd), rf).w, cash: 0 };
    const target = { p8: .08, p12: .12, p18: .18 }[key];
    const r = PM.targetVol(cov, mu, bd, target, rf);
    if (r.cash > 0 && Object.keys(fixed).length) {
      // con posiciones fijas no se las puede achicar: se usa la de mínima varianza
      return { w: PM.solveMV(cov, mu.map(() => 0), 1, bd), cash: 0, nota: `Con las posiciones fijas no se llega a ${target * 100}% de volatilidad.` };
    }
    return { w: r.w, cash: r.cash };
  }

  /* ventana de historia elegida y activo de referencia */
  function ventana() {
    const last = INDEX.fechas[INDEX.fechas.length - 1], y = $("#anios").value;
    if (y === "x") {
      const from = $("#desde").value || "2000-01-01", to = $("#hasta").value || last;
      return { from, to: to < from ? last : to };
    }
    return { from: (Number(last.slice(0, 4)) - +y) + last.slice(4), to: last };
  }
  const benchmark = () => { const t = ($("#bm").value || "").trim().toUpperCase(); return INDEX.activos[t] ? t : "SPY"; };

  async function analizar() {
    const my = ++seq, av = [], cartera = P();
    const known = cartera.rows.filter(r => INDEX.activos[r.t]);
    await Promise.all(known.map(r => serie(r.t)));
    const positions = cartera.rows.map(r => ({ t: r.t, amt: INDEX.activos[r.t] ? value(r) : null, pct: false, fixed: r.fixed }));
    const missing = positions.filter(p => !INDEX.activos[p.t]);
    if (missing.length) av.push("Sin datos para: " + missing.map(p => p.t).join(", ") + ". Quedan afuera del cálculo.");
    let pos = positions.filter(p => INDEX.activos[p.t]);
    if (pos.length < 2) throw new Error("Necesito al menos 2 tickers con datos. " + av.join(" "));
    const need = [...new Set([...pos.map(p => p.t), "SPY", benchmark(), ...FACTORS.filter(t => INDEX.activos[t])])];
    await Promise.all(need.map(serie));
    if (my !== seq) return;
    const D = INDEX.fechas, { from, to } = ventana(), bm = benchmark();
    const corto = pos.filter(p => PM.alignReturns(D, cache, [p.t], from, to).rows.length < 252);
    if (corto.length) { av.push("Menos de 1 año de historia, quedan afuera: " + corto.map(p => p.t).join(", ")); pos = pos.filter(p => !corto.includes(p)); }
    if (pos.length < 2) throw new Error("Necesito al menos 2 tickers con historia suficiente. " + av.join(" "));
    const tickers = pos.map(p => p.t);
    const al = PM.alignReturns(D, cache, [...tickers, bm, "SPY"], from, to);
    if (al.rows.length < 126) throw new Error("El período elegido es demasiado corto: usá al menos un año.");
    const n = tickers.length, bench = al.cols[n], mkt = al.cols[n + 1], cols = al.cols.slice(0, n), rows = al.rows.map(r => r.slice(0, n));
    if (al.dates[0] > D[D.findIndex(d => d > from) + 10]) {
      const lim = tickers.reduce((a, t) => (cache[t].s > cache[a].s ? t : a));
      av.push(`La historia común empieza el ${al.dates[0]} (la limita ${lim}).`);
    }
    const rf = INDEX.risk_free_rate || 0, erp = $("#erp").value / 100, wh = Math.min(1, Math.max(0, $("#whist").value / 100));
    const tope = Math.max(.01, $("#tope").value / 100);
    const cov = PM.covariance(cols);
    let mu = PM.expectedReturns(cols, mkt, rf, erp, wh);
    const views = [];
    for (const l of $("#vistas").value.split("\n")) {
      if (!l.trim()) continue;
      const [t, q, c] = l.trim().split(/\s+/), i = tickers.indexOf((t || "").toUpperCase());
      if (i < 0 || !isFinite(parseFloat(q))) { av.push("Vista ignorada: " + l); continue; }
      views.push({ i, q: parseFloat(q) / 100, conf: (parseFloat(c) || 50) / 100 });
    }
    mu = PM.blackLitterman(cov, mu, views);

    // pesos actuales: % directos o montos
    const hasPct = pos.some(p => p.pct), total = PM.sum(pos.map(p => (p.pct ? 0 : p.amt || 0)));
    if (hasPct && total > 0) throw new Error("Usá montos o porcentajes, no los dos a la vez.");
    let cur = null;
    if (pos.some(p => p.amt > 0)) {
      cur = pos.map(p => (p.pct ? (p.amt || 0) / 100 : (p.amt || 0) / total));
      const s = PM.sum(cur);
      if (hasPct && Math.abs(s - 1) > .005) av.push(`Tus porcentajes suman ${pct(s)}; para analizar la cartera actual los llevo a 100%.`);
    }
    const fixed = {};
    pos.forEach((p, i) => { if (p.fixed) { if (!cur || !(p.amt > 0)) av.push(`${p.t}: «fijo» necesita un monto; lo ignoro.`); else fixed[i] = cur[i]; } });
    if (cur) { const s = PM.sum(cur); cur = cur.map(x => x / s); }

    const strat = {};
    for (const k of Object.keys(STRATS)) strat[k] = weightsFor(k, cov, mu, fixed, tope, rf, tickers);
    const sel = $("#estrategia").value, prop = strat[sel];
    if (prop.nota) av.push(prop.nota);
    if (n * tope < 1) av.push(`Con ${n} activos el tope de ${pct(tope, 0)} no alcanza para sumar 100%; lo subí a ${pct(1 / n)}.`);
    const port = w => PM.backtest(rows, al.dates, w.w, "q", rf);
    R = { mkt, bm, tickers, pos, al, rows, cols, bench, cov, mu, rf, fixed, cur, total: hasPct ? 0 : total, strat, sel, prop, tope, av,
      curBT: cur && port({ w: cur }), propBT: port(prop), spy: PM.backtest(al.rows.map(r => [r[n]]), al.dates, [1], "n") };
    drawStrip();
    $("#avisos").innerHTML = av.map(a => `<p class="aviso">${esc(a)}</p>`).join("");
    $("#tabs").hidden = false;
    render();
  }

  /* ---------- piezas visuales ---------- */
  const card = (title, body, note) => `<div class="card"><h2>${title}</h2>${body}${note ? `<p class="nota">${note}</p>` : ""}</div>`;
  const table = (head, body, cls = "") => `<div class="scroll"><table class="${cls}"><thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => (c && c.html ? c.html : `<td>${c}</td>`)).join("")}</tr>`).join("")}</tbody></table></div>`;
  const legend = s => `<div class="legend">${s.map(x => `<span><i style="background:var(${x.c})"></i>${esc(x.name)}</span>`).join("")}</div>`;
  let charts = [];
  function lines(series, labels, fmt) {
    const W = 800, H = 260, L = 48, B = 22, id = "c" + charts.length;
    const all = series.flatMap(s => s.v), lo = Math.min(...all), hi = Math.max(...all);
    const x = i => L + (W - L - 8) * i / (labels.length - 1), y = v => 8 + (H - B - 8) * (1 - (v - lo) / (hi - lo || 1));
    let g = "";
    for (let k = 0; k <= 4; k++) { const v = lo + (hi - lo) * k / 4; g += `<line x1="${L}" x2="${W - 8}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 5}" y="${y(v) + 4}" text-anchor="end">${fmt(v)}</text>`; }
    for (let k = 0; k <= 4; k++) { const i = Math.round((labels.length - 1) * k / 4); g += `<text x="${x(i)}" y="${H - 6}" text-anchor="${k === 0 ? "start" : k === 4 ? "end" : "middle"}">${labels[i]}</text>`; }
    const step = Math.max(1, Math.floor(labels.length / 600));
    g += series.map(s => `<polyline fill="none" stroke="var(${s.c})" stroke-width="2" points="${s.v.map((v, i) => (i % step && i !== s.v.length - 1 ? "" : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join(" ")}"/>`).join("");
    charts.push({ id, type: "line", series, labels, fmt, L, W });
    return legend(series) + `<svg id="${id}" viewBox="0 0 ${W} ${H}" role="img">${g}<line class="cross" y1="8" y2="${H - B}" stroke="var(--ink2)" visibility="hidden"/></svg>`;
  }
  function scatter(curves, points) {
    const front = curves.flatMap(c => c.pts);
    const W = 800, H = 300, L = 48, B = 34, id = "c" + charts.length;
    const xs = front.map(p => p.vol).concat(points.map(p => p.vol)), ys = front.map(p => p.ret).concat(points.map(p => p.ret));
    const x0 = Math.min(...xs) * .9, x1 = Math.max(...xs) * 1.05, y0 = Math.min(...ys, 0), y1 = Math.max(...ys) * 1.08;
    const x = v => L + (W - L - 60) * (v - x0) / (x1 - x0), y = v => 8 + (H - B - 8) * (1 - (v - y0) / (y1 - y0));
    let g = "";
    for (let k = 0; k <= 4; k++) { const v = y0 + (y1 - y0) * k / 4, u = x0 + (x1 - x0) * k / 4; g += `<line x1="${L}" x2="${W - 60}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 5}" y="${y(v) + 4}" text-anchor="end">${pct(v, 0)}</text><text x="${x(u)}" y="${H - 18}" text-anchor="middle">${pct(u, 0)}</text>`; }
    g += `<text x="${W / 2}" y="${H - 3}" text-anchor="middle">Volatilidad anual → · Retorno esperado ↑</text>`;
    g += curves.map(c => `<polyline fill="none" stroke="var(${c.c})" stroke-width="2"${c.dash ? ' stroke-dasharray="5 4"' : ""} points="${[...c.pts].sort((a, b) => a.vol - b.vol).map(p => `${x(p.vol)},${y(p.ret)}`).join(" ")}"/>`).join("");
    g += points.map(p => `<circle cx="${x(p.vol)}" cy="${y(p.ret)}" r="${p.big ? 6 : 4}" fill="var(${p.c})" stroke="var(--card)" stroke-width="2" data-tip="${esc(p.name)}&#10;vol ${pct(p.vol)} · ret ${pct(p.ret)}"/>${p.label ? `<text x="${x(p.vol) + 8}" y="${y(p.ret) + 4}">${esc(p.label)}</text>` : ""}`).join("");
    return `<svg id="${id}" viewBox="0 0 ${W} ${H}" role="img">${g}</svg>`;
  }
  function bars(rows, a, b) {
    const max = Math.max(...rows.flatMap(r => [r[1], r[2] || 0]), 1e-9);
    return legend([{ name: a, c: "--s1" }].concat(b ? [{ name: b, c: "--s2" }] : [])) + rows.map(([t, v, w]) =>
      `<div class="bar" data-tip="${esc(t)}: ${pct(v)}${b ? " · " + pct(w) : ""}"><span>${esc(t)}</span><div><div style="width:${Math.max(0, v) / max * 100}%"></div>${b ? `<div style="width:${Math.max(0, w) / max * 100}%"></div>` : ""}</div><span>${pct(v)}</span></div>`).join("");
  }

  const corto = v => (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(1) + " M" : Math.abs(v) >= 1e3 ? Math.round(v / 1e3) + " mil" : v.toFixed(0));
  const signo = v => (v == null || !isFinite(v) ? "–" : { html: `<td class="${v < 0 ? "baja" : "sube"}">${pct(v)}</td>` });
  function columns(labels, series) {
    const W = 800, H = 230, L = 48, B = 22, all = series.flatMap(s => s.v).filter(isFinite);
    const lo = Math.min(0, ...all), hi = Math.max(0, ...all), y = v => 8 + (H - B - 8) * (1 - (v - lo) / (hi - lo || 1));
    const band = (W - L - 8) / labels.length, bw = Math.min(22, (band - 10) / series.length);
    let g = "";
    for (let k = 0; k <= 4; k++) { const v = lo + (hi - lo) * k / 4; g += `<line x1="${L}" x2="${W - 8}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 5}" y="${y(v) + 4}" text-anchor="end">${pct(v, 0)}</text>`; }
    labels.forEach((l, i) => {
      const x0 = L + band * i + (band - bw * series.length) / 2;
      series.forEach((s, k) => { const v = s.v[i]; if (isFinite(v)) g += `<rect x="${x0 + bw * k + 1}" y="${Math.min(y(v), y(0))}" width="${bw - 2}" height="${Math.max(1, Math.abs(y(v) - y(0)))}" rx="2" fill="var(${s.c})" data-tip="${esc(s.name)} ${l}: ${pct(v)}"/>`; });
      g += `<text x="${L + band * (i + .5)}" y="${H - 6}" text-anchor="middle">${l}</text>`;
    });
    g += `<line x1="${L}" x2="${W - 8}" y1="${y(0)}" y2="${y(0)}" stroke="var(--ink2)"/>`;
    return legend(series) + `<svg viewBox="0 0 ${W} ${H}" role="img">${g}</svg>`;
  }
  const MESES = "Ene Feb Mar Abr May Jun Jul Ago Sep Oct Nov Dic".split(" ");
  const meses = s => table(["Año", ...MESES, "Total"], Object.keys(s.months).reverse().map(y => [y, ...s.months[y].map(v => (v == null ? "" : { html: `<td style="background:color-mix(in srgb,var(${v < 0 ? "--neg" : "--s3"}) ${Math.min(65, Math.round(Math.abs(v) * 500))}%,transparent)">${(v * 100).toFixed(1)}</td>` })), signo(s.years[y])]), "heat");

  /* Torta de asignación: el color sigue al ticker en la actual y en la propuesta. */
  function paleta(...listas) {
    const peso = {}; listas.forEach(l => l.forEach(x => { peso[x.t] = Math.max(peso[x.t] || 0, x.w); }));
    const orden = Object.keys(peso).filter(t => t !== "Caja").sort((a, b) => peso[b] - peso[a]);
    return t => (t === "Caja" ? "var(--ink2)" : orden.indexOf(t) < 8 ? `var(--k${orden.indexOf(t) + 1})` : "var(--otros)");
  }
  function donut(titulo, data, color) {
    if (!data.length) return "";
    const list = data.slice().sort((a, b) => b.w - a.w), tot = PM.sum(list.map(x => x.w));
    const resto = list.filter(x => color(x.t) === "var(--otros)");
    const items = list.filter(x => color(x.t) !== "var(--otros)").map(x => ({ ...x, c: color(x.t) }));
    if (resto.length) items.push({ t: resto.length === 1 ? resto[0].t : `Otros (${resto.length})`, w: PM.sum(resto.map(x => x.w)), c: "var(--otros)", tip: resto.map(x => `${x.t} ${pct(x.w / tot)}`).join("\n") });
    let off = 0;
    const arcos = items.map(x => {
      const len = x.w / tot * 100, gap = items.length > 1 ? Math.min(.6, len / 3) : 0;
      const c = `<circle r="15.915" cx="21" cy="21" fill="none" stroke="${x.c}" stroke-width="7" stroke-dasharray="${len - gap} ${100 - len + gap}" stroke-dashoffset="${25 - off}" data-tip="${esc(x.tip || `${x.t} ${pct(x.w / tot)}`)}"/>`;
      off += len; return c;
    }).join("");
    return `<figure class="torta"><figcaption>${titulo}</figcaption><div><svg viewBox="0 0 42 42" role="img" aria-label="${titulo}">${arcos}<text x="21" y="21" class="n">${list.length}</text><text x="21" y="26" class="s">${list.length === 1 ? "posición" : "posiciones"}</text></svg>
      <ul>${items.map(x => `<li><i style="background:${x.c}"></i><span>${esc(x.t)}</span><b>${pct(x.w / tot)}</b></li>`).join("")}</ul></div></figure>`;
  }
  function composicion() {
    const c = P(), tot = total(c);
    const cur = c.rows.map(r => ({ t: r.t, w: tot && INDEX.activos[r.t] ? value(r) / tot : 0 })).filter(x => x.w > 0);
    const prop = R && R.id === c.id ? R.tickers.map((t, i) => ({ t, w: R.prop.w[i] })).filter(x => x.w > .001) : [];
    if (prop.length && R.prop.cash > .001) prop.push({ t: "Caja", w: R.prop.cash });
    const tipos = {}; cur.forEach(x => { const k = TIPOS[INDEX.activos[x.t].tipo] || "Otros"; tipos[k] = (tipos[k] || 0) + x.w; });
    const porTipo = Object.entries(tipos).map(([t, w]) => ({ t, w }));
    return { cur, prop, porTipo };
  }

  /* ---------- pestañas ---------- */
  const current = () => (R.cur ? { w: R.cur, cash: 0 } : null);
  const stats = w => { const bt = PM.backtest(R.rows, R.al.dates, w.w, "q", R.rf); return { ...PM.metrics(bt.rets, R.rf, R.bench), exp: PM.dot(w.w, R.mu) + w.cash * R.rf, evol: PM.portVol(w.w, R.cov) }; };
  const nameOfSel = () => STRATS[R.sel];

  const TABS = {
    "Diagnóstico"() {
      const list = [];
      if (R.cur) list.push(["Tu cartera", stats(current()), current()]);
      list.push(["Propuesta", stats(R.prop), R.prop], [R.bm, PM.metrics(R.spy.rets, R.rf, R.bench), null]);
      const main = list[0][1];
      const kpi = [["Retorno anual (CAGR)", pct(main.cagr)], ["Volatilidad", pct(main.vol)], ["Sharpe", num(main.sharpe)], ["Peor caída", pct(main.mdd)], ["Beta vs " + R.bm, num(main.beta)], ["CVaR 95% diario", pct(main.cvar95)]];
      const M = [["CAGR", "cagr", pct], ["Volatilidad", "vol", pct], ["Sharpe", "sharpe", num], ["Sortino", "sortino", num], ["Peor caída", "mdd", pct], ["Calmar", "calmar", num], ["VaR 95% diario", "var95", pct], ["CVaR 95% diario", "cvar95", pct], ["Beta", "beta", num], ["Alpha anual", "alpha", pct], ["R²", "r2", num], ["Tracking error", "te", pct]];
      const n = R.tickers.length, corr = PM.correlation(R.cov), w = R.cur || R.prop.w, rc = PM.riskContrib(w, R.cov);
      const heat = v => ({ html: `<td style="background:color-mix(in srgb,var(${v > 0 ? "--neg" : "--s1"}) ${Math.round(Math.abs(v) * 55)}%,var(--mid))">${v.toFixed(2)}</td>` });
      const pairs = [];
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (corr[i][j] > .7) pairs.push(`${R.tickers[i]}–${R.tickers[j]} (${corr[i][j].toFixed(2)})`);
      return `<div class="kpis">${kpi.map(([k, v]) => `<div class="kpi"><small>${k} · ${list[0][0]}</small><b>${v}</b></div>`).join("")}</div>` +
        card("Comparación", table(["Métrica", ...list.map(x => x[0])], M.map(([l, k, f]) => [l, ...list.map(x => f(x[1][k]))])), `Histórico del ${R.al.dates[0]} al ${R.al.dates[R.al.dates.length - 1]}, rebalanceo trimestral. La propuesta se optimizó con estos mismos datos, así que su resultado está inflado: mirá «Backtest» para la prueba fuera de muestra.`) +
        card(`Peso vs. aporte al riesgo · ${R.cur ? "tu cartera" : "propuesta"}`, bars(R.tickers.map((t, i) => [t, w[i], rc[i]]).sort((a, b) => b[1] - a[1]), "Peso", "Aporte al riesgo")) +
        card("Correlaciones", table(["", ...R.tickers], corr.map((r, i) => [R.tickers[i], ...r.map(heat)]), "heat"), pairs.length ? "Pares muy parecidos (>0,70): " + pairs.join(", ") : "No hay pares con correlación mayor a 0,70.");
    },
    "Asignación"() {
      const w = R.prop.w, cur = R.cur;
      const accion = i => {
        if (i in R.fixed) return "Fija";
        if (!cur) return w[i] < .005 ? "Afuera" : w[i] < .02 ? "Marginal" : "Comprar";
        if (cur[i] > 0 && w[i] < .005) return "Sacar";
        const d = w[i] - cur[i]; return d > .01 ? "Subir" : d < -.01 ? "Bajar" : "Mantener";
      };
      const rows = R.tickers.map((t, i) => [t, cur ? pct(cur[i]) : "–", pct(w[i]), R.total ? usd((w[i] - (cur ? cur[i] : 0)) * R.total) : "–", accion(i), pct(R.mu[i]), pct(Math.sqrt(R.cov[i][i]))]).sort((a, b) => parseFloat(b[2]) - parseFloat(a[2]));
      if (R.prop.cash > .001) rows.push(["Caja (T-Bill)", "–", pct(R.prop.cash), R.total ? usd(R.prop.cash * R.total) : "–", "Sumar", pct(R.rf), "–"]);
      const keys = Object.keys(STRATS);
      const comp = R.tickers.map((t, i) => [t, ...keys.map(k => pct(R.strat[k].w[i], 0))]);
      comp.push(["Caja", ...keys.map(k => pct(R.strat[k].cash, 0))], ["Ret. esperado", ...keys.map(k => pct(PM.dot(R.strat[k].w, R.mu) + R.strat[k].cash * R.rf))], ["Volatilidad", ...keys.map(k => pct(PM.portVol(R.strat[k].w, R.cov)))]);
      const bd = PM.bounds(R.tickers.length, R.tope, R.fixed, uncapped(R.tickers)), front = PM.frontier(R.cov, R.mu, bd);
      const pt = (name, v, c, label, big) => ({ name, label, c, big, vol: PM.portVol(v, R.cov), ret: PM.dot(v, R.mu) });
      const pts = R.tickers.map((t, i) => pt(t, R.tickers.map((_, j) => (i === j ? 1 : 0)), "--ink2", t));
      if (cur) pts.push(pt("Tu cartera", cur, "--s2", "Actual", true));
      pts.push({ name: "Propuesta", label: "Propuesta", c: "--s3", big: true, vol: PM.portVol(w, R.cov), ret: PM.dot(w, R.mu) + R.prop.cash * R.rf });
      return card("Qué hacer · " + nameOfSel(), table(["Ticker", "Actual", "Objetivo", "Operación", "Acción", "Ret. esperado", "Volatilidad"], rows), "El retorno esperado es un supuesto (CAPM mezclado con historia y tus vistas), no un pronóstico. Cambiá la prima y el peso histórico para ver cuánto se mueve el resultado.") +
        card("Todas las estrategias", table(["Ticker", ...keys.map(k => STRATS[k].replace("Perfil ", "").replace(/ \(vol ≤ (\d+%)\)/, " $1"))], comp)) +
        card("Frontera eficiente", scatter([{ pts: front, c: "--s1" }], pts), "Respeta el tope por activo y las posiciones fijas, por eso tu cartera actual puede quedar por fuera de la línea.");
    },
    "Backtest"() {
      const series = [{ name: "Propuesta (dentro de muestra)", c: "--s1", v: R.propBT.eq }, { name: R.bm, c: "--s2", v: R.spy.eq }];
      if (R.curBT) series.push({ name: "Tu cartera", c: "--s3", v: R.curBT.eq });
      const reb = [["Diario", "d"], ["Mensual", "m"], ["Trimestral", "q"], ["Anual", "y"], ["Nunca", "n"]].map(([l, k]) => { const m = PM.metrics(PM.backtest(R.rows, R.al.dates, R.prop.w, k, R.rf).rets, R.rf); return [l, pct(m.cagr), pct(m.vol), num(m.sharpe), pct(m.mdd)]; });
      // Walk-forward: optimiza con 2 años y aplica el trimestre siguiente
      const L = 504, rows = R.rows, dates = R.al.dates, oos = [], od = [];
      let i = L;
      while (i < rows.length) {
        const j = Math.min(rows.length, i + 63), tr = rows.slice(i - L, i), cols = R.tickers.map((_, k) => tr.map(r => r[k]));
        const c = PM.covariance(cols), mu = PM.expectedReturns(cols, R.mkt.slice(i - L, i), R.rf, $("#erp").value / 100, $("#whist").value / 100);
        const s = weightsFor(R.sel, c, mu, R.fixed, R.tope, R.rf, R.tickers);
        const bt = PM.backtest(rows.slice(i, j), dates.slice(i, j), s.w, "n", R.rf);
        oos.push(...bt.rets); od.push(...dates.slice(i, j)); i = j;
      }
      let wf = card("Prueba fuera de muestra", "<p>Hace falta más de 2 años de historia común.</p>");
      if (oos.length > 126) {
        const eq = a => { let v = 1; return a.map(x => (v *= 1 + x)); };
        const sp = R.spy.rets.slice(L), a = PM.metrics(oos, R.rf), b = PM.metrics(sp, R.rf);
        wf = card("Prueba fuera de muestra (walk-forward)", lines([{ name: nameOfSel(), c: "--s1", v: eq(oos) }, { name: R.bm, c: "--s2", v: eq(sp) }], od, v => v.toFixed(2)) +
          table(["", "CAGR", "Volatilidad", "Sharpe", "Peor caída"], [["Estrategia", pct(a.cagr), pct(a.vol), num(a.sharpe), pct(a.mdd)], [R.bm, pct(b.cagr), pct(b.vol), num(b.sharpe), pct(b.mdd)]]),
          "Cada trimestre se optimiza solo con los 2 años anteriores. Es la medida más honesta de la estrategia, sin contar costos. La elección de tickers sigue siendo a posteriori.");
      }
      return card("Crecimiento de 1 dólar", lines(series, R.al.dates, v => v.toFixed(2))) +
        card("Caídas desde el máximo", lines(series.map(s => ({ ...s, v: PM.drawdownSeries(s.v) })), R.al.dates, v => pct(v, 0))) +
        card("Frecuencia de rebalanceo · propuesta", table(["Rebalanceo", "CAGR", "Volatilidad", "Sharpe", "Peor caída"], reb)) + wf;
    },
    "Rendimiento"() {
      const d = R.al.dates, series = [["Propuesta", R.propBT.rets, "--s1"], [R.bm, R.spy.rets, "--s2"]];
      if (R.curBT) series.unshift(["Tu cartera", R.curBT.rets, "--s3"]);
      const cal = series.map(([n, r, c]) => ({ name: n, c, ...PM.calendar(r, d) })), years = Object.keys(cal[0].years);
      let out = card("Retorno por año", columns(years, cal.map(s => ({ name: s.name, c: s.c, v: years.map(y => s.years[y]) }))) +
        table(["Año", ...cal.map(s => s.name)], years.slice().reverse().map(y => [y, ...cal.map(s => signo(s.years[y]))])), `El primer año arranca el ${d[0]} y el último llega al ${d[d.length - 1]}, así que pueden ser parciales.`);
      out += cal.filter(s => s.name !== R.bm).map(s => card(`Mes a mes · ${s.name}`, meses(s))).join("");
      const roll = series.map(([name, r, c]) => ({ name, c, v: PM.rolling(r, 252) }));
      if (roll[0].v.length > 20) out += card("Retorno de cada período de 12 meses", lines(roll, d.slice(251), v => pct(v, 0)), "Cada punto es lo que se ganó en los 12 meses anteriores a esa fecha.");
      out += card("Peores caídas", series.map(([n, r]) => `<h3>${esc(n)}</h3>` + table(["Desde el máximo", "Piso", "Caída", "Recuperada"], PM.drawdowns(r, d, 5).map(x => [x.start, x.trough, signo(x.depth), x.end || "Todavía no"]))).join(""));
      const w = R.cur || R.prop.w, ap = R.tickers.map((t, i) => [t, w[i], w[i] * PM.mean(R.cols[i]) * 252, PM.riskContrib(w, R.cov)[i]]).filter(x => x[1] > .001).sort((x, y) => y[2] - x[2]);
      out += card(`Quién aportó · ${R.cur ? "tu cartera" : "propuesta"}`, table(["Ticker", "Peso", "Aporte al retorno anual", "Aporte al riesgo"], ap.map(x => [x[0], pct(x[1]), signo(x[2]), pct(x[3])])), "Aporte al retorno: peso por el promedio anual simple del activo en el período, con el peso actual fijo.");
      return out;
    },
    "Táctico"() {
      const N = Math.min(TACT.n, R.tickers.length), d = R.al.dates;
      const modelos = [["mom", `Momentum: los ${N} mejores del último año`], ["dual", `Momentum dual: los ${N} mejores, solo si superan al T-Bill`], ["sma", "Tendencia: los que están sobre su media de 10 meses"]];
      if (R.rows.length < 378) return card("Modelos tácticos", "<p>Hacen falta al menos 18 meses de historia común.</p>");
      const res = modelos.map(([k, name]) => ({ k, name, ...PM.tactical(R.rows, d, k, N, R.rf) }));
      const base = [["Mantener la propuesta", R.propBT.rets.slice(252)], [R.bm, R.spy.rets.slice(252)]];
      const eq = a => { let v = 1; return a.map(x => (v *= 1 + x)); };
      const fila = (n, r) => { const m = PM.metrics(r, R.rf); return [n, pct(m.cagr), pct(m.vol), num(m.sharpe), pct(m.mdd)]; };
      const hoy = m => { const x = R.tickers.map((t, i) => [t, m.now[i]]).filter(p => p[1] > .001); const caja = 1 - PM.sum(x.map(p => p[1])); return x.map(p => `${p[0]} ${pct(p[1], 0)}`).concat(caja > .001 ? [`caja ${pct(caja, 0)}`] : []).join(", "); };
      const colores = ["--s1", "--s3", "--k7"];
      return card("Modelos tácticos sobre tus activos", `<div class="campos"><label>Cuántos activos tener en momentum<input data-tact type="number" min="1" max="${R.tickers.length}" value="${N}"></label></div>` +
          lines(res.map((m, i) => ({ name: m.name.split(":")[0], c: colores[i], v: eq(m.rets) })).concat([{ name: R.bm, c: "--s2", v: eq(base[1][1]) }]), res[0].dates, v => v.toFixed(2)) +
          table(["Modelo", "CAGR", "Volatilidad", "Sharpe", "Peor caída"], res.map(m => fila(m.name, m.rets)).concat(base.map(([n, r]) => fila(n, r)))),
          "Se revisan el primer día de cada mes usando solo precios anteriores. Sin costos ni impuestos, que en estos modelos pesan porque rotan mucho.") +
        card("Qué dice cada modelo hoy", table(["Modelo", "Tener"], res.map(m => [m.name.split(":")[0], hoy(m)])));
    },
    "Monte Carlo"() {
      const list = [["Propuesta", R.propBT, PM.dot(R.prop.w, R.mu) + R.prop.cash * R.rf]];
      if (R.curBT) list.push(["Tu cartera", R.curBT, PM.dot(R.cur, R.mu)]);
      const o = MC, start = o.start || R.total || 100000;
      const campo = (k, label, v, step) => `<label>${label}<input data-mc="${k}" type="number" step="${step}" value="${v}"></label>`;
      const form = card("Tu plan", `<div class="campos">${campo("start", "Capital inicial (US$)", Math.round(start), 1000)}${campo("monthly", "Aporte por mes (negativo = retiro)", o.monthly, 100)}${campo("years", "Años", o.years, 1)}${campo("goal", "Meta a alcanzar (US$, opcional)", o.goal || "", 10000)}</div>`);
      return form + list.map(([name, bt, exp]) => {
        const adj = exp - PM.mean(bt.rets) * 252, mc = PM.monteCarlo(bt.rets, o.years, 2000, 7, adj, { start, monthly: o.monthly, goal: o.goal });
        const lab = mc.bands[0].map((_, i) => (i / 12).toFixed(1) + "a");
        const q = ["Muy malo (5%)", "Malo (25%)", "Mediano", "Bueno (75%)", "Muy bueno (95%)"];
        const extra = [`Probabilidad de terminar con menos de lo que pusiste: ${pct(mc.pLoss)}`];
        if (o.monthly < 0) extra.push(`Probabilidad de quedarte sin plata: ${pct(mc.pRuin)}`);
        if (o.goal) extra.push(`Probabilidad de llegar a ${usd(o.goal)}: ${pct(mc.pGoal)}`);
        return card(`${name}: ${o.years} años simulados`, lines([{ name: "Percentil 95", c: "--s3", v: mc.bands[4] }, { name: "Mediana", c: "--s1", v: mc.bands[2] }, { name: "Percentil 5", c: "--s2", v: mc.bands[0] }], lab, corto) +
          `<p class="destacado">${extra.join("<br>")}</p>` + table(["Escenario", "Valor final"], mc.bands.map((b, i) => [q[i], usd(b[b.length - 1])])),
          `2.000 trayectorias armadas con bloques de 1 mes de la historia, con la media ajustada al retorno esperado (${pct(exp)} anual). No descuenta inflación ni impuestos.`);
      }).join("");
    },
    "Escenarios y factores"() {
      const periods = [["PASO Argentina 2019", "2019-08-09", "2019-08-30"], ["Caída fin de 2018", "2018-09-20", "2018-12-24"], ["COVID 2020", "2020-02-19", "2020-03-23"], ["Suba de tasas 2022", "2022-01-03", "2022-10-12"], ["Aranceles 2025", "2025-02-19", "2025-04-08"]];
      const run = (w, from, to) => {
        const ok = R.tickers.map((t, i) => i).filter(i => { const s = cache[R.tickers[i]]; return INDEX.fechas[s.s] <= from && w[i] > 0; });
        const inv = PM.sum(w), cover = PM.sum(ok.map(i => w[i])); if (!(cover >= .5 * inv)) return "–";
        const al = PM.alignReturns(INDEX.fechas, cache, ok.map(i => R.tickers[i]), from, to); if (!al.rows.length) return "–";
        const bt = PM.backtest(al.rows, al.dates, ok.map(i => w[i] * inv / cover), "n");
        return pct(bt.eq[bt.eq.length - 1] - 1) + (cover < inv - .001 ? ` (${pct(cover / inv, 0)})` : "");
      };
      const spyRun = (a, b) => { const al = PM.alignReturns(INDEX.fechas, cache, ["SPY"], a, b); return al.rows.length ? pct(al.rows.reduce((v, r) => v * (1 + r[0]), 1) - 1) : "–"; };
      const stress = periods.map(([n, a, b]) => [n, R.cur ? run(R.cur, a, b) : "–", run(R.prop.w, a, b), spyRun(a, b)]);
      let out = card("Escenarios históricos", table(["Período", "Tu cartera", "Propuesta", "SPY"], stress), "Entre paréntesis: parte de la cartera que ya cotizaba en ese momento; el cálculo usa solo esa parte.");
      if (FACTORS.every(t => cache[t])) {
        const al = PM.alignReturns(INDEX.fechas, cache, [...R.tickers, ...FACTORS], R.al.dates[0]);
        const n = R.tickers.length, f = k => al.cols[n + k];
        const X = [f(0), f(1).map((v, i) => v - f(0)[i]), f(2).map((v, i) => v - f(3)[i]), f(4).map((v, i) => v - f(0)[i]), f(5)];
        const reg = w => PM.regress(PM.backtest(al.rows.map(r => r.slice(0, n)), al.dates, w, "d", R.rf).rets, X);
        const a = reg(R.prop.w), b = R.cur && reg(R.cur);
        const names = ["Mercado (SPY)", "Tamaño chico (IWM−SPY)", "Valor (IWD−IWF)", "Momentum (MTUM−SPY)", "Duración (IEF)"];
        out += card("Exposición a factores", table(["Factor", "Tu cartera", "Propuesta"], names.map((l, i) => [l, b ? num(b.betas[i]) : "–", num(a.betas[i])]).concat([["R²", b ? num(b.r2) : "–", num(a.r2)]])), "Regresión diaria contra ETFs como aproximación a los factores; no son los factores académicos de Fama-French.");
      }
      return out;
    },
    "Argentina y superposición"() {
      let out = "";
      const w = R.cur || R.prop.w;
      if (AR) {
        const rows = R.tickers.map((t, i) => {
          const b = LOCAL[t] || t, l = AR.liquidez[b], pos = R.total ? w[i] * R.total : null;
          if (!l) return [t, b + ".BA", "sin dato", "–", "–"];
          return [t, b + ".BA", usd(l.usd), pos ? usd(pos) : "–", pos ? num(pos / (l.usd * .1), 1) : "–"];
        });
        out += card(`Liquidez en BYMA · CCL ${Math.round(AR.ccl)} (${AR.fecha})`, table(["Ticker", "Local", "Volumen diario (USD)", "Tu posición", "Ruedas para salir"], rows), "«Ruedas para salir» supone vender como máximo el 10% del volumen diario. Aplica solo a lo que tengas en BYMA; lo que está en el exterior tiene la liquidez de NYSE/Nasdaq.");
      } else out += card("Liquidez en BYMA", "<p>Todavía no hay datos: se generan al correr el workflow «Datos y publicación».</p>");
      if (HOLD) {
        const look = {};
        R.tickers.forEach((t, i) => { if (HOLD[t]) Object.entries(HOLD[t]).forEach(([s, p]) => { (look[s] = look[s] || { etf: 0, via: [] }); look[s].etf += p * w[i]; look[s].via.push(t); }); });
        const rows = Object.entries(look).map(([s, v]) => { const i = R.tickers.indexOf(s), d = i >= 0 ? w[i] : 0; return { s, d, ...v, tot: d + v.etf }; })
          .filter(r => r.d > 0 || r.via.length > 1).sort((a, b) => b.tot - a.tot).slice(0, 15);
        out += card("Exposición repetida", rows.length ? table(["Empresa", "Directa", "Vía ETFs", "Total", "ETFs"], rows.map(r => [esc(r.s), pct(r.d), pct(r.etf), pct(r.tot), esc(r.via.join(", "))])) : "<p>No aparecen repeticiones entre las 10 principales posiciones de tus ETFs.</p>", "Mira solo las 10 principales posiciones de cada ETF, así que la superposición real es igual o mayor.");
      } else out += card("Superposición de ETFs", "<p>Todavía no hay datos de composición: se generan al correr el workflow.</p>");
      return out;
    },
  };

  function render() {
    charts = charts.filter(c => c.keep);
    $("#tabs").innerHTML = Object.keys(TABS).map(k => `<button role="tab" aria-selected="${k === tab}">${k}</button>`).join("");
    try { $("#out").innerHTML = TABS[tab](); }
    catch (e) { console.error(e); $("#out").innerHTML = card("No se pudo calcular", `<p>${esc(e.message)}</p>`); }
  }

  /* ---------- editor ---------- */
  let toastT;
  function toast(msg) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 4000); }

  const total = c => PM.sum(c.rows.map(r => (INDEX.activos[r.t] ? value(r) : 0)));
  function drawSide() {
    $("#lista").innerHTML = DB.list.map(c => `<button class="pitem" data-id="${c.id}" aria-current="${c.id === DB.active}"><b>${esc(c.name)}</b><small>${c.rows.length} activos${total(c) ? ", " + usd(total(c)) : ""}</small></button>`).join("");
  }
  function drawRows() {
    const c = P(), tot = total(c);
    $("#nombre").value = c.name;
    $("#vistas").value = c.views;
    $("#total").textContent = tot ? usd(tot) : "Sin montos cargados";
    $("#filas").innerHTML = c.rows.map((r, i) => {
      const a = INDEX.activos[r.t], px = lastPrice(r.t), v = a ? value(r) : 0;
      return `<tr data-i="${i}"><td><b>${esc(r.t)}</b><small>${a ? TIPOS[a.tipo] || a.tipo : "sin datos todavía"}</small></td>
        <td class="ocultable">${px ? "US$ " + px.toFixed(2) : "–"}</td>
        <td><div class="monto"><input class="q" type="number" min="0" step="any" value="${r.q || ""}" placeholder="0" aria-label="Cantidad de ${esc(r.t)}"><select class="u" aria-label="Unidad"><option value="usd"${r.u === "usd" ? " selected" : ""}>US$</option><option value="sh"${r.u === "sh" ? " selected" : ""}>acciones</option></select></div></td>
        <td class="peso">${tot && v ? pct(v / tot) : "–"}</td>
        <td><button class="lock" aria-pressed="${r.fixed}" title="Fija: el optimizador no la mueve">${r.fixed ? "Fija" : "Libre"}</button></td>
        <td><button class="del" title="Quitar ${esc(r.t)}" aria-label="Quitar ${esc(r.t)}">✕</button></td></tr>`;
    }).join("");
    $("#vacio").hidden = c.rows.length > 0;
    drawStrip();
  }

  function drawStrip() {
    const { cur, prop, porTipo } = composicion(), color = paleta(cur, prop);
    $("#franjas").innerHTML = cur.length || prop.length ? `<div class="tortas">${donut("Tu cartera hoy", cur, color)}${donut(R ? "Propuesta: " + nameOfSel() : "Propuesta", prop, color)}${donut("Hoy por tipo", porTipo, paleta(porTipo))}</div>` : "";
  }

  let timer;
  function cambio(redraw = true) {
    limpiarSugerencias();
    guardar(); if (redraw) drawRows(); drawSide();
    clearTimeout(timer); timer = setTimeout(recalcular, 350);
  }
  async function recalcular() {
    const c = P();
    const usable = c.rows.filter(r => INDEX.activos[r.t]).length;
    if (usable < 2) {
      seq++; R = null; $("#tabs").hidden = true; $("#out").innerHTML = ""; $("#avisos").innerHTML = ""; $("#aplicar").disabled = true;
      await Promise.all(c.rows.filter(r => INDEX.activos[r.t]).map(r => serie(r.t))); drawRows(); drawSide(); return;
    }
    $("#estado").textContent = "Calculando…";
    await new Promise(r => setTimeout(r, 20));
    const id = c.id;
    try { await analizar(); if (R) R.id = id; drawStrip(); $("#aplicar").disabled = false; }
    catch (e) { console.error(e); R = null; $("#avisos").innerHTML = `<p class="aviso">${esc(e.message)}</p>`; $("#out").innerHTML = ""; $("#tabs").hidden = true; $("#aplicar").disabled = true; drawStrip(); }
    $("#estado").textContent = "";
  }
  async function abrir(id) {
    DB.active = id; guardar(); R = null; limpiarSugerencias();
    await Promise.all(P().rows.filter(r => INDEX.activos[r.t]).map(r => serie(r.t)));
    drawRows(); drawSide(); vista("cartera"); recalcular();
  }
  async function agregar(tickers) {
    const c = P(); let n = 0;
    for (let t of tickers) {
      t = ALIAS[t] || t;
      if (c.rows.some(r => r.t === t)) continue;
      c.rows.push({ t, q: 0, u: "usd", fixed: false }); n++;
      if (INDEX.activos[t]) await serie(t);
    }
    if (n) cambio(); return n;
  }

  /* ---------- completar cartera ---------- */
  let SEMANAL = null, SUG = null;
  // Inversos y apalancados: pierden valor con el paso del tiempo, no sirven para una cartera de largo plazo
  const NO_SUGERIR = new Set(("SH PSQ DOG RWM SDS QID DXD TWM SPXU SPXS SQQQ SDOW SRTY TZA SOXS SSO QLD DDM UWM UPRO SPXL TQQQ UDOW TNA URTY SOXL TECL TECS FAS FAZ LABU LABD YINN YANG TMF TMV TBT TBF UVXY VXX VIXY SVXY UVIX SVIX TSLL TSLQ NVDL NVDQ CONL BITX MSTU MSTZ").split(" "));
  const NO_APTOS = /\d(\.\d+)?X\b|daily|inverse|\bbear\b|\bbull\b|ultrapro|ultrashort|proshares (ultra|short) |weeklypay|yieldmax|option income/i;
  const limpiarSugerencias = () => { SUG = null; $("#sugerencias").innerHTML = ""; };

  async function buscarFaltantes() {
    const c = P(), box = $("#sugerencias"), btn = $("#completar");
    const base = c.rows.filter(r => INDEX.activos[r.t]);
    if (!base.length) return toast("Agregá al menos un activo y después buscá los que faltan.");
    btn.disabled = true; btn.textContent = "Buscando…";
    try {
      if (!SEMANAL) SEMANAL = await getJSON("data/semanal.json");
      await Promise.all([...base.map(r => r.t), "SPY"].map(serie));
      const { from, to } = ventana(), W = SEMANAL.fechas;
      let i1 = W.findIndex(d => d > to); if (i1 < 0) i1 = W.length;
      const i0 = Math.max(0, W.findIndex(d => d >= from)), n = i1 - i0;
      if (n < 52) throw new Error("Para buscar hace falta al menos un año dentro de los últimos cinco.");
      const clean = t => { const a = SEMANAL.r[t]; if (!a) return null; const s = a.slice(i0, i1); let gaps = 0; const out = s.map(x => { if (x == null) { gaps++; return 0; } return x / 1e4; }); return gaps <= n * .02 && out.every(x => Math.abs(x) < .8) ? out : null; };
      const ret = {}, rf = INDEX.risk_free_rate || 0, adv = +$("#c-adv").value * 1e6, tipo = $("#c-tipo").value, cand = [];
      const corto = [];
      for (const r of base) { const s = clean(r.t); if (s) ret[r.t] = s; else corto.push(r.t); }
      const usables = base.filter(r => ret[r.t]);
      if (!usables.length) throw new Error("Tus activos no tienen historia suficiente para este período. Probá con 3 años.");
      for (const [t, a] of Object.entries(INDEX.activos)) {
        if (ret[t] || NO_SUGERIR.has(t) || !a.adv || a.adv < (a.tipo === "equity" ? adv : adv / 10)) continue;
        if (a.tipo !== "equity" && (a.beta < -0.3 || NO_APTOS.test(a.nombre || ""))) continue; // otros inversos y apalancados
        if ((tipo === "equity" && a.tipo !== "equity") || (tipo === "etf" && a.tipo === "equity")) continue;
        const s = clean(t); if (!s) continue;
        const vol = PM.std(s) * Math.sqrt(52);
        if (vol > .6 || (a.tipo === "equity" && vol < .08)) continue; // apalancados y precios "clavados" por una compra anunciada
        ret[t] = s; cand.push(t);
      }
      const bench = clean("SPY"), tot = PM.sum(usables.map(value)), names = usables.map(r => r.t);
      // referencia: tu cartera de hoy; sin montos, partes iguales
      const w0 = usables.map(r => (tot ? value(r) / tot : 1 / usables.length));
      const fixed = tot ? usables.filter(r => r.fixed).map(r => r.t) : [];
      const opts = { base: names, w0, fixed, cand, k: +$("#c-n").value, rf, erp: $("#erp").value / 100, wHist: $("#whist").value / 100,
        cap: Math.max(.01, $("#tope").value / 100), uncapped: ["VGSH", "SHY", "BIL", "SGOV"],
        etf: cand.filter(t => INDEX.activos[t].tipo !== "equity"), minEtf: tipo === "mix" ? Math.ceil(+$("#c-n").value / 2) : 0 };
      await new Promise(r => setTimeout(r, 30));
      const found = PM.completar({ ...opts, ret, bench });

      // prueba fuera de muestra: elegir sin ver el último año y medir en ese año
      let prueba = null;
      if (n >= 156) {
        const cut = a => a.slice(0, n - 52), past = {}; Object.keys(ret).forEach(t => { past[t] = cut(ret[t]); });
        const con = PM.completar({ ...opts, ret: past, bench: cut(bench) });
        const medir = (set, w) => { const r = bench.slice(n - 52).map((_, i) => PM.sum(set.map((t, j) => w[j] * ret[t][n - 52 + i]))); return { v: r.reduce((a, x) => a * (1 + x), 1) - 1, vol: PM.std(r) * Math.sqrt(52) }; };
        if (con.added.length) prueba = { sin: medir(names, w0), con: medir(con.set, con.w), elegidos: con.added };
      }

      if (!found.added.length) {
        box.innerHTML = `<p class="aviso">Revisé ${cand.length} activos y ninguno sube el retorno <b>y</b> baja la volatilidad de esta cartera con estos filtros. Probá con otra historia, menos liquidez mínima o un tope distinto.</p>`;
        return;
      }

      // ajuste fino sobre datos diarios, sin perder ninguna de las dos mejoras
      const D = INDEX.fechas;
      await Promise.all(found.added.map(serie));
      const al = PM.alignReturns(D, cache, [...found.set, "SPY"], from, to), m = found.set.length, cols = al.cols.slice(0, m), rows = al.rows.map(r => r.slice(0, m));
      const cov = PM.covariance(cols), mu = PM.expectedReturns(cols, al.cols[m], rf, opts.erp, opts.wHist);
      const lo = found.set.map((t, i) => (fixed.includes(t) ? found.w[i] : opts.minEtf && found.added.includes(t) && opts.etf.includes(t) ? found.w[i] : 0));
      const hi = found.set.map((t, i) => (fixed.includes(t) ? found.w[i] : opts.uncapped.includes(t) ? 1 : Math.max(opts.cap, found.w[i])));
      const w = PM.mejorar(cov, mu, { lo, hi, total: 1 }, found.w, rf);
      const hoy = found.set.map((_, i) => w0[i] || 0);
      const medidas = x => { const bt = PM.metrics(PM.backtest(rows, al.dates, x, "q", rf).rets, rf), exp = PM.dot(x, mu), vol = PM.portVol(x, cov); return { exp, vol, sharpe: (exp - rf) / vol, cagr: bt.cagr, real: bt.vol, mdd: bt.mdd }; };
      const antes = medidas(hoy), despues = medidas(w);
      SUG = { id: c.id, despues: { tickers: found.set, w, cash: 0 }, total: tot, extra: base.filter(r => !ret[r.t]).map(r => ({ ...r })) };

      const corr = PM.correlation(cov);
      const filas = found.set.map((t, i) => {
        const a = INDEX.activos[t], nuevo = i >= names.length;
        return { p: w[i], celdas: [`<b>${esc(t)}</b><small>${esc(a.nombre || "")}</small>`, TIPOS[a.tipo] || a.tipo, nuevo ? "Sumar" : fixed.includes(t) ? "Fija" : w[i] < .005 ? "Sacar" : w[i] < hoy[i] - .005 ? "Bajar" : w[i] > hoy[i] + .005 ? "Subir" : "Mantener",
          pct(hoy[i]), pct(w[i]), tot ? usd((w[i] - hoy[i]) * tot) : "–", pct(PM.metrics(cols[i], rf).cagr), pct(PM.metrics(cols[i], rf).vol), nuevo ? num(Math.max(...names.map((_, j) => corr[i][j]))) : "–"] };
      }).filter(f => f.p >= .005 || f.celdas[3] !== pct(0)).sort((a, b) => b.p - a.p).map(f => f.celdas);
      const M = [["Retorno esperado", "exp", pct], ["Retorno histórico anual", "cagr", pct], ["Volatilidad histórica", "real", pct], ["Peor caída", "mdd", pct], ["Sharpe esperado", "sharpe", num]];
      const cumple = despues.exp > antes.exp && despues.cagr > antes.cagr && despues.real < antes.real;
      const dos = prueba && (prueba.con.v > prueba.sin.v && prueba.con.vol < prueba.sin.vol);
      const nEtf = found.added.filter(t => opts.etf.includes(t)).length, palabra = "ETF nuevo";
      const aviso = opts.minEtf && nEtf < Math.min(opts.minEtf, found.added.length) ? `<p class="aviso">${nEtf ? (nEtf === 1 ? `Solo 1 ${palabra} cumple` : `Solo ${nEtf} ETF nuevos cumplen`) : "Ningún " + palabra + " cumple"} a la vez las dos condiciones con esta cartera. Un ETF diversificado suele bajar la volatilidad, pero rinde menos que acciones como las que ya tenés.</p>` : "";
      const antesT = names.map((t, i) => ({ t, w: w0[i] })), despuesT = found.set.map((t, i) => ({ t, w: w[i] })).filter(x => x.w >= .005), col = paleta(antesT, despuesT);
      box.innerHTML = `<h3>Qué sumar (revisé ${cand.length} activos, ${opts.etf.length} de ellos ETF y bonos)</h3>` + aviso +
        `<div class="tortas">${donut(tot ? "Hoy" : "Hoy (partes iguales)", antesT, col)}${donut("Completada", despuesT, col)}</div>` +
        table(["Ticker", "Tipo", "Acción", tot ? "Hoy" : "Hoy (partes iguales)", "Nuevo", "Operación", "Retorno anual en el período", "Volatilidad sola", "Correlación máx. con lo tuyo"], filas) +
        `<h3>${cumple ? "Gana más y se mueve menos" : "Antes y después"}</h3>` + table(["", tot ? "Tu cartera hoy" : "Tus activos", "Completada"], M.map(([l, k, f]) => [l, f(antes[k]), f(despues[k])])) +
        (cumple ? "" : `<p class="aviso">Con datos diarios no se cumplen las dos mejoras a la vez; tomala con más cuidado.</p>`) +
        (prueba ? `<h3>Prueba con el último año, que la búsqueda no vio</h3>` + table(["", "Rindió", "Volatilidad"], [[tot ? "Tu cartera" : "Tus activos", pct(prueba.sin.v), pct(prueba.sin.vol)], ["Completada", pct(prueba.con.v), pct(prueba.con.vol)]]) +
          `<p class="${dos ? "nota" : "aviso"}">Hace un año habría sumado ${esc(prueba.elegidos.join(", "))}. ${dos ? "Ese año se cumplieron las dos mejoras." : "Ese año no se cumplieron las dos: lo que pasó antes no asegura lo que viene."}</p>` : "") +
        (corto.length ? `<p class="aviso">Sin historia suficiente, no entraron en la búsqueda: ${esc(corto.join(", "))}.</p>` : "") +
        `<p><button id="usar" class="primario">Crear cartera completada</button></p><p class="nota">Cada activo sumado subió el retorno y bajó la volatilidad en las dos mitades del período elegido. Es historia, no una garantía.</p>`;
    } catch (e) { console.error(e); box.innerHTML = `<p class="aviso">${esc(e.message)}</p>`; }
    finally { btn.disabled = false; btn.textContent = "Buscar activos faltantes"; }
  }

  function usarSugerencia() {
    if (!SUG) return;
    const d = SUG.despues, base = SUG.total || 100000;
    const rows = d.tickers.map((t, i) => ({ t, q: Math.round(d.w[i] * base), u: "usd", fixed: false })).filter(r => r.q > 0);
    const c = nueva(`${P().name} (completada)`, rows.concat(SUG.extra)), cash = d.cash;
    DB.list.push(c); abrir(c.id);
    toast("Cartera completada creada" + (cash > .001 ? `. Quedan ${pct(cash)} en caja, fuera de la lista.` : "."));
  }

  /* ---------- explorador ---------- */
  let orden = { col: "sharpe", dir: -1 };
  function drawExplorar() {
    const q = $("#q").value.trim().toUpperCase(), tipo = $("#ftipo").value;
    const list = Object.entries(INDEX.activos).map(([t, a]) => ({ t, ...a })).filter(a => (!q || a.t.includes(q)) && (!tipo || a.tipo === tipo))
      .sort((a, b) => { const x = a[orden.col], y = b[orden.col]; return x == null ? 1 : y == null ? -1 : (typeof x === "string" ? x.localeCompare(y) : x - y) * orden.dir; });
    drawExplorar.list = list;
    const en = new Set(P().rows.map(r => r.t));
    const cols = [["t", "Ticker"], ["tipo", "Tipo"], ["ret", "Retorno anual"], ["vol", "Volatilidad"], ["sharpe", "Sharpe"], ["beta", "Beta"], ["adv", "Volumen diario"]];
    $("#uni").innerHTML = `<thead><tr><th></th>${cols.map(([k, l]) => `<th data-col="${k}" tabindex="0">${l}${orden.col === k ? (orden.dir > 0 ? " ↑" : " ↓") : ""}</th>`).join("")}</tr></thead><tbody>${list.slice(0, 150).map(a =>
      `<tr><td><button class="add" data-t="${esc(a.t)}"${en.has(a.t) ? " disabled" : ""}>${en.has(a.t) ? "✓" : "+"}</button></td><td><b>${esc(a.t)}</b></td><td>${TIPOS[a.tipo] || a.tipo}</td><td>${pct(a.ret)}</td><td>${pct(a.vol)}</td><td>${num(a.sharpe)}</td><td>${num(a.beta)}</td><td>${a.adv ? "US$ " + (a.adv / 1e6).toFixed(1) + " M" : "–"}</td></tr>`).join("")}</tbody>`;
    $("#conteo").textContent = `${list.length} activos${list.length > 150 ? ", se muestran 150: afiná la búsqueda" : ""}. Se agregan a «${P().name}».`;
  }

  /* ---------- comparar carteras ---------- */
  async function drawComparar() {
    const box = $("#comp"), list = DB.list.filter(c => c.rows.some(r => INDEX.activos[r.t] && r.q > 0));
    charts = charts.filter(c => !c.keep);
    if (!list.length) { box.innerHTML = card("Todavía no hay qué comparar", "<p>Cargá montos en al menos una cartera.</p>"); return; }
    const tickers = [...new Set(list.flatMap(c => c.rows.filter(r => INDEX.activos[r.t] && r.q > 0).map(r => r.t)).concat("SPY"))];
    await Promise.all(tickers.map(serie));
    const D = INDEX.fechas, last = D[D.length - 1], from = (Number(last.slice(0, 4)) - +$("#anios").value) + last.slice(4);
    const al = PM.alignReturns(D, cache, tickers, from);
    if (al.rows.length < 60) { box.innerHTML = card("Historia común insuficiente", "<p>Algún activo cotiza hace muy poco para compararlos en el mismo período.</p>"); return; }
    const rf = INDEX.risk_free_rate || 0, bench = al.cols[tickers.indexOf("SPY")];
    const res = list.map(c => {
      const tot = total(c), w = tickers.map(t => { const r = c.rows.find(r => r.t === t); return r && tot ? value(r) / tot : 0; });
      const bt = PM.backtest(al.rows, al.dates, w, "q", rf), k = w.indexOf(Math.max(...w));
      return { name: c.name, tot, bt, m: PM.metrics(bt.rets, rf, bench), top: `${tickers[k]} ${pct(w[k], 0)}` };
    });
    const series = res.slice(0, 5).map((r, i) => ({ name: r.name, c: `--k${i + 1}`, v: r.bt.eq }));
    series.push({ name: "SPY", c: "--otros", v: PM.backtest(al.rows, al.dates, tickers.map(t => (t === "SPY" ? 1 : 0)), "n").eq });
    const before = charts.length, html = lines(series, al.dates, v => v.toFixed(2)); charts.slice(before).forEach(c => { c.keep = true; });
    const filas = [["Valor", r => usd(r.tot)], ["Posición más grande", r => r.top], ["CAGR", r => pct(r.m.cagr)], ["Volatilidad", r => pct(r.m.vol)], ["Sharpe", r => num(r.m.sharpe)], ["Peor caída", r => pct(r.m.mdd)], ["Beta vs SPY", r => num(r.m.beta)], ["CVaR 95% diario", r => pct(r.m.cvar95)]];
    const cols = al.cols, cov = PM.covariance(cols), mu = PM.expectedReturns(cols, bench, rf, $("#erp").value / 100, $("#whist").value / 100);
    const sub = idx => ({ cov: idx.map(i => idx.map(j => cov[i][j])), mu: idx.map(i => mu[i]), bd: PM.bounds(idx.length) });
    const curves = [], points = [], mejora = [];
    const union = [...new Set(list.flatMap(c => c.rows.filter(r => INDEX.activos[r.t] && r.q > 0).map(r => r.t)))].map(t => tickers.indexOf(t));
    if (union.length > 1) { const u = sub(union); curves.push({ name: "Frontera con todos los activos", c: "--otros", dash: true, pts: PM.frontier(u.cov, u.mu, u.bd) }); }
    list.slice(0, 5).forEach((c, k) => {
      const tot = total(c), own = c.rows.filter(r => INDEX.activos[r.t] && r.q > 0), idx = own.map(r => tickers.indexOf(r.t)), w = own.map(r => value(r) / tot), m = sub(idx);
      const vol = PM.portVol(w, m.cov), ret = PM.dot(w, m.mu), color = `--k${k + 1}`;
      points.push({ name: c.name, label: c.name.slice(0, 18), c: color, big: true, vol, ret });
      if (idx.length < 2) return mejora.push([c.name, pct(vol), pct(ret), "–", "–"]);
      curves.push({ name: c.name, c: color, dash: k % 2 === 1, pts: PM.frontier(m.cov, m.mu, m.bd) });
      const best = PM.targetVol(m.cov, m.mu, m.bd, vol, rf);
      mejora.push([c.name, pct(vol), pct(ret), pct(best.ret), best.ret - ret > .001 ? "+" + pct(best.ret - ret) : "Ya está sobre la frontera"]);
    });
    const spy = tickers.indexOf("SPY");
    points.push({ name: "SPY", label: "SPY", c: "--ink2", vol: Math.sqrt(cov[spy][spy]), ret: mu[spy] });
    const frontera = card("Frontera eficiente", legend(curves) + scatter(curves, points) +
      table(["Cartera", "Volatilidad", "Retorno esperado", "Con sus activos y ese riesgo", "Diferencia"], mejora.map(f => f.map((x, i) => (i ? x : esc(x))))),
      "Cada línea muestra lo mejor que se puede lograr repartiendo los activos de esa cartera, sin tope por activo y sin posiciones fijas. Si dos carteras tienen los mismos activos, sus líneas coinciden. El retorno esperado es un supuesto, no un pronóstico.");
    box.innerHTML = frontera + card("Tus carteras lado a lado", table(["", ...res.map(r => esc(r.name))], filas.map(([l, f]) => [l, ...res.map(r => esc(f(r)))])), `Mismo período para todas: ${al.dates[0]} a ${al.dates[al.dates.length - 1]}, con los pesos de hoy. Una cartera propuesta o completada se eligió mirando este mismo pasado, así que acá se ve mejor de lo que es.`) +
      card("Crecimiento de 1 dólar", html, res.length > 5 ? "El gráfico muestra las primeras 5." : "");
  }

  function vista(v) {
    document.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-current", b.dataset.view === v));
    ["cartera", "explorar", "comparar"].forEach(k => { $("#v-" + k).hidden = k !== v; });
    if (v === "explorar") drawExplorar();
    if (v === "comparar") drawComparar();
  }

  /* ---------- informe descargable ---------- */
  function informe() {
    const fecha = INDEX.fechas[INDEX.fechas.length - 1], { cur, prop } = composicion(), color = paleta(cur, prop);
    const w = R.cur || R.prop.w, quien = R.cur ? "Tu cartera" : "Propuesta";
    const list = [];
    if (R.cur) list.push(["Tu cartera", R.curBT, "--s3"]);
    list.push(["Propuesta", R.propBT, "--s1"], [R.bm, R.spy, "--s2"]);
    const met = list.map(([n, bt]) => PM.metrics(bt.rets, R.rf, R.bench)), main = met[0];
    const kpi = [["Retorno anual", pct(main.cagr)], ["Volatilidad", pct(main.vol)], ["Sharpe", num(main.sharpe)], ["Peor caída", pct(main.mdd)], ["Beta vs " + R.bm, num(main.beta)]];
    const M = [["Retorno anual (CAGR)", "cagr", pct], ["Volatilidad", "vol", pct], ["Sharpe", "sharpe", num], ["Sortino", "sortino", num], ["Peor caída", "mdd", pct], ["VaR 95% diario", "var95", pct], ["Beta", "beta", num], ["Alpha anual", "alpha", pct]];
    const series = list.map(([name, bt, c]) => ({ name, c, v: bt.eq }));
    const pos = R.tickers.map((t, i) => ({ t, a: R.cur ? R.cur[i] : null, p: R.prop.w[i], i })).filter(x => x.p > .001 || x.a > .001).sort((x, y) => (y.a || 0) - (x.a || 0) || y.p - x.p);
    const filas = pos.map(x => [{ html: `<td><b>${esc(x.t)}</b><small>${esc(INDEX.activos[x.t].nombre || TIPOS[INDEX.activos[x.t].tipo] || "")}</small></td>` },
      x.a == null ? "–" : pct(x.a), pct(x.p), R.total ? usd((x.p - (x.a || 0)) * R.total) : "–", pct(R.mu[x.i]), pct(Math.sqrt(R.cov[x.i][x.i]))]);
    if (R.prop.cash > .001) filas.push(["Caja (T-Bill)", "–", pct(R.prop.cash), R.total ? usd(R.prop.cash * R.total) : "–", pct(R.rf), "–"]);
    const cal = list.map(([n, bt]) => PM.calendar(bt.rets, R.al.dates)), years = Object.keys(cal[0].years);
    const corr = PM.correlation(R.cov);
    const heat = v => ({ html: `<td style="background:color-mix(in srgb,var(${v > 0 ? "--neg" : "--s1"}) ${Math.round(Math.abs(v) * 55)}%,#fff)">${v.toFixed(2)}</td>` });
    return `<header><div><p class="marcai">Portfolio Lab</p><h1>${esc(P().name)}</h1><p>Informe de cartera con precios al ${fecha}. Historia analizada: ${R.al.dates[0]} a ${R.al.dates[R.al.dates.length - 1]}.</p></div>
        <div class="monto-i">${R.total ? `<b>${usd(R.total)}</b><span>valor de la cartera</span>` : ""}</div></header>
      <div class="kpis-i">${kpi.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("")}</div>
      <p class="nota">Indicadores de: ${quien.toLowerCase()}. Rebalanceo trimestral.</p>
      <section><h2>Asignación</h2><div class="tortas">${donut("Hoy", cur, color)}${donut("Propuesta: " + nameOfSel(), prop, color)}</div></section>
      <section class="parte"><h2>Posiciones y operaciones</h2>${table(["Activo", "Hoy", "Objetivo", "Operación", "Ret. esperado", "Volatilidad"], filas)}</section>
      <section class="salto"><h2>Crecimiento de 1 dólar</h2>${lines(series, R.al.dates, v => v.toFixed(2))}</section>
      <section><h2>Caídas desde el máximo</h2>${lines(series.map(s => ({ ...s, v: PM.drawdownSeries(s.v) })), R.al.dates, v => pct(v, 0))}</section>
      <section><h2>Comparación</h2>${table(["Métrica", ...list.map(x => x[0])], M.map(([l, k, f]) => [l, ...met.map(m => f(m[k]))]))}</section>
      <section><h2>Retorno por año</h2>${columns(years, list.map(([name, , c], i) => ({ name, c, v: years.map(y => cal[i].years[y]) })))}</section>
      <section><h2>Riesgo: peso contra aporte · ${quien.toLowerCase()}</h2>${bars(R.tickers.map((t, i) => [t, w[i], PM.riskContrib(w, R.cov)[i]]).filter(x => x[1] > .001).sort((a, b) => b[1] - a[1]), "Peso", "Aporte al riesgo")}</section>
      ${R.tickers.length <= 20 ? `<section><h2>Correlaciones</h2>${table(["", ...R.tickers], corr.map((r, i) => [R.tickers[i], ...r.map(heat)]), "heat")}</section>` : ""}
      <p class="legal">La propuesta se optimizó con la misma historia que se muestra, por eso su resultado pasado está favorecido. El retorno esperado es un supuesto, no un pronóstico. Este informe no es una recomendación de inversión.</p>`;
  }
  function descargarInforme() {
    if (!R || R.id !== DB.active) return toast("Cargá al menos 2 activos con historia para armar el informe.");
    const prev = charts.length;
    $("#informe").innerHTML = informe();
    charts.length = prev;
    document.body.classList.add("informando");
    const titulo = document.title; document.title = `Informe ${P().name} ${INDEX.fechas[INDEX.fechas.length - 1]}`;
    toast("En la ventana que se abre elegí «Guardar como PDF».");
    setTimeout(() => { window.print(); document.title = titulo; }, 150);
  }
  function descargarCSV() {
    if (!R || R.id !== DB.active) return toast("Cargá al menos 2 activos con historia para exportar.");
    const f = v => (v * 100).toFixed(2).replace(".", ",");
    const rows = [["Ticker", "Nombre", "Hoy %", "Propuesta %", "Operacion USD", "Retorno esperado %", "Volatilidad %"]];
    R.tickers.forEach((t, i) => rows.push([t, (INDEX.activos[t].nombre || "").replace(/[;\n]/g, " "), R.cur ? f(R.cur[i]) : "", f(R.prop.w[i]), R.total ? Math.round((R.prop.w[i] - (R.cur ? R.cur[i] : 0)) * R.total) : "", f(R.mu[i]), f(Math.sqrt(R.cov[i][i]))]));
    if (R.prop.cash > .001) rows.push(["CAJA", "T-Bill", "", f(R.prop.cash), R.total ? Math.round(R.prop.cash * R.total) : "", f(R.rf), ""]);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + rows.map(r => r.join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    a.download = `cartera ${P().name.replace(/[^\p{L}\p{N} _-]/gu, "")}.csv`; a.click(); URL.revokeObjectURL(a.href);
  }

  /* ---------- eventos ---------- */
  const tip = $("#tip");
  const show = (e, text) => { tip.textContent = text; tip.hidden = false; tip.style.left = Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8) + "px"; tip.style.top = e.clientY + 12 + "px"; };
  document.addEventListener("pointermove", e => {
    const el = e.target.closest && e.target.closest("[data-tip]");
    if (el) return show(e, el.getAttribute("data-tip"));
    const svg = e.target.closest && e.target.closest("svg"), c = svg && charts.find(c => c.id === svg.id);
    document.querySelectorAll(".cross").forEach(l => l.setAttribute("visibility", "hidden"));
    if (!c) { tip.hidden = true; return; }
    const box = svg.getBoundingClientRect(), px = (e.clientX - box.left) / box.width * c.W;
    const i = Math.max(0, Math.min(c.labels.length - 1, Math.round((px - c.L) / (c.W - c.L - 8) * (c.labels.length - 1))));
    const line = svg.querySelector(".cross"), x = c.L + (c.W - c.L - 8) * i / (c.labels.length - 1);
    line.setAttribute("x1", x); line.setAttribute("x2", x); line.setAttribute("visibility", "visible");
    show(e, [c.labels[i], ...c.series.map(s => `${s.name}: ${c.fmt(s.v[i])}`)].join("\n"));
  });

  function eventos() {
    $("#tabs").addEventListener("click", e => { if (e.target.tagName === "BUTTON") { tab = e.target.textContent; render(); } });
    document.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", () => vista(b.dataset.view)));
    $("#lista").addEventListener("click", e => { const b = e.target.closest(".pitem"); if (b) abrir(b.dataset.id); });
    $("#nueva").addEventListener("click", () => { const c = nueva("Cartera " + (DB.list.length + 1)); DB.list.push(c); abrir(c.id); $("#nombre").select(); });
    $("#duplicar").addEventListener("click", () => { const c = nueva(P().name + " (copia)", P().rows.map(r => ({ ...r }))); c.views = P().views; DB.list.push(c); abrir(c.id); });
    $("#borrar").addEventListener("click", () => {
      const b = $("#borrar");
      if (b.dataset.ok !== "1") { b.dataset.ok = "1"; b.textContent = "Confirmar borrado"; setTimeout(() => { b.dataset.ok = ""; b.textContent = "Borrar"; }, 3000); return; }
      b.dataset.ok = ""; b.textContent = "Borrar";
      DB.list = DB.list.filter(c => c.id !== DB.active); if (!DB.list.length) DB.list.push(nueva("Mi cartera")); abrir(DB.list[0].id);
    });
    $("#nombre").addEventListener("change", e => { P().name = e.target.value.trim() || "Sin nombre"; guardar(); drawSide(); });
    const add = async () => {
      const t = $("#ticker").value.trim().toUpperCase(); if (!t) return;
      if (!INDEX.activos[ALIAS[t] || t]) return toast(`${t} no está en la base. Sumalo en data/tickers_extra.txt.`);
      if (!(await agregar([t]))) toast(`${t} ya está en la cartera.`);
      $("#ticker").value = ""; $("#ticker").focus();
    };
    $("#agregar").addEventListener("submit", e => { e.preventDefault(); add(); });
    $("#filas").addEventListener("change", e => {
      const tr = e.target.closest("tr"); if (!tr) return; const r = P().rows[+tr.dataset.i];
      if (e.target.matches(".q")) r.q = Math.max(0, +e.target.value || 0);
      if (e.target.matches(".u")) { const v = value(r), px = lastPrice(r.t); r.u = e.target.value; if (px && v) r.q = +(r.u === "sh" ? v / px : v).toFixed(r.u === "sh" ? 4 : 2); cambio(); return; }
      // sin redibujar al instante, para no perder el foco al pasar al campo siguiente
      cambio(false);
      const c = P(), tot = total(c);
      document.querySelectorAll("#filas tr").forEach(row => { const x = c.rows[+row.dataset.i], v = INDEX.activos[x.t] ? value(x) : 0; row.querySelector(".peso").textContent = tot && v ? pct(v / tot) : "–"; });
      $("#total").textContent = tot ? usd(tot) : "Sin montos cargados"; drawStrip();
    });
    $("#filas").addEventListener("click", e => {
      const tr = e.target.closest("tr"); if (!tr) return; const i = +tr.dataset.i;
      if (e.target.matches(".del")) { P().rows.splice(i, 1); cambio(); }
      if (e.target.matches(".lock")) { const r = P().rows[i]; if (!r.fixed && !r.q) return toast("Para fijarla primero cargá un monto."); r.fixed = !r.fixed; cambio(); }
    });
    $("#pegar-ok").addEventListener("click", async () => {
      const { positions, bad } = PM.parsePortfolio($("#pegar").value);
      for (const p of positions) {
        const t = ALIAS[p.t] || p.t; await agregar([t]);
        const r = P().rows.find(r => r.t === t);
        if (p.amt != null && !p.pct) { r.q = p.amt; r.u = "usd"; }
        if (p.fixed) r.fixed = true;
      }
      $("#pegar").value = ""; cambio();
      toast(`${positions.length} líneas cargadas` + (bad.length ? `. No entendí: ${bad.join(", ")}` : positions.some(p => p.pct) ? ". Los porcentajes no se cargan: usá montos." : "."));
    });
    ["anios", "tope", "erp", "whist", "estrategia", "desde", "hasta", "bm"].forEach(id => $("#" + id).addEventListener("change", () => cambio(false)));
    $("#anios").addEventListener("change", e => {
      const x = e.target.value === "x", last = INDEX.fechas[INDEX.fechas.length - 1];
      $("#rango").hidden = !x;
      if (x && !$("#desde").value) { $("#desde").value = (Number(last.slice(0, 4)) - 5) + last.slice(4); $("#hasta").value = last; }
    });
    $("#out").addEventListener("change", e => {
      const k = e.target.dataset.mc, v = +e.target.value || 0;
      if (k) { MC[k] = k === "years" ? Math.min(40, Math.max(1, Math.round(v))) : k === "monthly" ? v : Math.max(0, v); render(); }
      if (e.target.matches("[data-tact]")) { TACT.n = Math.max(1, Math.round(v)); render(); }
    });
    $("#vistas").addEventListener("change", e => { P().views = e.target.value; cambio(false); });
    $("#aplicar").addEventListener("click", () => {
      if (!R) return;
      const base = R.total || 100000;
      const rows = R.tickers.map((t, i) => ({ t, q: Math.round(R.prop.w[i] * base), u: "usd", fixed: false })).filter(r => r.q > 0);
      const c = nueva(`${P().name} (propuesta)`, rows), cash = R.prop.cash;
      DB.list.push(c); abrir(c.id);
      toast("Propuesta guardada como cartera nueva" + (cash > .001 ? `. Quedan ${pct(cash)} en caja, fuera de la lista.` : "."));
    });
    $("#completar").addEventListener("click", buscarFaltantes);
    $("#sugerencias").addEventListener("click", e => { if (e.target.id === "usar") usarSugerencia(); });
    ["c-n", "c-tipo", "c-adv"].forEach(id => $("#" + id).addEventListener("change", limpiarSugerencias));
    $("#imprimir").addEventListener("click", descargarInforme);
    $("#csv").addEventListener("click", descargarCSV);
    addEventListener("afterprint", () => { document.body.classList.remove("informando"); $("#informe").innerHTML = ""; });
    $("#exportar").addEventListener("click", () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(DB, null, 1)], { type: "application/json" }));
      a.download = "carteras.json"; a.click(); URL.revokeObjectURL(a.href);
    });
    $("#importar").addEventListener("change", async e => {
      const f = e.target.files[0]; e.target.value = ""; if (!f) return;
      try {
        const list = validar(JSON.parse(await f.text())); if (!list.length) throw new Error();
        list.forEach(c => { if (DB.list.some(x => x.id === c.id)) c.id = uid(); DB.list.push(c); });
        toast(`${list.length} carteras importadas.`); abrir(list[0].id);
      } catch (err) { toast("Ese archivo no es un respaldo de carteras."); }
    });
    $("#q").addEventListener("input", drawExplorar);
    $("#ftipo").addEventListener("change", drawExplorar);
    $("#uni").addEventListener("click", async e => {
      const th = e.target.closest("th[data-col]");
      if (th) { orden = { col: th.dataset.col, dir: orden.col === th.dataset.col ? -orden.dir : -1 }; return drawExplorar(); }
      const b = e.target.closest(".add"); if (b) { await agregar([b.dataset.t]); drawExplorar(); }
    });
    $("#top20").addEventListener("click", async () => {
      const top = [...drawExplorar.list].filter(a => a.sharpe != null && a.n >= 750).sort((a, b) => b.sharpe - a.sharpe).slice(0, 20).map(a => a.t);
      toast(`${await agregar(top)} activos agregados a «${P().name}».`); drawExplorar();
    });
  }

  $("#estrategia").innerHTML = Object.entries(STRATS).map(([k, v]) => `<option value="${k}"${k === "p12" ? " selected" : ""}>${v}</option>`).join("");
  (async () => {
    try {
      INDEX = await getJSON("data/index.json");
      [AR, HOLD] = await Promise.all([getJSON("data/argentina.json", true), getJSON("data/holdings.json", true)]);
    } catch (e) { $("#meta").textContent = "No pude cargar los datos: " + e.message; return; }
    const last = INDEX.fechas[INDEX.fechas.length - 1];
    $("#meta").innerHTML = `<span>Precios al <b>${last}</b></span><span>T-Bill 3m <b>${pct(INDEX.risk_free_rate, 2)}</b></span>` + (INDEX.tasa_10y ? `<span>UST 10Y <b>${pct(INDEX.tasa_10y, 2)}</b></span>` : "");
    if ((Date.now() - Date.parse(last)) / 864e5 > 10) $("#meta").innerHTML += `<span class="viejo">Datos atrasados: revisá el workflow en GitHub</span>`;
    $("#tickers").innerHTML = Object.keys(INDEX.activos).sort().map(t => `<option value="${esc(t)}">`).join("");
    eventos(); abrir(DB.active);
  })();
})();
