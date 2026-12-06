"""Camada de sincronização com o Supabase (PostgreSQL) com deduplicação de 24h."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from supabase import Client, create_client

from config import STORES
from normalizer import (
    calculate_base_unit_price,
    normalize_category,
    normalize_name,
    normalize_promo_date,
    parse_brl_price,
)

logger = logging.getLogger("mercadoradar.supabase")


@dataclass
class SyncStats:
    inserted: int = 0
    skipped_duplicates: int = 0
    invalid: int = 0


def _parse_iso_utc(raw_ts: Optional[str]) -> Optional[datetime]:
    """Converte timestamps ISO do Supabase para datetime ciente de fuso UTC."""
    if not raw_ts:
        return None
    text = str(raw_ts).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _sanitize_env(raw: Optional[str]) -> str:
    """Remove espaços, quebras de linha e aspas envolventes de variáveis de ambiente."""
    return (
        str(raw or "")
        .replace("\r", "")
        .replace("\n", "")
        .strip()
        .strip('"')
        .strip("'")
        .strip()
    )


class SupabaseSync:
    """Gerencia leitura de cache em memória e inserção deduplicada no Supabase."""

    def __init__(self, url: Optional[str] = None, key: Optional[str] = None) -> None:
        self.url = _sanitize_env(url or os.getenv("SUPABASE_URL"))
        self.key = _sanitize_env(
            key
            or os.getenv("SUPABASE_KEY")
            or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        )

        if not self.url or not self.key:
            raise RuntimeError(
                "Variáveis de ambiente SUPABASE_URL e SUPABASE_KEY são obrigatórias "
                "(ou execute com --dry-run para testar sem gravar no banco)."
            )

        logger.info(
            "Inicializando cliente Supabase | len(SUPABASE_URL)=%d | starts_with_https=%s | len(SUPABASE_KEY)=%d",
            len(self.url),
            self.url.startswith("https://"),
            len(self.key),
        )
        self.client: Client = create_client(self.url, self.key)

        # Caches em memória para minimizar chamadas HTTP durante a execução
        self._markets_by_norm: Dict[str, Any] = {}
        self._products_by_norm: Dict[str, Any] = {}
        self._latest_prices: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self._loaded = False

    def preload(self) -> None:
        """Carrega mercados, produtos e últimos preços atuais do Supabase."""
        if self._loaded:
            return

        logger.info("Carregando referência atual do Supabase (mr_markets, mr_products, mr_latest_prices)...")

        markets_res = self.client.table("mr_markets").select("id, name, color, city").execute()
        for row in markets_res.data or []:
            norm = normalize_name(row.get("name", ""))
            if norm:
                self._markets_by_norm[norm] = row["id"]

        products_res = (
            self.client.table("mr_products")
            .select("id, name, normalized_name, category, default_unit")
            .execute()
        )
        for row in products_res.data or []:
            norm = row.get("normalized_name") or normalize_name(row.get("name", ""))
            if norm:
                self._products_by_norm[norm] = row["id"]

        latest_res = (
            self.client.table("mr_latest_prices")
            .select("product_id, market_id, price, is_promo, created_at")
            .execute()
        )
        for row in latest_res.data or []:
            key = (str(row["product_id"]), str(row["market_id"]))
            self._latest_prices[key] = {
                "price": float(row.get("price") or 0.0),
                "is_promo": bool(row.get("is_promo")),
                "created_at": _parse_iso_utc(row.get("created_at")),
            }

        self._loaded = True
        logger.info(
            "Referência carregada: %d mercados, %d produtos, %d preços recentes.",
            len(self._markets_by_norm),
            len(self._products_by_norm),
            len(self._latest_prices),
        )

    def ensure_market(self, store_key: str) -> Any:
        """Resolve o ID do supermercado em mr_markets ou cria o registro caso não exista."""
        self.preload()
        store_cfg = STORES[store_key]

        candidates = [store_cfg["name"]] + list(store_cfg.get("aliases", []))
        for candidate in candidates:
            norm = normalize_name(candidate)
            if norm in self._markets_by_norm:
                return self._markets_by_norm[norm]

        logger.info("Mercado '%s' não encontrado em mr_markets; criando registro...", store_cfg["name"])
        insert_res = (
            self.client.table("mr_markets")
            .insert(
                {
                    "name": store_cfg["name"],
                    "color": store_cfg["color"],
                    "city": store_cfg["city"],
                }
            )
            .execute()
        )
        rows = insert_res.data or []
        if not rows:
            raise RuntimeError(f"Falha ao criar mercado '{store_cfg['name']}' em mr_markets.")

        market_id = rows[0]["id"]
        self._markets_by_norm[normalize_name(store_cfg["name"])] = market_id
        return market_id

    def ensure_product(self, name: str, category: str, default_unit: str) -> Any:
        """Casa produto existente em mr_products via normalized_name ou cria novo registro."""
        self.preload()
        clean_name = str(name or "").strip()
        norm = normalize_name(clean_name)

        if norm in self._products_by_norm:
            return self._products_by_norm[norm]

        res = (
            self.client.table("mr_products")
            .insert(
                {
                    "name": clean_name,
                    "normalized_name": norm,
                    "category": normalize_category(category),
                    "default_unit": default_unit or "un",
                }
            )
            .execute()
        )
        rows = res.data or []
        if not rows:
            raise RuntimeError(f"Falha ao criar produto '{clean_name}' em mr_products.")

        product_id = rows[0]["id"]
        self._products_by_norm[norm] = product_id
        return product_id

    def _is_recent_duplicate(
        self,
        product_id: Any,
        market_id: Any,
        price: float,
        is_promo: bool,
    ) -> bool:
        """Retorna True se o último preço nas últimas 24h tiver exatamente mesmo price e is_promo."""
        key = (str(product_id), str(market_id))
        latest = self._latest_prices.get(key)
        if not latest:
            return False

        same_price = abs(float(latest["price"]) - float(price)) < 0.005
        same_promo = bool(latest["is_promo"]) == bool(is_promo)
        if not (same_price and same_promo):
            return False

        created_at = latest.get("created_at")
        if created_at is None:
            return False

        cutoff = datetime.now(timezone.utc) - timedelta(hours=24)
        return created_at >= cutoff

    def sync_store_items(self, store_key: str, items: List[Dict[str, Any]]) -> SyncStats:
        """Sincroniza todos os itens extraídos de um supermercado para mr_products e mr_prices."""
        stats = SyncStats()
        if not items:
            return stats

        self.preload()
        market_id = self.ensure_market(store_key)
        default_source = STORES[store_key].get("source", "Site")

        rows_to_insert: List[Dict[str, Any]] = []
        now_utc = datetime.now(timezone.utc)

        for raw in items:
            name = str(raw.get("name") or "").strip()
            price = parse_brl_price(raw.get("price"))
            if len(name) < 2 or price is None or price <= 0:
                stats.invalid += 1
                continue

            unit = str(raw.get("unit") or "un").strip() or "un"
            category = normalize_category(raw.get("category"))
            is_promo = bool(raw.get("is_promo", False))
            promo_valid_until = normalize_promo_date(raw.get("promo_valid_until")) if is_promo else None
            source = str(raw.get("source") or default_source)
            base_unit, base_unit_price = calculate_base_unit_price(price, unit)

            product_id = self.ensure_product(name=name, category=category, default_unit=unit)

            if self._is_recent_duplicate(product_id, market_id, price, is_promo):
                stats.skipped_duplicates += 1
                continue

            rows_to_insert.append(
                {
                    "product_id": product_id,
                    "market_id": market_id,
                    "price": price,
                    "unit": unit,
                    "base_unit": base_unit,
                    "base_unit_price": base_unit_price,
                    "is_promo": is_promo,
                    "promo_valid_until": promo_valid_until,
                    "source": source,
                }
            )

            # Atualiza cache em memória para evitar duplicatas dentro da mesma execução
            self._latest_prices[(str(product_id), str(market_id))] = {
                "price": price,
                "is_promo": is_promo,
                "created_at": now_utc,
            }

        # Insere em lotes de 50 linhas para estabilidade e velocidade
        batch_size = 50
        for start in range(0, len(rows_to_insert), batch_size):
            batch = rows_to_insert[start : start + batch_size]
            self.client.table("mr_prices").insert(batch).execute()
            stats.inserted += len(batch)

        return stats
