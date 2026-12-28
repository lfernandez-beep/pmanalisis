"""
Capa argentina: liquidez en BYMA (.BA) y dólar CCL implícito (GGAL).
Si Yahoo falla para algún papel, se omite: nunca rompe la corrida.
"""
import json
import logging

from config import CEDEARS_A_MEDIR, WEB_DATA_DIR

logger = logging.getLogger(__name__)
GGAL_RATIO_ADR = 10  # 1 ADR = 10 acciones locales


def resumir(close, volume, ccl):
    """Volumen operado promedio (últimas 63 ruedas con dato), en ARS y en USD CCL."""
    monto = (close * volume).dropna().tail(63)
    if monto.empty or not ccl:
        return None
    return {"ars": round(float(monto.mean())), "usd": round(float(monto.mean()) / ccl),
            "ruedas": int(len(monto)), "hasta": str(monto.index[-1].date())}


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    import yfinance as yf

    def bajar(t):
        h = yf.Ticker(t).history(period="6mo", auto_adjust=False)
        h.index = h.index.tz_localize(None).normalize()
        return h

    try:
        local, adr = bajar("GGAL.BA")["Close"], bajar("GGAL")["Close"]
        serie = (local * GGAL_RATIO_ADR / adr).dropna()
        ccl, fecha = float(serie.iloc[-1]), str(serie.index[-1].date())
    except Exception as e:
        logger.warning(f"No se pudo calcular el CCL, se omite la capa argentina: {e}")
        return

    liquidez = {}
    for base in CEDEARS_A_MEDIR:
        try:
            h = bajar(f"{base}.BA")
            r = resumir(h["Close"], h["Volume"], ccl)
            if r:
                liquidez[base] = r
        except Exception as e:
            logger.warning(f"{base}.BA sin datos: {e}")

    WEB_DATA_DIR.mkdir(parents=True, exist_ok=True)
    (WEB_DATA_DIR / "argentina.json").write_text(json.dumps({"ccl": round(ccl, 2), "fecha": fecha, "liquidez": liquidez}))
    logger.info(f"CCL {ccl:.0f}; liquidez de {len(liquidez)} papeles")


if __name__ == "__main__":
    main()
