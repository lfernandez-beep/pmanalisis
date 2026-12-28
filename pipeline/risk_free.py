"""
Tasa libre de riesgo desde FRED (Federal Reserve Economic Data).

Usa el endpoint público de descarga CSV de FRED, que no requiere API key
(a diferencia del endpoint JSON completo de la API de FRED). Suficiente para
una serie simple como T-Bill 3 meses.

IMPORTANTE -- dos problemas reales encontrados en corridas de GitHub Actions,
no precauciones teóricas:

1. FRED empezó a devolver HTTP 403 Forbidden a requests sin un User-Agent de
   navegador real -- pandas.read_csv() por default usa el User-Agent genérico
   de urllib ("Python-urllib/3.x"), que FRED bloquea. Por eso acá NO se usa
   pd.read_csv(url) directo: se hace la request con `requests` pasando un
   User-Agent de navegador.

2. FRED también puede tardar en responder y cortar la conexión por timeout
   (visto: "Read timed out. (read timeout=30)"), de forma intermitente --
   no es un bloqueo, es lentitud puntual del servidor. Por eso hay reintento
   con backoff exponencial, igual que el resto del pipeline (backfill.py).
"""
import io
import logging
import time

import pandas as pd
import requests

from config import FRED_SERIE_RISK_FREE

logger = logging.getLogger(__name__)

FRED_CSV_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={serie}"

# User-Agent de navegador real -- sin esto FRED devuelve 403 Forbidden
HEADERS_NAVEGADOR = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    )
}

MAX_REINTENTOS = 2
BACKOFF_BASE_SEGUNDOS = 5
TIMEOUT_SEGUNDOS = 20  # es el respaldo: si no contesta rápido, no vale la pena esperar


def _descargar_csv_fred(url: str) -> pd.DataFrame:
    """
    Descarga un CSV de FRED con headers de navegador real (evita el 403) y
    reintento con backoff exponencial (evita que un timeout puntual tire
    abajo toda la corrida del pipeline).
    """
    ultimo_error = None
    for intento in range(MAX_REINTENTOS):
        try:
            resp = requests.get(url, headers=HEADERS_NAVEGADOR, timeout=TIMEOUT_SEGUNDOS)
            resp.raise_for_status()
            return pd.read_csv(io.StringIO(resp.text))
        except (requests.exceptions.RequestException,) as e:
            ultimo_error = e
            if intento < MAX_REINTENTOS - 1:
                espera = BACKOFF_BASE_SEGUNDOS * (2 ** intento)
                logger.warning(
                    f"Intento {intento + 1}/{MAX_REINTENTOS} falló al pedir FRED "
                    f"({url}): {e}. Reintentando en {espera}s"
                )
                time.sleep(espera)
            else:
                logger.warning(
                    f"Intento {intento + 1}/{MAX_REINTENTOS} falló al pedir FRED "
                    f"({url}): {e}. Sin más reintentos."
                )

    raise RuntimeError(
        f"No se pudo descargar {url} tras {MAX_REINTENTOS} intentos. "
        f"Último error: {ultimo_error}"
    )


def obtener_risk_free_rate(serie: str = FRED_SERIE_RISK_FREE) -> tuple[float, str]:
    """
    Descarga la serie completa y devuelve el último valor no-nulo disponible,
    junto con su fecha. FRED reporta en porcentaje (ej. 4.21), se devuelve
    como decimal (0.0421) para uso directo en fórmulas financieras.

    Si la descarga falla, lanza la excepción hacia arriba explícitamente:
    la risk-free rate es un input crítico para TODAS las métricas
    (Sharpe, Sortino, Treynor, Jensen), no tiene sentido "degradar con gracia"
    acá con un valor inventado -- mejor que la corrida falle visible.
    """
    url = FRED_CSV_URL.format(serie=serie)
    df = _descargar_csv_fred(url)

    # FRED ha cambiado el nombre de la columna de fecha entre versiones de su
    # plataforma (se vio 'DATE' y también 'observation_date'). En vez de
    # hardcodear un nombre, se detecta dinámicamente: la columna de fecha es
    # la que NO es la serie de valores (que sí tiene nombre fijo = el id de la serie).
    if serie not in df.columns:
        raise ValueError(
            f"La columna '{serie}' no está en la respuesta de FRED. "
            f"Columnas recibidas: {list(df.columns)}"
        )
    columnas_fecha = [c for c in df.columns if c != serie]
    if len(columnas_fecha) != 1:
        raise ValueError(
            f"Se esperaba exactamente 1 columna de fecha además de '{serie}', "
            f"se encontraron: {columnas_fecha}"
        )
    columna_fecha = columnas_fecha[0]

    df = df.rename(columns={columna_fecha: "fecha", serie: "valor"})
    df["valor"] = pd.to_numeric(df["valor"], errors="coerce")  # FRED usa "." para missing
    df = df.dropna(subset=["valor"])

    if df.empty:
        raise ValueError(f"Serie FRED '{serie}' no devolvió ningún valor válido")

    ultima_fila = df.iloc[-1]
    tasa_decimal = float(ultima_fila["valor"]) / 100.0
    fecha = str(ultima_fila["fecha"])

    logger.info(f"Risk-free rate ({serie}): {tasa_decimal:.4%} al {fecha}")
    return tasa_decimal, fecha


def obtener_tasa_fred(serie: str) -> tuple[float, str]:
    """
    Alias genérico: misma lógica de obtener_risk_free_rate pero pensado para
    pedir cualquier serie de FRED, no solo la risk-free. Se usa para traer
    el Treasury a 10 años (DGS10) como dato INFORMATIVO -- distinto del
    risk-free rate (DGS3MO) que se usa en las fórmulas de Sharpe/Sortino/etc.
    """
    return obtener_risk_free_rate(serie=serie)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    tasa, fecha = obtener_risk_free_rate()
    print(f"Risk-free rate: {tasa:.4%} (dato al {fecha})")
