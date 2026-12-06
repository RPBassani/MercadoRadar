"""Funções de normalização de nomes, categorias, preços e unidades (alinhadas ao frontend)."""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Optional, Tuple

from config import VALID_CATEGORIES


def normalize_name(name: str) -> str:
    """Normaliza nome de produto: minúsculas, sem acentos e espaços extras removidos."""
    text = str(name or "").strip()
    decomposed = unicodedata.normalize("NFD", text)
    without_accents = "".join(
        ch for ch in decomposed if unicodedata.category(ch) != "Mn"
    )
    collapsed = re.sub(r"\s+", " ", without_accents).strip().lower()
    return collapsed


def normalize_category(raw_category: Optional[str], fallback: str = "Mercearia") -> str:
    """Garante que a categoria pertença a uma das 6 categorias oficiais do MercadoRadar."""
    if raw_category in VALID_CATEGORIES:
        return str(raw_category)

    clean = normalize_name(raw_category or "")
    if not clean:
        return fallback if fallback in VALID_CATEGORIES else "Mercearia"

    # Limpeza verificada antes para evitar falso positivo em aromas (ex: "Flor de Maçã", "Primavera", "Avelã")
    if any(k in clean for k in ("limpeza", "higiene", "detergente", "sabao", "amaciante", "papel higienico", "toalha de papel", "desinfetante", "alvejante", "agua sanitaria", "lava roupas", "limpador", "multiuso", "esponja", "shampoo", "sabonete", "creme dental", "fralda")):
        return "Limpeza"
    if any(k in clean for k in ("bebida", "suco", "refrigerante", "cerveja", "agua", "vinho", "espumante", "energetico", "cha ", "coca-cola", "pepsi", "guarana", "whisky", "vodka")):
        return "Bebidas"
    if any(k in clean for k in ("acougue", "carne", "frango", "peixe", "bovin", "suin", "linguica", "coxinha da asa", "picanha", "alcatra", "patinho", "file de peito", "salsicha", "bacon", "presunto")) or re.search(r"\baves?\b", clean):
        return "Açougue"
    if any(k in clean for k in ("laticin", "frio", "leite", "queijo", "manteiga", "margarina", "iogurte", "ovo", "requeijao", "nata", "creme de leite", "mussarela")):
        return "Laticínios"
    if any(k in clean for k in ("horti", "fruta", "verdura", "legume", "banana", "tomate", "batata", "cebola", "alface", "laranja", "maca", "uva", "mamao", "melancia")):
        return "Hortifrúti"
    if any(k in clean for k in ("mercearia", "arroz", "feijao", "cafe", "azeite", "acucar", "macarrao", "oleo", "farinha", "biscoito", "chocolate", "molho")):
        return "Mercearia"

    return fallback if fallback in VALID_CATEGORIES else "Mercearia"


def infer_category_from_name(name: str, fallback: str = "Mercearia") -> str:
    """Infere a categoria do produto pelo nome quando a página não informa categoria."""
    inferred = normalize_category(name, fallback="")
    if inferred in VALID_CATEGORIES and inferred != "":
        # Se a inferência retornou Mercearia apenas por fallback vazio, preserva fallback informado
        norm_name = normalize_name(name)
        if inferred == "Mercearia" and not any(
            k in norm_name for k in ("arroz", "feijao", "cafe", "azeite", "acucar", "macarrao", "oleo", "farinha", "biscoito", "chocolate", "molho")
        ):
            return fallback if fallback in VALID_CATEGORIES else "Mercearia"
        return inferred
    return fallback if fallback in VALID_CATEGORIES else "Mercearia"


def parse_brl_price(raw_value: Any) -> Optional[float]:
    """Converte strings de preço brasileiro (ex: 'R$ 24,90', '1.250,00') ou números para float."""
    if raw_value is None:
        return None
    if isinstance(raw_value, (int, float)):
        val = float(raw_value)
        return round(val, 2) if 0 < val < 100_000 else None

    cleaned = re.sub(r"[^\d.,]", "", str(raw_value))
    if not cleaned:
        return None

    if "," in cleaned and "." in cleaned:
        # Formato pt-BR com separador de milhar: 1.250,90 -> 1250.90
        if cleaned.rfind(",") > cleaned.rfind("."):
            cleaned = cleaned.replace(".", "").replace(",", ".")
        else:
            cleaned = cleaned.replace(",", "")
    elif "," in cleaned:
        cleaned = cleaned.replace(",", ".")

    try:
        val = float(cleaned)
    except ValueError:
        return None

    return round(val, 2) if 0 < val < 100_000 else None


def extract_unit_from_text(text: str, default_unit: str = "un") -> str:
    """Infere a unidade de embalagem/venda a partir do título do produto."""
    raw = str(text or "")

    patterns = [
        # Peso em kg (ex: 5kg, 1,6kg, 2.5 kg)
        (r"(\d+(?:[.,]\d+)?)\s*kg\b", lambda m: f"{m.group(1).replace('.', ',')}kg"),
        # Peso em gramas (ex: 500g, 300gr)
        (r"(\d+(?:[.,]\d+)?)\s*(?:g|gr)\b", lambda m: f"{m.group(1).replace('.', ',')}g"),
        # Volume em litros (ex: 2L, 1,5L, 1 litro)
        (r"(\d+(?:[.,]\d+)?)\s*(?:l|lt|litros?)\b", lambda m: "L" if m.group(1) in ("1", "1,0", "1.0") else f"{m.group(1).replace('.', ',')}L"),
        # Volume em ml (ex: 500ml, 250 ml)
        (r"(\d+(?:[.,]\d+)?)\s*ml\b", lambda m: f"{m.group(1).replace('.', ',')}ml"),
        # Embalagens com múltiplas unidades (ex: 12 rolos, 12 un, c/ 12, pack 6)
        (r"(?:c/|com|pack|pct|caixa)\s*(\d+)\s*(?:un|und|unid|rolos|ovos)?\b", lambda m: f"{m.group(1)}un"),
        (r"(\d+)\s*(?:un|und|unid|rolos|ovos)\b", lambda m: f"{m.group(1)}un"),
    ]

    for pattern, formatter in patterns:
        match = re.search(pattern, raw, flags=re.IGNORECASE)
        if match:
            unit = formatter(match)
            if unit == "1kg":
                return "kg"
            if unit == "1un":
                return "un"
            return unit

    if re.search(r"\b(?:kg|quilo|kilo)\b", raw, flags=re.IGNORECASE):
        return "kg"
    if re.search(r"\b(?:duzia|dúzia|dz)\b", raw, flags=re.IGNORECASE):
        return "12un"

    return default_unit or "un"


def calculate_base_unit_price(price: float, unit: str) -> Tuple[str, float]:
    """Converte unidades brasileiras em unidade base padronizada (kg, L ou un).

    Exemplos:
        500g  -> ('kg', price / 0.5)
        5kg   -> ('kg', price / 5)
        250ml -> ('L',  price / 0.25)
        2L    -> ('L',  price / 2)
        12un  -> ('un', price / 12)
        pack 6 -> ('un', price / 6)
    """
    numeric_price = float(price or 0.0)
    raw = str(unit or "un").strip().lower().replace(",", ".")

    factor = 1.0
    base_unit = "un"

    if raw in ("kg", "1kg", "1 kg"):
        factor, base_unit = 1.0, "kg"
    elif raw in ("l", "1l", "1 l", "lt", "litro"):
        factor, base_unit = 1.0, "L"
    elif raw in ("un", "1un", "1 un", "unidade"):
        factor, base_unit = 1.0, "un"
    elif raw in ("dz", "duzia", "dúzia"):
        factor, base_unit = 12.0, "un"
    else:
        kg_match = re.match(r"^(\d+(?:\.\d+)?)\s*kg$", raw)
        g_match = re.match(r"^(\d+(?:\.\d+)?)\s*(?:g|gr|gramas?)$", raw)
        l_match = re.match(r"^(\d+(?:\.\d+)?)\s*(?:l|lt|litros?)$", raw)
        ml_match = re.match(r"^(\d+(?:\.\d+)?)\s*ml$", raw)
        un_match = re.match(
            r"^(\d+(?:\.\d+)?)\s*(?:un|und|unid|rolos?|ovos?|pct|pacotes?|pack)$",
            raw,
        )
        pack_prefix_match = re.match(r"^(?:pack|pct|c/|com)\s*(\d+(?:\.\d+)?)$", raw)

        if kg_match:
            factor = float(kg_match.group(1)) or 1.0
            base_unit = "kg"
        elif g_match:
            factor = (float(g_match.group(1)) or 1000.0) / 1000.0
            base_unit = "kg"
        elif l_match:
            factor = float(l_match.group(1)) or 1.0
            base_unit = "L"
        elif ml_match:
            factor = (float(ml_match.group(1)) or 1000.0) / 1000.0
            base_unit = "L"
        elif un_match:
            factor = float(un_match.group(1)) or 1.0
            base_unit = "un"
        elif pack_prefix_match:
            factor = float(pack_prefix_match.group(1)) or 1.0
            base_unit = "un"
        else:
            factor, base_unit = 1.0, "un"

    base_price = round(numeric_price / factor, 2) if factor > 0 else round(numeric_price, 2)
    return base_unit, base_price


def normalize_promo_date(raw_date: Optional[str]) -> Optional[str]:
    """Valida data no formato YYYY-MM-DD ou converte DD/MM/YYYY."""
    if not raw_date:
        return None
    text = str(raw_date).strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}$", text):
        return text
    br_match = re.match(r"^(\d{2})/(\d{2})/(\d{4})$", text)
    if br_match:
        return f"{br_match.group(3)}-{br_match.group(2)}-{br_match.group(1)}"
    return None
