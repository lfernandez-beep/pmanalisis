"""
Principales 10 posiciones de cada ETF (lo que publica Yahoo). Sirve para detectar
superposición; es un piso, no la composición completa.
"""
import json
import logging

from config import TICKERS_FIJOS_ETFS, UNIVERSO_BONOS_ETF, WEB_DATA_DIR

logger = logging.getLogger(__name__)


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    import yfinance as yf

    salida = {}
    for etf in [t for t in TICKERS_FIJOS_ETFS if t not in UNIVERSO_BONOS_ETF and t != "VGSH"]:
        try:
            top = yf.Ticker(etf).funds_data.top_holdings
            salida[etf] = {str(s).upper(): round(float(p), 5) for s, p in top["Holding Percent"].items()}
        except Exception as e:
            logger.warning(f"{etf}: sin composición ({e})")
    if salida:
        WEB_DATA_DIR.mkdir(parents=True, exist_ok=True)
        (WEB_DATA_DIR / "holdings.json").write_text(json.dumps(salida))
    logger.info(f"Composición de {len(salida)} ETFs")


if __name__ == "__main__":
    main()
