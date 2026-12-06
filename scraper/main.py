"""Orquestrador principal do pipeline automatizado de coleta do MercadoRadar."""

from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from dotenv import load_dotenv

# Garante que os imports funcionem tanto via `python scraper/main.py` quanto `python main.py`
SCRAPER_DIR = Path(__file__).resolve().parent
if str(SCRAPER_DIR) not in sys.path:
    sys.path.insert(0, str(SCRAPER_DIR))

from config import STORES  # noqa: E402
from normalizer import calculate_base_unit_price  # noqa: E402
from scrapers.ecommerce_scraper import scrape_ecommerce_store  # noqa: E402
from scrapers.flyer_scraper import scrape_flyer_store  # noqa: E402
from supabase_sync import SupabaseSync, SyncStats  # noqa: E402


def configure_logging() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )


def load_environment() -> None:
    load_dotenv(SCRAPER_DIR / ".env", override=False)
    load_dotenv(SCRAPER_DIR.parent / ".env", override=False)


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    valid_store_keys = list(STORES.keys())
    parser = argparse.ArgumentParser(
        description="MercadoRadar — Pipeline automatizado de coleta de preços (Jaraguá do Sul - SC)"
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Executa a coleta e imprime os itens encontrados sem gravar no Supabase.",
    )
    parser.add_argument(
        "--store",
        type=str,
        default=None,
        help=f"Executa apenas um supermercado específico ({', '.join(valid_store_keys)}).",
    )
    parser.add_argument(
        "--max-items",
        type=int,
        default=None,
        help="Limita a quantidade de termos de TRACKED_ITEMS consultados no e-commerce (útil para testes locais).",
    )
    return parser.parse_args(argv)


def resolve_target_stores(store_arg: Optional[str]) -> List[str]:
    if not store_arg:
        return list(STORES.keys())

    normalized = store_arg.strip().lower().replace("-", "_")
    if normalized not in STORES:
        valid = ", ".join(STORES.keys())
        raise ValueError(f"Mercado inválido '{store_arg}'. Opções válidas: {valid}")
    return [normalized]


def print_dry_run_items(store_name: str, items: List[Dict[str, Any]]) -> None:
    print(f"\n--- [DRY-RUN] {store_name}: {len(items)} itens extraídos ---")
    for idx, item in enumerate(items, start=1):
        price = float(item.get("price") or 0.0)
        unit = str(item.get("unit") or "un")
        base_unit, base_price = calculate_base_unit_price(price, unit)
        promo_flag = "OFERTA" if item.get("is_promo") else "NORMAL"
        valid_until = item.get("promo_valid_until") or "-"
        print(
            f"  {idx:02d}. {item['name']} | {item.get('category', 'Mercearia')} | "
            f"R$ {price:.2f}/{unit} (R$ {base_price:.2f}/{base_unit}) | "
            f"{promo_flag} | validade: {valid_until} | fonte: {item.get('source', '-')}"
        )


def run_store(store_key: str, max_items: Optional[int] = None, dry_run: bool = False) -> List[Dict[str, Any]]:
    store_cfg = STORES[store_key]
    scraper_type = store_cfg["scraper_type"]

    if scraper_type == "ecommerce":
        return scrape_ecommerce_store(store_key, max_items=max_items)
    if scraper_type == "flyer":
        return scrape_flyer_store(store_key, dry_run=dry_run)

    raise ValueError(f"Tipo de scraper desconhecido '{scraper_type}' para '{store_key}'.")


def main(argv: Optional[List[str]] = None) -> int:
    configure_logging()
    load_environment()
    logger = logging.getLogger("mercadoradar.main")

    args = parse_args(argv)
    try:
        target_stores = resolve_target_stores(args.store)
    except ValueError as exc:
        logger.error(str(exc))
        return 2

    mode_label = "DRY-RUN (sem escrita no Supabase)" if args.dry_run else "PRODUÇÃO (Supabase)"
    logger.info("Iniciando MercadoRadar Scraper | Modo: %s | Lojas: %s", mode_label, ", ".join(target_stores))

    sync_client: Optional[SupabaseSync] = None
    if not args.dry_run:
        try:
            sync_client = SupabaseSync()
            sync_client.preload()
        except Exception as exc:
            logger.error("Falha ao inicializar conexão com o Supabase: %s", exc)
            return 1

    summary: List[Dict[str, Any]] = []

    for store_key in target_stores:
        store_name = STORES[store_key]["name"]
        entry: Dict[str, Any] = {
            "store_key": store_key,
            "store_name": store_name,
            "found": 0,
            "inserted": 0,
            "skipped_duplicates": 0,
            "error": None,
        }

        try:
            items = run_store(store_key, max_items=args.max_items, dry_run=args.dry_run)
            entry["found"] = len(items)

            if args.dry_run:
                print_dry_run_items(store_name, items)
            elif sync_client is not None:
                stats: SyncStats = sync_client.sync_store_items(store_key, items)
                entry["inserted"] = stats.inserted
                entry["skipped_duplicates"] = stats.skipped_duplicates
        except Exception as exc:
            logger.exception("[%s] Erro durante execução do scraper: %s", store_name, exc)
            entry["error"] = str(exc)

        summary.append(entry)

    # Relatório final consolidado
    total_found = sum(r["found"] for r in summary)
    total_inserted = sum(r["inserted"] for r in summary)
    total_skipped = sum(r["skipped_duplicates"] for r in summary)
    errors = [r for r in summary if r["error"]]

    logger.info("=" * 66)
    logger.info("RESUMO DA COLETA — MERCADORADAR")
    logger.info("-" * 66)
    for row in summary:
        status = "ERRO" if row["error"] else "OK"
        logger.info(
            "%-12s | %-4s | encontrados: %3d | novos: %3d | duplicados(24h): %3d%s",
            row["store_name"],
            status,
            row["found"],
            row["inserted"],
            row["skipped_duplicates"],
            f" | erro: {row['error']}" if row["error"] else "",
        )
    logger.info("-" * 66)
    logger.info(
        "TOTAL        | encontrados: %d | novos inseridos: %d | duplicados ignorados: %d | erros: %d",
        total_found,
        total_inserted,
        total_skipped,
        len(errors),
    )
    logger.info("=" * 66)

    # Falha apenas se TODAS as lojas selecionadas deram erro
    if len(errors) == len(summary) and len(summary) > 0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
