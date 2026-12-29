"""
Suma a la base todos los ETFs de EE.UU. (no apalancados ni inversos) con volumen suficiente,
y guarda el nombre de cada activo para mostrarlo en la web.
"""
import logging
import re
import time

import pandas as pd

from config import ETF_ADV_MINIMO_USD, ETFS_AMPLIADOS_TXT, NOMBRES_CSV

logger = logging.getLogger(__name__)
LOTE = 100
# apalancados, inversos y productos que venden opciones sobre una sola acción: no sirven para el largo plazo
NO_APTOS = re.compile(r"\d(\.\d+)?X\b|DAILY|INVERSE|\bBEAR\b|\bBULL\b|ULTRAPRO|ULTRASHORT|PROSHARES (ULTRA|SHORT) |WEEKLYPAY|YIELDMAX|OPTION INCOME", re.I)


def liquidos(datos: pd.DataFrame, lote: list[str], minimo: float) -> list[str]:
    """Tickers del lote cuyo volumen diario promedio en USD supera el mínimo."""
    out = []
    for t in lote:
        try:
            monto = (datos[t]["Close"] * datos[t]["Volume"]).dropna()
        except KeyError:
            continue
        if len(monto) >= 20 and monto.mean() >= minimo:
            out.append(t)
    return out


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    import backfill
    from universe import obtener_listado_nasdaq_nyse, es_etf_apalancado_o_inverso

    listado = obtener_listado_nasdaq_nyse()
    NOMBRES_CSV.parent.mkdir(parents=True, exist_ok=True)
    listado[["symbol", "security_name"]].to_csv(NOMBRES_CSV, index=False)

    etfs = [r.symbol for r in listado[listado["es_etf"]].itertuples()
            if not es_etf_apalancado_o_inverso(r.security_name) and not NO_APTOS.search(str(r.security_name))]
    elegidos = []
    for i in range(0, len(etfs), LOTE):
        lote = etfs[i:i + LOTE]
        datos = backfill.descargar_lote_con_reintento(lote, "3mo")
        if datos is not None:
            elegidos += liquidos(datos, lote, ETF_ADV_MINIMO_USD)
        time.sleep(1)
    logger.info(f"{len(elegidos)} de {len(etfs)} ETFs superan US$ {ETF_ADV_MINIMO_USD:,} por día")
    if len(elegidos) < 500:
        raise RuntimeError("Muy pocos ETFs: la descarga falló, se conserva la lista anterior")
    ETFS_AMPLIADOS_TXT.write_text("\n".join(sorted(elegidos)) + "\n")


if __name__ == "__main__":
    main()
