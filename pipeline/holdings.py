"""
Principales 10 posiciones de cada ETF (lo que publica Yahoo). Sirve para detectar
superposición; es un piso, no la composición completa.
"""
import json
import logging
import time

from config import TICKERS_FIJOS_ETFS, UNIVERSO_BONOS_ETF, WEB_DATA_DIR, PROCESSED_DIR

logger = logging.getLogger(__name__)


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    import yfinance as yf

    base = PROCESSED_DIR / "holdings.json"
    salida = json.loads(base.read_text()) if base.exists() else {}
    nuevos = 0
    for etf in [t for t in TICKERS_FIJOS_ETFS if t not in UNIVERSO_BONOS_ETF and t != "VGSH"]:
        try:
            top = yf.Ticker(etf).funds_data.top_holdings
            salida[etf] = {str(s).upper(): round(float(p), 5) for s, p in top["Holding Percent"].items()}
            nuevos += 1
        except Exception as e:
            logger.warning(f"{etf}: sin composición ({e})")
        time.sleep(1)
    if salida:
        for carpeta in (PROCESSED_DIR, WEB_DATA_DIR):
            carpeta.mkdir(parents=True, exist_ok=True)
            (carpeta / "holdings.json").write_text(json.dumps(salida))
    logger.info(f"Composición de {len(salida)} ETFs ({nuevos} actualizadas)")


if __name__ == "__main__":
    main()
