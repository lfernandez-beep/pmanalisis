"""Convierte los parquet en un archivo chico por ticker, para que la web baje solo lo que usa."""
import json
import logging
import re
import shutil

import pandas as pd

from config import (PRICES_PARQUET, VOLUME_PARQUET, UNIVERSE_CSV, METRICS_JSON,
                    WEB_DATA_DIR, TICKERS_FIJOS_ETFS, ETFS_AMPLIADOS_TXT, NOMBRES_CSV)

logger = logging.getLogger(__name__)


def exportar(precios: pd.DataFrame, volumen: pd.DataFrame, meta: dict, tipos: dict, destino, extra: dict | None = None):
    carpeta = destino / "p"
    shutil.rmtree(carpeta, ignore_errors=True)
    carpeta.mkdir(parents=True)
    extra, activos = extra or {}, {}
    for t in precios.columns:
        col = precios[t]
        ini, fin = col.first_valid_index(), col.last_valid_index()
        if ini is None:
            continue
        s = precios.index.get_loc(ini)
        valores = [None if pd.isna(x) else float(f"{x:.6g}") for x in col.loc[ini:fin]]
        (carpeta / f"{t}.json").write_text(json.dumps({"s": int(s), "v": valores}, separators=(",", ":")))
        monto = (col * volumen[t]).dropna().tail(126) if t in volumen.columns else pd.Series(dtype=float)
        activos[t] = {"tipo": tipos.get(t, "equity"), "adv": round(float(monto.mean())) if len(monto) else None,
                      "n": int(col.count()), **extra.get(t, {})}
    indice = {**meta, "fechas": [d.strftime("%Y-%m-%d") for d in precios.index], "activos": activos}
    (destino / "index.json").write_text(json.dumps(indice, separators=(",", ":")))
    return len(activos)


def exportar_semanal(precios: pd.DataFrame, destino, anios: int = 5):
    """Retornos semanales (en puntos básicos) de todo el universo: alcanza para buscar qué sumar."""
    semana = precios.loc[precios.index > precios.index.max() - pd.DateOffset(years=anios, weeks=1)]
    semana = semana.ffill(limit=5).resample("W-FRI").last()
    r = semana.pct_change(fill_method=None).iloc[1:]
    datos = {t: [None if pd.isna(x) else int(round(x * 1e4)) for x in r[t]] for t in r.columns}
    (destino / "semanal.json").write_text(json.dumps(
        {"fechas": [d.strftime("%Y-%m-%d") for d in r.index], "r": datos}, separators=(",", ":")))


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    precios = pd.read_parquet(PRICES_PARQUET)
    volumen = pd.read_parquet(VOLUME_PARQUET)
    m = json.loads(METRICS_JSON.read_text())
    meta = {k: m.get(k) for k in ("fecha_actualizacion", "risk_free_rate", "risk_free_fecha", "tasa_10y", "tasa_10y_fecha")}
    u = pd.read_csv(UNIVERSE_CSV)
    tipos = dict(zip(u["ticker"], u["tipo_activo"]))
    tipos.update({t: "etf" for t in TICKERS_FIJOS_ETFS})
    campos = {"ret": "retorno_anualizado", "vol": "volatilidad_anualizada", "sharpe": "sharpe", "beta": "beta"}
    extra = {a["ticker"]: {k: a.get(v) for k, v in campos.items()} for a in m.get("activos", [])}
    if ETFS_AMPLIADOS_TXT.exists():
        tipos.update({t: "etf" for t in ETFS_AMPLIADOS_TXT.read_text().split() if tipos.get(t) != "bond_etf"})
    if NOMBRES_CSV.exists():
        for t, nombre in pd.read_csv(NOMBRES_CSV).itertuples(index=False):
            corto = re.split(r" - | Common | Ordinary | American Depositary|, each ", str(nombre))[0].strip()[:60]
            extra.setdefault(t, {})["nombre"] = corto
    n = exportar(precios, volumen, meta, tipos, WEB_DATA_DIR, extra)
    exportar_semanal(precios, WEB_DATA_DIR)
    logger.info(f"Exportados {n} tickers a {WEB_DATA_DIR}")


if __name__ == "__main__":
    main()
