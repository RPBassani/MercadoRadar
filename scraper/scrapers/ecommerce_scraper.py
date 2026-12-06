"""Scraper de e-commerce (Angeloni e Condor) usando Playwright + BeautifulSoup4."""

from __future__ import annotations

import html as html_lib
import json
import logging
import random
import re
import time
from typing import Any, Dict, List, Optional
from urllib.parse import quote, quote_plus

from bs4 import BeautifulSoup
from playwright.sync_api import BrowserContext, Page, TimeoutError as PlaywrightTimeoutError, sync_playwright

from config import (
    MAX_DELAY_SEC,
    MIN_DELAY_SEC,
    PLAYWRIGHT_TIMEOUT_MS,
    STORES,
    TRACKED_ITEMS,
    USER_AGENT,
)
from normalizer import (
    extract_unit_from_text,
    infer_category_from_name,
    normalize_category,
    normalize_name,
    parse_brl_price,
)

logger = logging.getLogger("mercadoradar.ecommerce")

PRICE_REGEX = re.compile(r"R\$\s*\d{1,3}(?:\.\d{3})*,\d{2}")

CARD_SELECTORS = [
    ".item-product-wrapper",
    "[class*='vtex-product-summary']",
    "[class*='product-card']",
    "[class*='productCard']",
    "[class*='card-produto']",
    "[class*='item-produto']",
    "[data-testid*='product']",
    "article[class*='product']",
    "li[class*='product']",
    "[class*='shelf'] [class*='item']",
]

TITLE_SELECTORS = [
    "[class*='productBrand']",
    "[class*='product-name']",
    "[class*='productName']",
    "[class*='product-title']",
    "[class*='card-title']",
    "h2",
    "h3",
    "h4",
    "img[alt]",
    "a[title]",
]

PROMO_HINT_KEYWORDS = (
    "oferta",
    "promo",
    "desconto",
    "clube",
    "economize",
    "%",
    "off",
)


def _polite_delay() -> None:
    time.sleep(random.uniform(MIN_DELAY_SEC, MAX_DELAY_SEC))


def _extract_from_json_ld(
    soup: BeautifulSoup,
    default_category: str,
    default_unit: str,
    is_deals_page: bool,
) -> List[Dict[str, Any]]:
    """Extrai produtos de blocos JSON-LD (Schema.org Product / ItemList)."""
    results: List[Dict[str, Any]] = []

    def _visit(node: Any) -> None:
        if isinstance(node, list):
            for entry in node:
                _visit(entry)
            return
        if not isinstance(node, dict):
            return

        node_type = node.get("@type")
        if isinstance(node_type, list):
            node_types = [str(t).lower() for t in node_type]
        else:
            node_types = [str(node_type or "").lower()]

        if "product" in node_types:
            name = html_lib.unescape(str(node.get("name") or "")).strip()
            offers = node.get("offers")
            if isinstance(offers, list) and offers:
                offers = offers[0]

            price = None
            is_promo = is_deals_page
            if isinstance(offers, dict):
                price = parse_brl_price(
                    offers.get("price") or offers.get("lowPrice")
                )
                high_price = parse_brl_price(offers.get("highPrice"))
                if price and high_price and high_price > price:
                    is_promo = True

            if len(name) >= 3 and price:
                unit = extract_unit_from_text(name, default_unit)
                raw_cat = node.get("category")
                category = (
                    normalize_category(raw_cat, default_category)
                    if raw_cat
                    else infer_category_from_name(name, default_category)
                )
                results.append(
                    {
                        "name": name,
                        "category": category,
                        "price": price,
                        "unit": unit,
                        "is_promo": is_promo,
                        "promo_valid_until": None,
                        "source": "Site",
                    }
                )
            return

        if "itemlist" in node_types and isinstance(node.get("itemListElement"), list):
            for el in node["itemListElement"]:
                if isinstance(el, dict) and "item" in el:
                    _visit(el["item"])
                else:
                    _visit(el)

        if "@graph" in node:
            _visit(node["@graph"])

    for script in soup.find_all("script", attrs={"type": "application/ld+json"}):
        raw_text = script.string or script.get_text() or ""
        if not raw_text.strip():
            continue
        try:
            payload = json.loads(raw_text)
        except json.JSONDecodeError:
            continue
        _visit(payload)

    return results


def _extract_from_dom_cards(
    soup: BeautifulSoup,
    default_category: str,
    default_unit: str,
    is_deals_page: bool,
) -> List[Dict[str, Any]]:
    """Extrai produtos dos cards HTML renderizados com múltiplos seletores de fallback."""
    results: List[Dict[str, Any]] = []
    cards = []

    for selector in CARD_SELECTORS:
        found = soup.select(selector)
        if found:
            cards = found
            break

    for card in cards:
        text_all = card.get_text(" ", strip=True)
        if not text_all or "R$" not in text_all:
            continue

        # Nome do produto
        name = ""
        for t_sel in TITLE_SELECTORS:
            t_el = card.select_one(t_sel)
            if t_el:
                candidate = t_el.get("alt") or t_el.get("title") or t_el.get_text(" ", strip=True)
                candidate = re.sub(r"\s+", " ", str(candidate or "")).strip()
                if len(candidate) >= 3 and "R$" not in candidate and candidate.lower() not in ("oferta", "promoção", "promocao"):
                    name = candidate
                    break

        if not name:
            continue

        # Captura todos os preços em R$ dentro do card
        raw_prices = PRICE_REGEX.findall(text_all)
        parsed_prices = [p for p in (parse_brl_price(rp) for rp in raw_prices) if p]
        if not parsed_prices:
            continue

        # Se houver preço riscado ("de R$ X por R$ Y"), o menor costuma ser o preço promocional atual
        current_price = min(parsed_prices)
        has_strikethrough = bool(
            card.select_one("del, s, [class*='listPrice'], [class*='old-price'], [class*='price-from'], [class*='line-through']")
        )
        lower_text = text_all.lower()
        has_promo_badge = any(kw in lower_text for kw in PROMO_HINT_KEYWORDS)
        is_promo = bool(
            is_deals_page
            or has_strikethrough
            or (len(set(parsed_prices)) >= 2 and max(parsed_prices) > current_price)
            or has_promo_badge
        )

        unit = extract_unit_from_text(name, default_unit)
        category = (
            infer_category_from_name(name, default_category)
            if is_deals_page
            else normalize_category(default_category)
        )
        results.append(
            {
                "name": name,
                "category": category,
                "price": current_price,
                "unit": unit,
                "is_promo": is_promo,
                "promo_valid_until": None,
                "source": "Site",
            }
        )

    return results


def _fetch_rendered_html(page: Page, url: str) -> Optional[str]:
    """Abre a URL no Playwright, aguarda renderização e faz scroll leve para lazy-load."""
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=PLAYWRIGHT_TIMEOUT_MS)
        try:
            page.wait_for_load_state("networkidle", timeout=4500)
        except PlaywrightTimeoutError:
            pass

        # Scroll suave para acionar carregamento preguiçoso de cards
        page.evaluate("window.scrollBy(0, 700)")
        page.wait_for_timeout(600)
        return page.content()
    except PlaywrightTimeoutError:
        logger.warning("Timeout ao carregar %s", url)
        return None
    except Exception as exc:
        logger.warning("Erro ao carregar %s: %s", url, exc)
        return None


def _matches_query(product_name: str, query: str) -> bool:
    """Verifica se o produto retornado pela busca é minimamente compatível com o termo."""
    norm_name = normalize_name(product_name)
    tokens = [tok for tok in normalize_name(query).split() if len(tok) >= 3]
    if not tokens:
        return True
    # Ao menos o primeiro termo principal deve aparecer no nome
    return tokens[0] in norm_name


def _deduplicate_items(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Remove duplicatas mantendo o menor preço (com preferência para ofertas)."""
    best_by_norm: Dict[str, Dict[str, Any]] = {}
    for item in items:
        norm = normalize_name(item["name"])
        if not norm:
            continue
        existing = best_by_norm.get(norm)
        if not existing:
            best_by_norm[norm] = item
        else:
            if item["price"] < existing["price"] or (
                item["price"] == existing["price"] and item["is_promo"] and not existing["is_promo"]
            ):
                best_by_norm[norm] = item
    return list(best_by_norm.values())


def scrape_ecommerce_store(
    store_key: str,
    max_items: Optional[int] = None,
) -> List[Dict[str, Any]]:
    """Coleta ofertas e preços buscados para uma loja de e-commerce (Angeloni ou Condor)."""
    store_cfg = STORES[store_key]
    store_name = store_cfg["name"]
    logger.info("[%s] Iniciando coleta via Playwright...", store_name)

    collected: List[Dict[str, Any]] = []
    tracked = TRACKED_ITEMS[:max_items] if max_items else TRACKED_ITEMS

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        context: BrowserContext = browser.new_context(
            ignore_https_errors=True,
            user_agent=USER_AGENT,
            locale="pt-BR",
            timezone_id="America/Sao_Paulo",
            viewport={"width": 1366, "height": 900},
            extra_http_headers={"Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8"},
        )

        # Bloqueia mídia e fontes para acelerar o scraping em CI
        context.route(
            "**/*",
            lambda route: route.abort()
            if route.request.resource_type in ("media", "font")
            else route.continue_(),
        )

        page = context.new_page()

        try:
            # 1. Páginas de ofertas da loja
            for deals_url in store_cfg.get("deals_urls", []):
                html = _fetch_rendered_html(page, deals_url)
                if not html:
                    continue

                soup = BeautifulSoup(html, "html.parser")
                page_items = _extract_from_json_ld(soup, "Mercearia", "un", is_deals_page=True)
                if not page_items:
                    page_items = _extract_from_dom_cards(soup, "Mercearia", "un", is_deals_page=True)

                if page_items:
                    logger.info(
                        "[%s] %d ofertas coletadas em %s",
                        store_name,
                        len(page_items),
                        deals_url,
                    )
                    collected.extend(page_items[:40])
                    break  # Primeira URL de ofertas funcional já basta

                _polite_delay()

            # 2. Buscas direcionadas pelos itens monitorados (TRACKED_ITEMS)
            search_template = store_cfg.get("search_url_template")
            if search_template:
                for entry in tracked:
                    query = entry["query"]
                    category = entry["category"]
                    default_unit = entry.get("default_unit", "un")
                    search_url = search_template.format(
                        query=quote_plus(query),
                        query_path=quote(query, safe=""),
                    )

                    try:
                        html = _fetch_rendered_html(page, search_url)
                        if not html:
                            continue

                        soup = BeautifulSoup(html, "html.parser")
                        found = _extract_from_json_ld(soup, category, default_unit, is_deals_page=False)
                        if not found:
                            found = _extract_from_dom_cards(soup, category, default_unit, is_deals_page=False)

                        relevant = [it for it in found if _matches_query(it["name"], query)]
                        # Mantém até os 3 melhores resultados por termo para evitar ruído
                        if relevant:
                            relevant.sort(key=lambda x: x["price"])
                            collected.extend(relevant[:3])
                    except Exception as exc:
                        logger.warning("[%s] Falha na busca '%s': %s", store_name, query, exc)
                    finally:
                        _polite_delay()
        finally:
            context.close()
            browser.close()

    deduped = _deduplicate_items(collected)
    logger.info("[%s] Coleta finalizada: %d itens únicos extraídos.", store_name, len(deduped))
    return deduped
