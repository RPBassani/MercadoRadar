"""Configurações globais do pipeline de coleta do MercadoRadar (Jaraguá do Sul - SC)."""

from __future__ import annotations

import os
from typing import Any, Dict, List, Tuple

CITY_TARGET = "Jaraguá do Sul"
STATE_TARGET = "SC"

VALID_CATEGORIES: Tuple[str, ...] = (
    "Hortifrúti",
    "Açougue",
    "Laticínios",
    "Mercearia",
    "Bebidas",
    "Limpeza",
)

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

REQUEST_TIMEOUT_SEC = 25
PLAYWRIGHT_TIMEOUT_MS = 35000
MIN_DELAY_SEC = 1.2
MAX_DELAY_SEC = 2.8

GEMINI_MODEL = "gemini-3.5-flash-lite"
MAX_FLYER_FILES_PER_STORE = int(
    (os.getenv("MAX_FLYER_FILES_PER_STORE") or "3").strip().strip('"').strip("'") or "3"
)
MIN_FLYER_IMAGE_BYTES = 25_000  # Ignora ícones/logos pequenos (< 25 KB)
MAX_FLYER_FILE_BYTES = 18 * 1024 * 1024  # Limite seguro para envio em memória ao Gemini

# Definição dos 5 supermercados regionais para Jaraguá do Sul (SC)
STORES: Dict[str, Dict[str, Any]] = {
    "cooper": {
        "id": "cooper",
        "name": "Cooper",
        "aliases": ["Cooper", "Cooper Supermercados", "Cooper Jaraguá do Sul"],
        "color": "#0284C7",
        "city": CITY_TARGET,
        "scraper_type": "flyer",
        "source": "Encarte",
        "offers_urls": [
            "https://www.cooper.coop.br/ofertas",
            "https://coopermix.com.br/ofertas",
        ],
        "city_keywords": ["jaragua", "jaraguá", "barra", "vila nova", "agua verde", "super", "atacarejo"],
    },
    "komprao": {
        "id": "komprao",
        "name": "Komprão",
        "aliases": ["Komprão", "Komprao", "Komprão Koch Atacadista"],
        "color": "#EA580C",
        "city": CITY_TARGET,
        "scraper_type": "flyer",
        "source": "Encarte",
        "offers_urls": [
            "https://komprao.com.br/ofertas/jaragua-do-sul/",
            "https://komprao.com.br/ofertas/",
        ],
        "city_keywords": ["jaragua", "jaraguá", "norte", "sc"],
    },
    "angeloni": {
        "id": "angeloni",
        "name": "Angeloni",
        "aliases": ["Angeloni", "Supermercados Angeloni"],
        "color": "#1E3A8A",
        "city": CITY_TARGET,
        "scraper_type": "ecommerce",
        "source": "Site",
        "base_url": "https://super.angeloni.com.br",
        "deals_urls": [
            "https://super.angeloni.com.br/",
        ],
        "search_url_template": "https://super.angeloni.com.br/{query_path}?_q={query_path}&map=ft",
    },
    "rancho_bom": {
        "id": "rancho_bom",
        "name": "Rancho Bom",
        "aliases": ["Rancho Bom", "Rancho Bom Supermercados", "rancho-bom"],
        "color": "#15803D",
        "city": CITY_TARGET,
        "scraper_type": "flyer",
        "source": "Encarte",
        "offers_urls": [
            "https://www.ranchobom.com.br/tabloides-lista",
            "https://www.ranchobom.com.br/",
        ],
        "city_keywords": ["jaragua", "jaraguá", "schroeder", "guaramirim", "tabloide"],
    },
    "condor": {
        "id": "condor",
        "name": "Condor",
        "aliases": ["Condor", "Supermercados Condor", "Condor Super Center"],
        "color": "#DC2626",
        "city": CITY_TARGET,
        "scraper_type": "ecommerce",
        "source": "Site",
        "base_url": "https://www.condor.com.br",
        "deals_urls": [
            "https://www.condor.com.br/promocoes",
            "https://www.condor.com.br/categorias/selecao-de-ofertas",
        ],
        "search_url_template": "https://www.condor.com.br/busca/{query_path}",
    },
}

# ~20 itens essenciais monitorados na busca de e-commerce
TRACKED_ITEMS: List[Dict[str, str]] = [
    {"query": "banana caturra", "category": "Hortifrúti", "default_unit": "kg"},
    {"query": "tomate italiano", "category": "Hortifrúti", "default_unit": "kg"},
    {"query": "batata monalisa", "category": "Hortifrúti", "default_unit": "kg"},
    {"query": "cebola", "category": "Hortifrúti", "default_unit": "kg"},
    {"query": "peito de frango", "category": "Açougue", "default_unit": "kg"},
    {"query": "patinho bovino", "category": "Açougue", "default_unit": "kg"},
    {"query": "linguiça toscana", "category": "Açougue", "default_unit": "kg"},
    {"query": "leite integral", "category": "Laticínios", "default_unit": "L"},
    {"query": "queijo mussarela", "category": "Laticínios", "default_unit": "300g"},
    {"query": "ovos brancos", "category": "Laticínios", "default_unit": "12un"},
    {"query": "manteiga com sal", "category": "Laticínios", "default_unit": "200g"},
    {"query": "arroz 5kg", "category": "Mercearia", "default_unit": "5kg"},
    {"query": "feijão preto", "category": "Mercearia", "default_unit": "kg"},
    {"query": "azeite de oliva", "category": "Mercearia", "default_unit": "500ml"},
    {"query": "café", "category": "Mercearia", "default_unit": "500g"},
    {"query": "açúcar refinado", "category": "Mercearia", "default_unit": "kg"},
    {"query": "refrigerante cola 2l", "category": "Bebidas", "default_unit": "2L"},
    {"query": "suco de laranja integral", "category": "Bebidas", "default_unit": "L"},
    {"query": "detergente", "category": "Limpeza", "default_unit": "500ml"},
    {"query": "sabão em pó", "category": "Limpeza", "default_unit": "1,6kg"},
    {"query": "papel higiênico 12 rolos", "category": "Limpeza", "default_unit": "12un"},
]
