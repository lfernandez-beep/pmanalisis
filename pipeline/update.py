"""
Actualización de la base de precios.

- Tickers nuevos (fijos o de data/tickers_extra.txt): se descargan con toda la historia.
- Tickers existentes: solo desde la última fecha guardada (con margen).
- Precios ajustados: si hubo split o dividendo, Yahoo re-expresa TODA la historia.
  Se mide el factor en la primera fecha solapada y se re-escala lo anterior,
  para no dejar saltos falsos entre el dato viejo y el nuevo.
- `--completo` re-descarga todo desde cero.
"""
import logging
import sys

import pandas as pd

from config import (
    PRICES_PARQUET, VOLUME_PARQUET, UNIVERSE_CSV, TICKERS_FIJOS_ACCIONES,
    TICKERS_FIJOS_ETFS, TICKERS_EXTRA_TXT, ETFS_AMPLIADOS_TXT,
)

logger = logging.getLogger(__name__)
MARGEN_DIAS = 15


def lista_tickers() -> list[str]:
    tickers = pd.read_csv(UNIVERSE_CSV)["ticker"].tolist()
    tickers += TICKERS_FIJOS_ACCIONES + TICKERS_FIJOS_ETFS
    for archivo in (ETFS_AMPLIADOS_TXT, TICKERS_EXTRA_TXT):
        if not archivo.exists():
            continue
        for linea in archivo.read_text().splitlines():
            t = linea.split("#")[0].strip().upper()
            if t:
                tickers.append(t)
    return list(dict.fromkeys(tickers))


def reescalar_historia(viejos: pd.DataFrame, nuevos: pd.DataFrame) -> pd.DataFrame:
    """Ajusta la historia vieja a la misma base que los datos recién bajados."""
    out = viejos.copy()
    for t in viejos.columns.intersection(nuevos.columns):
        par = pd.concat([viejos[t], nuevos[t]], axis=1, keys=["v", "n"]).dropna()
        if par.empty:
            continue
        fecha = par.index[0]
        factor = par["n"].iloc[0] / par["v"].iloc[0]
        if factor > 0 and abs(factor - 1) > 0.001:
            logger.info(f"{t}: ajuste retroactivo x{factor:.4f} antes del {fecha.date()}")
            out.loc[out.index < fecha, t] = out.loc[out.index < fecha, t] * factor
    return out


def hacer_upsert(matriz_existente: pd.DataFrame, matriz_nueva: pd.DataFrame) -> pd.DataFrame:
    """Une ambas matrices; donde hay dato nuevo, gana el nuevo."""
    return matriz_nueva.combine_first(matriz_existente).sort_index()


def solo_ruedas_cerradas(matriz: pd.DataFrame, ahora: pd.Timestamp | None = None) -> pd.DataFrame:
    """Saca la vela de hoy si la rueda de Nueva York todavía no cerró."""
    ahora = ahora if ahora is not None else pd.Timestamp.now(tz="America/New_York")
    hoy = ahora.tz_localize(None).normalize()
    limite = hoy + pd.Timedelta(days=1) if ahora.hour >= 17 else hoy
    return matriz[matriz.index < limite]


def main(completo: bool = False):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    import backfill

    tickers = lista_tickers()
    precios = pd.read_parquet(PRICES_PARQUET)
    volumen = pd.read_parquet(VOLUME_PARQUET)

    nuevos = tickers if completo else [t for t in tickers if t not in precios.columns]
    existentes = [] if completo else [t for t in tickers if t in precios.columns]

    if existentes:
        dias = (pd.Timestamp.now().normalize() - precios.index.max()).days + MARGEN_DIAS
        partes_p, partes_v = [], []
        for i in range(0, len(existentes), backfill.BATCH_SIZE):
            lote = existentes[i:i + backfill.BATCH_SIZE]
            datos = backfill.descargar_lote_con_reintento(lote, f"{dias}d")
            if datos is None:
                continue
            c, v = backfill.extraer_close_volume(datos, lote)
            partes_p.append(c)
            partes_v.append(v)
        if not partes_p:
            raise RuntimeError("La actualización no trajo datos: no se toca la base")
        p_new = pd.concat(partes_p, axis=1).dropna(axis=1, how="all").dropna(how="all")
        if p_new.shape[1] < 0.5 * len(existentes):
            raise RuntimeError(f"Solo {p_new.shape[1]}/{len(existentes)} tickers con datos: no se toca la base")
        precios = hacer_upsert(reescalar_historia(precios, p_new), p_new)
        volumen = hacer_upsert(volumen, pd.concat(partes_v, axis=1).dropna(how="all"))

    if nuevos:
        logger.info(f"Descargando historia completa de {len(nuevos)} tickers")
        p_new, v_new = backfill.ejecutar_backfill(nuevos)
        p_new = p_new.dropna(axis=1, how="all")
        if completo and p_new.shape[1] < 0.9 * len(nuevos):
            raise RuntimeError(f"Descarga completa incompleta ({p_new.shape[1]}/{len(nuevos)}): no se toca la base")
        sin_datos = sorted(set(nuevos) - set(p_new.columns))
        if sin_datos:
            logger.warning(f"Sin datos en Yahoo: {sin_datos}")
        if not p_new.empty:
            # combine_first conserva lo viejo si algún ticker falló
            precios = hacer_upsert(precios, p_new)
            volumen = hacer_upsert(volumen, v_new[p_new.columns])

    precios, volumen = solo_ruedas_cerradas(precios), solo_ruedas_cerradas(volumen)
    # float32: 7 cifras alcanzan y el archivo pesa la mitad (GitHub rechaza más de 100 MB)
    precios.astype("float32").to_parquet(PRICES_PARQUET, compression="zstd")
    volumen.astype("float32").to_parquet(VOLUME_PARQUET, compression="zstd")
    logger.info(f"Base: {precios.shape[0]} fechas x {precios.shape[1]} tickers, hasta {precios.index.max().date()}")


if __name__ == "__main__":
    main(completo="--completo" in sys.argv)
