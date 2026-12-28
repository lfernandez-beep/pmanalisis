# Portfolio Lab

Web estática: análisis, optimización y backtest de carteras. No hay servidor:
GitHub Actions actualiza los datos y publica en GitHub Pages; el cálculo corre en el navegador.
La cartera que cargás queda solo en tu navegador, no se sube al repo.

## Publicar (una sola vez)
1. **Settings → Pages → Source: GitHub Actions**.
2. **Actions → Datos y publicación → Run workflow**.
3. La URL aparece al terminar (`https://lfernandez-beep.github.io/pmanalisis/`).

Después corre solo cada sábado.

## Sumar un ticker
Agregalo en `data/tickers_extra.txt` (un ticker de Yahoo por línea). Al guardar se corre el workflow.

## Estructura
- `pipeline/` descarga, métricas y exportación
- `data/processed/` base de precios (única copia)
- `dashboard/` la web (`core.js` = cálculos)
- `tests/` `python -m pytest tests` y `node tests/test_core.js`

## Límites
- Datos de Yahoo Finance: gratuitos y sin garantía.
- Retorno esperado y simulaciones son supuestos, no pronósticos.
- Composición de ETFs: solo las 10 principales posiciones.
- No incluye costos, impuestos ni modelos tácticos.
