"""Scraper de encartes (Komprão, Cooper e Rancho Bom) com extração via Gemini 3.5 Flash Lite."""

from __future__ import annotations

import json
import logging
import os
import re
from datetime import datetime
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import parse_qs, urljoin, urlparse

import requests
import urllib3
from bs4 import BeautifulSoup
from google import genai
from google.genai import types
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright

from config import (
    GEMINI_MODEL,
    MAX_FLYER_FILE_BYTES,
    MAX_FLYER_FILES_PER_STORE,
    MIN_FLYER_IMAGE_BYTES,
    PLAYWRIGHT_TIMEOUT_MS,
    REQUEST_TIMEOUT_SEC,
    STORES,
    USER_AGENT,
)
from normalizer import (
    normalize_category,
    normalize_name,
    normalize_promo_date,
    parse_brl_price,
)

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

logger = logging.getLogger("mercadoradar.flyer")

IGNORED_ASSET_PATTERNS = (
    "logo",
    "icon",
    "ico-",
    "favicon",
    "avatar",
    "whatsapp",
    "whats_",
    "baixe",
    "facebook",
    "instagram",
    "youtube",
    "tiktok",
    "linkedin",
    "sprite",
    "pixel",
    "placeholder",
    "loading",
    "banner_pagina",
    ".svg",
    ".gif",
)

FLYER_POSITIVE_KEYWORDS = (
    "encarte",
    "tabloide",
    "oferta",
    "folheto",
    "jornal",
    "promo",
    "catalogo",
    "laminas",
    "lamina",
    "campanha",
    "pagina",
    "folder",
    "image.isu.pub",
)

SUBPAGE_KEYWORDS = ("encarte", "tabloide", "oferta", "folheto", "jornal")

BG_IMAGE_REGEX = re.compile(r"background-image\s*:\s*url\((['\"]?)(.+?)\1\)", re.IGNORECASE)


def _is_valid_gemini_key(key: str) -> bool:
    clean = (key or "").strip()
    if not clean or len(clean) < 15:
        return False
    if "SUA-CHAVE" in clean or "YOUR_GEMINI" in clean:
        return False
    return True


def _http_session() -> requests.Session:
    session = requests.Session()
    session.headers.update(
        {
            "User-Agent": USER_AGENT,
            "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
        }
    )
    return session


def _safe_get(session: requests.Session, url: str) -> Optional[requests.Response]:
    """Faz GET tentando verificação TLS padrão e com fallback em caso de certificado regional vencido."""
    try:
        return session.get(url, timeout=REQUEST_TIMEOUT_SEC, allow_redirects=True)
    except requests.exceptions.SSLError:
        logger.debug("Erro TLS em %s; tentando fallback sem verificação estrita.", url)
        try:
            return session.get(url, timeout=REQUEST_TIMEOUT_SEC, allow_redirects=True, verify=False)
        except requests.RequestException as exc:
            logger.debug("Fallback TLS falhou em %s: %s", url, exc)
            return None
    except requests.RequestException as exc:
        logger.debug("Requests falhou em %s: %s", url, exc)
        return None


def _fetch_html_requests(session: requests.Session, url: str) -> Optional[str]:
    resp = _safe_get(session, url)
    if resp and resp.status_code == 200 and "text/html" in resp.headers.get("Content-Type", "").lower():
        return resp.text
    return None


def _fetch_html_playwright(url: str) -> Optional[str]:
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            context = browser.new_context(
                ignore_https_errors=True,
                user_agent=USER_AGENT,
                locale="pt-BR",
                timezone_id="America/Sao_Paulo",
            )
            page = context.new_page()
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=PLAYWRIGHT_TIMEOUT_MS)
                try:
                    page.wait_for_load_state("networkidle", timeout=10000)
                except PlaywrightTimeoutError:
                    pass
                page.evaluate("window.scrollBy(0, 900)")
                page.wait_for_timeout(1200)
                return page.content()
            finally:
                context.close()
                browser.close()
    except Exception as exc:
        logger.warning("Playwright falhou em %s: %s", url, exc)
        return None


def _is_ignored_url(url: str) -> bool:
    lower = url.lower()
    if lower.startswith("data:") or lower.startswith("javascript:") or lower.startswith("mailto:"):
        return True
    return any(tok in lower for tok in IGNORED_ASSET_PATTERNS)


def _guess_mime_from_url(url: str) -> Optional[str]:
    path = urlparse(url).path.lower()
    if path.endswith(".pdf"):
        return "application/pdf"
    if path.endswith(".png"):
        return "image/png"
    if path.endswith(".webp"):
        return "image/webp"
    if path.endswith(".jpg") or path.endswith(".jpeg"):
        return "image/jpeg"
    return None


def _score_candidate(url: str, context_text: str, city_keywords: List[str]) -> int:
    combined = normalize_name(url + " " + context_text)
    score = 0
    if urlparse(url).path.lower().endswith(".pdf"):
        score += 50
    if "image.isu.pub" in url.lower():
        score += 45
    if any(kw in combined for kw in FLYER_POSITIVE_KEYWORDS):
        score += 25
    if any(normalize_name(ck) in combined for ck in city_keywords):
        score += 30
    return score


def _resolve_issuu_pages(iframe_src: str, session: requests.Session) -> List[str]:
    """Converte um embed Issuu (`e.issuu.com/embed.html?d=...&u=...`) em URLs diretas das páginas JPG."""
    parsed = urlparse(iframe_src)
    if "issuu.com" not in parsed.netloc.lower():
        return []

    qs = parse_qs(parsed.query)
    doc = (qs.get("d") or [""])[0].strip()
    user = (qs.get("u") or [""])[0].strip()
    if not doc or not user:
        return []

    reader_url = f"https://reader3.isu.pub/{user}/{doc}/reader3_4.json"
    resp = _safe_get(session, reader_url)
    if not resp or resp.status_code != 200:
        return []

    try:
        payload = resp.json()
    except ValueError:
        return []

    pages = payload.get("document", {}).get("pages", [])
    urls: List[str] = []
    for page_obj in pages:
        uri = str(page_obj.get("imageUri") or "").strip()
        if uri:
            full = uri if uri.startswith("http") else f"https://{uri.lstrip('/')}"
            urls.append(full)
    return urls


def _extract_candidates_from_html(
    html: str,
    base_url: str,
    city_keywords: List[str],
    session: requests.Session,
) -> Tuple[List[Tuple[int, str]], List[str]]:
    """Extrai links candidatos de PDF/imagem, embeds Issuu, background-image e subpáginas de encarte."""
    soup = BeautifulSoup(html, "html.parser")
    candidates: Dict[str, int] = {}
    subpages: List[str] = []
    base_domain = urlparse(base_url).netloc.lower()

    def _register(raw_url: Optional[str], text_hint: str, bonus: int = 0) -> None:
        if not raw_url:
            return
        full_url = urljoin(base_url, raw_url.strip())
        if _is_ignored_url(full_url):
            return
        mime = _guess_mime_from_url(full_url)
        if not mime:
            return
        score = _score_candidate(full_url, text_hint, city_keywords) + bonus
        prev = candidates.get(full_url, -1)
        if score > prev:
            candidates[full_url] = score

    # 1. Links <a href> para PDFs, imagens ou subpáginas de ofertas/tabloides
    for anchor in soup.find_all("a", href=True):
        href = str(anchor["href"]).strip()
        full_url = urljoin(base_url, href)
        text_hint = (anchor.get_text(" ", strip=True) + " " + str(anchor.get("title") or "")).strip()

        if _guess_mime_from_url(full_url):
            _register(full_url, text_hint)
        else:
            parsed = urlparse(full_url)
            if (
                parsed.netloc.lower() == base_domain
                and full_url.rstrip("/") != base_url.rstrip("/")
                and not _is_ignored_url(full_url)
                and any(kw in normalize_name(full_url + " " + text_hint) for kw in SUBPAGE_KEYWORDS)
            ):
                if full_url not in subpages:
                    subpages.append(full_url)

    # 2. Iframes (PDF embutido ou visualizador Issuu)
    for iframe in soup.find_all("iframe", src=True):
        src = urljoin(base_url, str(iframe["src"]).strip())
        if "issuu.com" in src.lower():
            issuu_pages = _resolve_issuu_pages(src, session)
            for idx, page_url in enumerate(issuu_pages):
                # Prioriza as primeiras páginas do encarte na ordem natural
                _register(page_url, "encarte issuu", bonus=max(0, 20 - idx))
        else:
            _register(src, str(iframe.get("title") or "encarte"))

    # 3. Inline CSS background-image (ex: turn.js flipbook do Rancho Bom)
    for styled_el in soup.find_all(style=True):
        style_val = str(styled_el.get("style") or "")
        for match in BG_IMAGE_REGEX.finditer(style_val):
            _register(match.group(2), "tabloide pagina", bonus=20)

    # 4. Tags <img>
    for img in soup.find_all("img"):
        alt_hint = (str(img.get("alt") or "") + " " + str(img.get("title") or "")).strip()
        for attr in ("src", "data-src", "data-lazy-src", "data-original"):
            val = img.get(attr)
            if val:
                _register(str(val), alt_hint)

        srcset = img.get("srcset")
        if srcset:
            parts = [p.strip().split(" ")[0] for p in str(srcset).split(",") if p.strip()]
            if parts:
                _register(parts[-1], alt_hint)

    ranked = sorted(((score, url) for url, score in candidates.items()), key=lambda x: x[0], reverse=True)
    return ranked, subpages[:4]


def _discover_flyer_urls(store_cfg: Dict[str, Any], session: requests.Session) -> List[str]:
    """Descobre URLs de PDFs/imagens de encartes atuais para a loja."""
    city_keywords = list(store_cfg.get("city_keywords", []))
    all_candidates: Dict[str, int] = {}
    visited_pages: Set[str] = set()

    for url in store_cfg.get("offers_urls", []):
        if url in visited_pages:
            continue
        visited_pages.add(url)

        html = _fetch_html_requests(session, url)
        ranked, subpages = ([], [])
        if html:
            ranked, subpages = _extract_candidates_from_html(html, url, city_keywords, session)

        # Se Requests não encontrou candidatos relevantes nem subpáginas, renderiza JS com Playwright
        if not ranked and not subpages:
            rendered = _fetch_html_playwright(url)
            if rendered:
                ranked, subpages = _extract_candidates_from_html(rendered, url, city_keywords, session)

        for score, asset_url in ranked:
            if score > all_candidates.get(asset_url, -1):
                all_candidates[asset_url] = score

        # Segue subpáginas relevantes (ex: /tabloides/79 no Rancho Bom)
        for sub_url in subpages[:3]:
            if sub_url in visited_pages:
                continue
            visited_pages.add(sub_url)
            sub_html = _fetch_html_requests(session, sub_url)
            if not sub_html:
                sub_html = _fetch_html_playwright(sub_url)
            if not sub_html:
                continue
            sub_ranked, _ = _extract_candidates_from_html(sub_html, sub_url, city_keywords, session)
            for score, asset_url in sub_ranked:
                if score > all_candidates.get(asset_url, -1):
                    all_candidates[asset_url] = score

        if len(all_candidates) >= MAX_FLYER_FILES_PER_STORE * 2:
            break

    ordered = sorted(all_candidates.items(), key=lambda x: x[1], reverse=True)
    return [url for url, _ in ordered]


def discover_flyer_urls(store_key: str) -> List[str]:
    """Helper público para testar a descoberta de encartes de uma loja."""
    session = _http_session()
    return _discover_flyer_urls(STORES[store_key], session)


def _download_flyers_in_memory(
    urls: List[str],
    session: requests.Session,
    limit: int,
) -> List[Tuple[str, bytes, str]]:
    """Baixa até `limit` arquivos de encarte em memória filtrando ícones pequenos."""
    downloaded: List[Tuple[str, bytes, str]] = []

    for url in urls:
        if len(downloaded) >= limit:
            break
        resp = _safe_get(session, url)
        if not resp or resp.status_code != 200:
            continue

        content = resp.content
        if not content or len(content) > MAX_FLYER_FILE_BYTES:
            continue

        ct = resp.headers.get("Content-Type", "").split(";")[0].strip().lower()
        mime = ct if ct in ("application/pdf", "image/jpeg", "image/png", "image/webp") else _guess_mime_from_url(url)
        if not mime:
            continue

        # Descarta imagens pequenas (banners de rodapé, selos, ícones)
        if mime.startswith("image/") and len(content) < MIN_FLYER_IMAGE_BYTES:
            continue

        downloaded.append((url, content, mime))

    return downloaded


def _build_gemini_prompt(store_name: str) -> str:
    today_iso = datetime.now().strftime("%Y-%m-%d")
    current_year = datetime.now().year
    return (
        f"Você é um especialista em leitura de encartes de supermercados brasileiros ({store_name}).\n"
        "Extraia TODOS os produtos em oferta visíveis neste arquivo de encarte.\n\n"
        "Retorne EXCLUSIVAMENTE um JSON válido contendo uma lista (array) de objetos com exatamente as chaves:\n"
        '- "name": string — Nome limpo e padronizado em português (ex.: "Banana Caturra", "Leite Integral Tirol 1L", "Arroz Branco 5kg").\n'
        '- "category": string — Deve ser EXATAMENTE uma destas 6 opções: "Hortifrúti", "Açougue", "Laticínios", "Mercearia", "Bebidas", "Limpeza".\n'
        '- "price": number — Preço promocional como número decimal com ponto (ex.: 5.99).\n'
        '- "unit": string — Unidade correspondente ao preço (ex.: "kg", "L", "un", "500g", "5kg", "12un", "250ml", "2L").\n'
        f'- "promo_valid_until": string no formato "YYYY-MM-DD" se visível no encarte (hoje é {today_iso}, ano {current_year}), ou null.\n\n'
        "Regras: não invente preços; ignore itens sem preço legível; se não houver ofertas visíveis, retorne []."
    )


def _parse_gemini_json(raw_text: str) -> List[Dict[str, Any]]:
    text = str(raw_text or "").strip()
    text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```$", "", text).strip()

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        start = text.find("[")
        end = text.rfind("]")
        if start >= 0 and end > start:
            parsed = json.loads(text[start : end + 1])
        else:
            raise

    if isinstance(parsed, list):
        return parsed
    if isinstance(parsed, dict):
        for key in ("items", "ofertas", "products"):
            if isinstance(parsed.get(key), list):
                return parsed[key]
    return []


def _extract_items_with_gemini(
    client: genai.Client,
    store_name: str,
    file_bytes: bytes,
    mime_type: str,
) -> List[Dict[str, Any]]:
    prompt = _build_gemini_prompt(store_name)
    response = client.models.generate_content(
        model=GEMINI_MODEL,
        contents=[
            types.Part.from_bytes(data=file_bytes, mime_type=mime_type),
            prompt,
        ],
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            temperature=0.1,
        ),
    )

    raw_text = getattr(response, "text", "") or ""
    if not raw_text.strip():
        return []

    raw_items = _parse_gemini_json(raw_text)
    cleaned: List[Dict[str, Any]] = []
    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        name = str(entry.get("name") or "").strip()
        price = parse_brl_price(entry.get("price"))
        if len(name) < 2 or price is None or price <= 0:
            continue

        unit = str(entry.get("unit") or "un").strip() or "un"
        category = normalize_category(entry.get("category"))
        valid_until = normalize_promo_date(entry.get("promo_valid_until"))

        cleaned.append(
            {
                "name": name,
                "category": category,
                "price": price,
                "unit": unit,
                "is_promo": True,
                "promo_valid_until": valid_until,
                "source": "Encarte",
            }
        )
    return cleaned


def scrape_flyer_store(store_key: str, dry_run: bool = False) -> List[Dict[str, Any]]:
    """Descobre encartes de uma loja (Komprão, Cooper, Rancho Bom) e extrai ofertas com Gemini."""
    store_cfg = STORES[store_key]
    store_name = store_cfg["name"]

    logger.info("[%s] Buscando encartes atuais...", store_name)
    session = _http_session()
    candidate_urls = _discover_flyer_urls(store_cfg, session)
    logger.info("[%s] %d candidatos de encarte encontrados.", store_name, len(candidate_urls))

    if not candidate_urls:
        logger.warning("[%s] Nenhum arquivo de encarte (PDF/imagem) encontrado hoje.", store_name)
        return []

    flyers = _download_flyers_in_memory(
        candidate_urls,
        session=session,
        limit=MAX_FLYER_FILES_PER_STORE,
    )
    logger.info("[%s] %d arquivo(s) de encarte baixado(s) em memória.", store_name, len(flyers))

    if not flyers:
        return []

    gemini_api_key = (
        (os.getenv("GEMINI_API_KEY") or "")
        .replace("\r", "")
        .replace("\n", "")
        .strip()
        .strip('"')
        .strip("'")
        .strip()
    )
    if not _is_valid_gemini_key(gemini_api_key):
        if dry_run:
            logger.warning(
                "[%s] GEMINI_API_KEY ausente/placeholder em modo --dry-run; pulando chamada ao Gemini. Encartes descobertos:",
                store_name,
            )
            for url, file_bytes, mime_type in flyers:
                logger.info("  -> %s (%s, %.1f KB)", url, mime_type, len(file_bytes) / 1024.0)
            return []
        raise RuntimeError(
            f"[{store_name}] GEMINI_API_KEY não configurada no ambiente; impossível ler encartes com IA."
        )

    gemini_client = genai.Client(api_key=gemini_api_key)
    all_items: Dict[str, Dict[str, Any]] = {}

    for url, file_bytes, mime_type in flyers:
        logger.info(
            "[%s] Enviando encarte (%s, %.1f KB) ao Gemini %s: %s",
            store_name,
            mime_type,
            len(file_bytes) / 1024.0,
            GEMINI_MODEL,
            url,
        )
        try:
            extracted = _extract_items_with_gemini(
                client=gemini_client,
                store_name=store_name,
                file_bytes=file_bytes,
                mime_type=mime_type,
            )
            logger.info("[%s] Gemini extraiu %d ofertas de %s", store_name, len(extracted), url)
            for item in extracted:
                norm = normalize_name(item["name"])
                if norm not in all_items or item["price"] < all_items[norm]["price"]:
                    all_items[norm] = item
        except Exception as exc:
            logger.warning("[%s] Falha ao processar encarte %s com Gemini: %s", store_name, url, exc)

    items_list = list(all_items.values())
    logger.info("[%s] Total final de ofertas únicas extraídas: %d", store_name, len(items_list))
    return items_list
