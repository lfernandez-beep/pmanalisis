import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "pipeline"))

import pandas as pd
from update import reescalar_historia, hacer_upsert
from export_web import exportar
from argentina import resumir


def test_split_no_deja_salto_falso():
    d = pd.bdate_range("2025-01-01", periods=6)
    viejo = pd.DataFrame({"AAA": [100.0, 102, 104, 106]}, index=d[:4])
    nuevo = pd.DataFrame({"AAA": [52.0, 53, 54, 55]}, index=d[2:])   # split 2:1
    r = hacer_upsert(reescalar_historia(viejo, nuevo), nuevo)
    assert list(r["AAA"]) == [50.0, 51, 52, 53, 54, 55]


def test_export_respeta_inicio_y_huecos(tmp_path):
    d = pd.bdate_range("2025-01-01", periods=4)
    p = pd.DataFrame({"AAA": [None, 10.0, None, 11.0]}, index=d)
    v = pd.DataFrame({"AAA": [None, 100.0, None, 100.0]}, index=d)
    exportar(p, v, {}, {"AAA": "etf"}, tmp_path)
    assert json.loads((tmp_path / "p" / "AAA.json").read_text()) == {"s": 1, "v": [10.0, None, 11.0]}
    idx = json.loads((tmp_path / "index.json").read_text())
    assert idx["activos"]["AAA"] == {"tipo": "etf", "adv": 1050, "n": 2}


def test_liquidez_en_usd():
    d = pd.bdate_range("2025-01-01", periods=2)
    r = resumir(pd.Series([1000.0, 1000], index=d), pd.Series([10, 30], index=d), 1000)
    assert r["ars"] == 20000 and r["usd"] == 20


def test_no_guarda_la_rueda_abierta():
    from update import solo_ruedas_cerradas
    m = pd.DataFrame({"A": [1, 2]}, index=pd.to_datetime(["2026-12-24", "2026-12-28"]))
    assert len(solo_ruedas_cerradas(m, pd.Timestamp("2026-12-28 11:00", tz="America/New_York"))) == 1
    assert len(solo_ruedas_cerradas(m, pd.Timestamp("2026-12-28 18:00", tz="America/New_York"))) == 2


def test_semanal(tmp_path):
    from export_web import exportar_semanal
    d = pd.bdate_range("2025-01-06", periods=10)
    exportar_semanal(pd.DataFrame({"A": [100.0] * 5 + [110.0] * 5}, index=d), tmp_path)
    assert json.loads((tmp_path / "semanal.json").read_text()) == {"fechas": ["2025-01-17"], "r": {"A": [1000]}}


def test_filtro_de_etfs_liquidos():
    from ampliar_etfs import liquidos
    d = pd.bdate_range("2025-01-01", periods=25)
    datos = pd.concat({"A": pd.DataFrame({"Close": 100.0, "Volume": 100_000}, index=d),
                       "B": pd.DataFrame({"Close": 10.0, "Volume": 10}, index=d)}, axis=1)
    assert liquidos(datos, ["A", "B", "C"], 2_000_000) == ["A"]


def test_excluye_apalancados_e_inversos():
    from ampliar_etfs import NO_APTOS
    for n in ["Tradr 1.5X Short NVDA Daily ETF", "ProShares UltraPro QQQ", "ProShares Short S&P500", "YieldMax MSTR Option Income Strategy ETF"]:
        assert NO_APTOS.search(n), n
    for n in ["JPMorgan Ultra-Short Income ETF", "Vanguard Short-Term Treasury ETF", "Global X Robotics & Artificial Intelligence ETF"]:
        assert not NO_APTOS.search(n), n
