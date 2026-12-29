// node tests/test_core.js
const assert = require("assert");
const PM = require("../dashboard/core.js");
const near = (a, b, tol, m) => assert(Math.abs(a - b) <= tol, `${m}: ${a} vs ${b}`);
let s = 1; const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647;
const cols = [0.008, 0.012, 0.02, 0.005].map(v => Array.from({ length: 1000 }, () => (rnd() - 0.5) * v * 3.46 + 0.0003));
const cov = PM.covariance(cols), mu = [0.07, 0.1, 0.14, 0.05];
const bd = PM.bounds(4, 0.5), mv = PM.solveMV(cov, [0, 0, 0, 0], 1, bd);
near(PM.sum(mv), 1, 1e-8, "suma"); assert(mv.every(w => w >= -1e-9 && w <= 0.5 + 1e-9), "límites");
const rc = PM.riskContrib(PM.riskParity(cov), cov); rc.forEach(x => near(x, 0.25, 1e-6, "ERC"));
near(PM.sum(PM.hrp(cov)), 1, 1e-9, "HRP suma");
const fx = PM.solveMV(cov, mu, 4, PM.bounds(4, 0.5, { 2: 0.3 })); near(fx[2], 0.3, 1e-9, "fijo"); near(PM.sum(fx), 1, 1e-8, "suma con fijo");
assert.throws(() => PM.bounds(2, 1, { 0: 0.7, 1: 0.7 }));
const tv = PM.targetVol(cov, mu, bd, 0.01, 0.04); near(PM.sum(tv.w) + tv.cash, 1, 1e-8, "caja"); assert(tv.cash > 0);
const bt = PM.backtest([[0.1, -0.1], [0.1, 0]], ["2025-01-02", "2025-01-03"], [0.5, 0.5], "n"); near(bt.eq[1], 0.5 * 1.21 + 0.45, 1e-12, "sin rebalanceo");
const P = PM.parsePortfolio("AMZN 250000 fijo\nypf US$26.000\nMU 2k\nAVGO 12,5%\nVGSH\n???");
assert.deepStrictEqual(P.positions.map(p => [p.t, p.amt, p.fixed]), [["AMZN", 250000, true], ["YPF", 26000, false], ["MU", 2000, false], ["AVGO", 12.5, false], ["VGSH", null, false]]);
assert.strictEqual(P.bad.length, 1);
const BL = PM.blackLitterman(cov, mu, [{ i: 0, q: 0.2, conf: 0.5 }]); assert(BL[0] > mu[0] && BL[0] < 0.2, "BL entre prior y vista");
console.log("core.js OK");
if (process.argv[2]) require("fs").writeFileSync(process.argv[2], JSON.stringify({ cols, cov, mu, mv, ms: PM.maxSharpe(PM.frontier(cov, mu, bd), 0.04).w, BL }));

{ // completar: solo entra lo que sube el retorno Y baja la volatilidad
  let s = 5; const r = () => (s = (s * 48271) % 2147483647) / 2147483647 - 0.5;
  const norm = (mu, sd) => { const x = Array.from({ length: 260 }, r), m = PM.mean(x), d = PM.std(x); return x.map(v => mu + (v - m) / d * sd); };
  const a = norm(0.002, 0.025);
  const ret = { AAA: a, CLON: a.map(x => x + 0.0005), BUENO: norm(0.004, 0.02), SOLOCALMA: norm(0.0001, 0.005), SOLOGANA: norm(0.008, 0.12) };
  const base = { base: ["AAA"], w0: [1], fixed: [], cand: ["CLON", "BUENO", "SOLOCALMA", "SOLOGANA"], ret, bench: a, k: 4, rf: 0.04, erp: 0.05, wHist: 1, cap: 0.3, uncapped: [] };
  const out = PM.completar(base);
  assert.deepStrictEqual(out.added, ["BUENO"]); near(PM.sum(out.w), 1, 1e-8, "completar suma");
  assert.deepStrictEqual(PM.completar({ ...base, fixed: ["AAA"] }).added, []);
  const antes = PM.metrics(a.map(x => x), 0), desp = PM.metrics(a.map((x, i) => out.w[0] * x + out.w[1] * ret.BUENO[i]), 0);
  assert(desp.vol < antes.vol && desp.cagr > antes.cagr, "gana más y se mueve menos");
  console.log("completar OK");
}

{ // calendario, caídas, ventanas, aportes y tácticos
  const d = ["2025-01-30", "2025-01-31", "2025-02-03", "2026-01-02"], r = [0.1, -0.2, 0.3, 0.1];
  const c = PM.calendar(r, d); near(c.years["2025"], 1.1 * 0.8 * 1.3 - 1, 1e-12, "año"); near(c.months["2025"][0], -0.12, 1e-12, "mes");
  const dd = PM.drawdowns(r, d); near(dd[0].depth, -0.2, 1e-12, "caída"); assert.strictEqual(dd[0].end, "2025-02-03");
  near(PM.rolling([0.01, 0.01], 2)[0], Math.pow(1.01, 252) - 1, 1e-9, "móvil");
  const mc = PM.monteCarlo(new Array(100).fill(0), 1, 10, 1, 0, { start: 100, monthly: -20 }); assert.strictEqual(mc.pRuin, 1);
  near(PM.monteCarlo(new Array(100).fill(0), 1, 10, 1, 0, { start: 100, monthly: 10, goal: 200 }).pGoal, 1, 0, "meta");
  const days = Array.from({ length: 600 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10));
  const rows = days.map(() => [0.001, -0.001]);
  for (const k of ["mom", "dual", "sma"]) assert.deepStrictEqual(PM.tactical(rows, days, k, 1, 0).now.map(x => x > 0), [true, false], k);
  console.log("analítica OK");
}
