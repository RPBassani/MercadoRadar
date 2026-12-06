/* =========================================================
   MercadoRadar — Camada de Serviço de Dados (db.js)
   Supabase PostgreSQL + Cache/Fallback em localStorage
   ========================================================= */
(function (global) {
  'use strict';

  const STORAGE_KEYS = {
    CACHE: 'mercadoradar_cache_v2',
    LEGACY_PRODUCTS: 'mercadoradar_products_v1',
    LEGACY_LIST: 'mercadoradar_list_v1'
  };

  /* =========================================================
     Utilitários de Normalização e Unidades
     ========================================================= */
  function normalizeName(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Converte unidades comuns de supermercado brasileiro para unidade base
   * padronizada (kg, L ou un) e calcula o preço por unidade base.
   * Exemplos:
   *   500g  -> kg (preço / 0.5)
   *   5kg   -> kg (preço / 5)
   *   250ml -> L  (preço / 0.25)
   *   2L    -> L  (preço / 2)
   *   12un  -> un (preço / 12)
   */
  function calculateBaseUnitPrice(price, unit) {
    const numericPrice = Number(price) || 0;
    const raw = String(unit || 'un')
      .trim()
      .toLowerCase()
      .replace(',', '.');

    let factor = 1;
    let baseUnit = 'un';

    if (raw === 'kg' || raw === '1kg' || raw === '1 kg') {
      factor = 1;
      baseUnit = 'kg';
    } else if (raw === 'l' || raw === '1l' || raw === '1 l' || raw === 'lt') {
      factor = 1;
      baseUnit = 'L';
    } else if (raw === 'un' || raw === '1un' || raw === '1 un' || raw === 'unidade') {
      factor = 1;
      baseUnit = 'un';
    } else if (raw === 'dz' || raw === 'duzia' || raw === 'dúzia') {
      factor = 12;
      baseUnit = 'un';
    } else {
      const kgMatch = raw.match(/^(\d+(?:\.\d+)?)\s*kg$/);
      const gMatch = raw.match(/^(\d+(?:\.\d+)?)\s*(?:g|gr|gramas?)$/);
      const lMatch = raw.match(/^(\d+(?:\.\d+)?)\s*(?:l|lt|litros?)$/);
      const mlMatch = raw.match(/^(\d+(?:\.\d+)?)\s*ml$/);
      const unMatch = raw.match(/^(\d+(?:\.\d+)?)\s*(?:un|und|unid|rolos?|ovos?|pct|pacotes?)$/);

      if (kgMatch) {
        factor = parseFloat(kgMatch[1]) || 1;
        baseUnit = 'kg';
      } else if (gMatch) {
        factor = (parseFloat(gMatch[1]) || 1000) / 1000;
        baseUnit = 'kg';
      } else if (lMatch) {
        factor = parseFloat(lMatch[1]) || 1;
        baseUnit = 'L';
      } else if (mlMatch) {
        factor = (parseFloat(mlMatch[1]) || 1000) / 1000;
        baseUnit = 'L';
      } else if (unMatch) {
        factor = parseFloat(unMatch[1]) || 1;
        baseUnit = 'un';
      } else {
        factor = 1;
        baseUnit = 'un';
      }
    }

    const basePrice = factor > 0 ? Number((numericPrice / factor).toFixed(2)) : Number(numericPrice.toFixed(2));
    return {
      base_unit: baseUnit,
      base_unit_price: basePrice,
      baseUnit: baseUnit,
      baseUnitPrice: basePrice
    };
  }

  /* =========================================================
     Paleta de Cores Dinâmica para Mercados
     ========================================================= */
  function deriveStorePalette(hexColor) {
    const fallback = {
      color: '#475569',
      bgLight: '#F1F5F9',
      textColor: '#334155'
    };

    const hex = String(hexColor || '').trim();
    const match = hex.match(/^#([0-9a-f]{6})$/i);
    if (!match) return fallback;

    const num = parseInt(match[1], 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;

    // Tom claro suave para fundo do badge e tom mais escuro para leitura nítida
    const bgLight = 'rgba(' + r + ', ' + g + ', ' + b + ', 0.12)';
    const darkR = Math.max(0, Math.round(r * 0.78));
    const darkG = Math.max(0, Math.round(g * 0.78));
    const darkB = Math.max(0, Math.round(b * 0.78));
    const textColor = 'rgb(' + darkR + ', ' + darkG + ', ' + darkB + ')';

    return {
      color: hex,
      bgLight: bgLight,
      textColor: textColor
    };
  }

  function normalizeStoreRecord(raw) {
    const palette = raw.bgLight && raw.textColor
      ? { color: raw.color || '#475569', bgLight: raw.bgLight, textColor: raw.textColor }
      : deriveStorePalette(raw.color);

    const shortName = raw.shortName ||
      String(raw.name || 'MK')
        .split(/\s+/)
        .map((w) => w[0])
        .join('')
        .toUpperCase()
        .slice(0, 2);

    return {
      id: String(raw.id),
      rawId: raw.id,
      name: raw.name,
      shortName: shortName,
      color: palette.color,
      bgLight: palette.bgLight,
      textColor: palette.textColor,
      city: raw.city || raw.region || ''
    };
  }

  /* =========================================================
     Datas Relativas em pt-BR e Alerta (> 7 dias)
     ========================================================= */
  function formatRelativeDate(createdAt, fallbackLabel) {
    if (!createdAt) {
      const lbl = fallbackLabel || 'Hoje';
      const staleFromLabel = /há\s+(\d+)\s+dias?/i.exec(lbl);
      const days = staleFromLabel ? parseInt(staleFromLabel[1], 10) : 0;
      return {
        label: lbl,
        daysOld: days,
        isStale: days > 7
      };
    }

    const date = new Date(createdAt);
    if (Number.isNaN(date.getTime())) {
      return {
        label: fallbackLabel || String(createdAt),
        daysOld: 0,
        isStale: false
      };
    }

    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMinutes = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);

    // Diferença em dias corridos (meia-noite local)
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const calendarDays = Math.max(0, Math.round((startOfToday - startOfDate) / 86400000));
    const exactDays = diffMs / 86400000;

    let label = 'Hoje';
    if (diffMinutes < 5) {
      label = 'Agora';
    } else if (calendarDays === 0) {
      label = diffHours < 1 ? 'Há ' + diffMinutes + ' min' : 'Hoje';
    } else if (calendarDays === 1) {
      label = 'Há 1 dia';
    } else if (calendarDays < 30) {
      label = 'Há ' + calendarDays + ' dias';
    } else {
      const months = Math.floor(calendarDays / 30);
      label = months === 1 ? 'Há 1 mês' : 'Há ' + months + ' meses';
    }

    return {
      label: label,
      daysOld: calendarDays,
      isStale: exactDays > 7
    };
  }

  function formatShortDateBR(dateStr) {
    if (!dateStr) return '';
    const match = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      return match[3] + '/' + match[2];
    }
    const parsed = new Date(dateStr);
    if (Number.isNaN(parsed.getTime())) return '';
    const d = String(parsed.getDate()).padStart(2, '0');
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    return d + '/' + m;
  }

  /* =========================================================
     Normalização de Estruturas (Local e Cloud)
     ========================================================= */
  function normalizeOfferRecord(raw) {
    const price = Number(raw.price) || 0;
    const unit = raw.unit || 'un';
    const computed = calculateBaseUnitPrice(price, unit);

    const baseUnit = raw.base_unit || raw.baseUnit || computed.baseUnit;
    const baseUnitPrice =
      raw.base_unit_price !== undefined && raw.base_unit_price !== null
        ? Number(raw.base_unit_price)
        : raw.baseUnitPrice !== undefined && raw.baseUnitPrice !== null
          ? Number(raw.baseUnitPrice)
          : computed.baseUnitPrice;

    const createdAt = raw.created_at || raw.createdAt || null;
    const rel = formatRelativeDate(createdAt, raw.updatedAt);

    return {
      id: raw.id ? String(raw.id) : null,
      storeId: String(raw.market_id !== undefined ? raw.market_id : raw.storeId),
      rawMarketId: raw.market_id !== undefined ? raw.market_id : raw.storeId,
      price: Number(price.toFixed(2)),
      unit: unit,
      baseUnit: baseUnit,
      baseUnitPrice: Number(baseUnitPrice.toFixed(2)),
      isPromo: Boolean(raw.is_promo !== undefined ? raw.is_promo : raw.isPromo),
      promoValidUntil: raw.promo_valid_until || raw.promoValidUntil || null,
      source: raw.source || 'Site',
      createdAt: createdAt,
      updatedAt: rel.label,
      isStale: rel.isStale
    };
  }

  function buildMockFallbackSnapshot() {
    const DATA = global.MERCADO_RADAR_DATA;
    const stores = DATA.STORES.map(normalizeStoreRecord);

    // Tenta migrar dados legados da Etapa 1 se existirem
    let rawProducts = DATA.INITIAL_PRODUCTS;
    let rawList = [];

    try {
      const legacyProducts = localStorage.getItem(STORAGE_KEYS.LEGACY_PRODUCTS);
      if (legacyProducts) {
        const parsed = JSON.parse(legacyProducts);
        if (Array.isArray(parsed) && parsed.length > 0) {
          rawProducts = parsed;
        }
      }
      const legacyList = localStorage.getItem(STORAGE_KEYS.LEGACY_LIST);
      if (legacyList) {
        const parsedList = JSON.parse(legacyList);
        if (Array.isArray(parsedList)) {
          rawList = parsedList;
        }
      }
    } catch (_) {
      // Usa mock padrão
    }

    const products = rawProducts.map((p) => ({
      id: String(p.id),
      rawId: p.id,
      name: p.name,
      normalizedName: p.normalizedName || normalizeName(p.name),
      category: p.category,
      defaultUnit: p.defaultUnit || p.default_unit || 'un',
      offers: (p.offers || []).map(normalizeOfferRecord)
    }));

    const validIds = new Set(products.map((p) => p.id));
    const shoppingList = rawList
      .filter((item) => item && validIds.has(String(item.productId)) && Number(item.qty || item.quantity) > 0)
      .map((item) => ({
        id: item.id || null,
        productId: String(item.productId),
        qty: Number(item.qty || item.quantity || 1),
        checked: Boolean(item.checked)
      }));

    return {
      mode: 'local',
      needsSeed: false,
      stores: stores,
      products: products,
      shoppingList: shoppingList,
      cachedAt: new Date().toISOString()
    };
  }

  /* =========================================================
     Cache Instantâneo em localStorage
     ========================================================= */
  function saveLocalSnapshot(snapshot) {
    try {
      const payload = {
        stores: snapshot.stores || [],
        products: snapshot.products || [],
        shoppingList: snapshot.shoppingList || [],
        cachedAt: new Date().toISOString()
      };
      localStorage.setItem(STORAGE_KEYS.CACHE, JSON.stringify(payload));
    } catch (_) {
      // Silencioso caso storage esteja bloqueado/cheio
    }
  }

  function getInstantLocalSnapshot() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.CACHE);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.stores) && parsed.stores.length > 0 && Array.isArray(parsed.products)) {
          // Recalcula datas relativas no momento da leitura
          const products = parsed.products.map((p) => ({
            ...p,
            id: String(p.id),
            offers: (p.offers || []).map(normalizeOfferRecord)
          }));
          return {
            mode: 'local',
            needsSeed: false,
            stores: parsed.stores.map(normalizeStoreRecord),
            products: products,
            shoppingList: Array.isArray(parsed.shoppingList) ? parsed.shoppingList : [],
            cachedAt: parsed.cachedAt || null
          };
        }
      }
    } catch (_) {
      // Cai no fallback de mock
    }

    return buildMockFallbackSnapshot();
  }

  /* =========================================================
     Integração com Supabase
     ========================================================= */
  let currentMode = 'local';

  function getClient() {
    return global.supabaseClient || null;
  }

  function isCloudConfigured() {
    return Boolean(getClient());
  }

  function getMode() {
    return currentMode;
  }

  function assembleCloudState(marketsRows, productsRows, latestPricesRows, listRows) {
    const DATA = global.MERCADO_RADAR_DATA;

    const stores = (marketsRows && marketsRows.length > 0)
      ? marketsRows.map(normalizeStoreRecord)
      : DATA.STORES.map(normalizeStoreRecord);

    const pricesByProduct = new Map();
    (latestPricesRows || []).forEach((row) => {
      const pid = String(row.product_id);
      if (!pricesByProduct.has(pid)) {
        pricesByProduct.set(pid, []);
      }
      pricesByProduct.get(pid).push(normalizeOfferRecord(row));
    });

    const products = (productsRows || []).map((p) => {
      const pid = String(p.id);
      return {
        id: pid,
        rawId: p.id,
        name: p.name,
        normalizedName: p.normalized_name || normalizeName(p.name),
        category: p.category,
        defaultUnit: p.default_unit || 'un',
        offers: pricesByProduct.get(pid) || []
      };
    });

    const validProductIds = new Set(products.map((p) => p.id));
    const shoppingList = (listRows || [])
      .filter((row) => row && validProductIds.has(String(row.product_id)) && Number(row.quantity) > 0)
      .map((row) => ({
        id: row.id || null,
        productId: String(row.product_id),
        rawProductId: row.product_id,
        qty: Number(row.quantity) || 1,
        checked: Boolean(row.checked),
        updatedAt: row.updated_at || null
      }));

    return {
      mode: 'cloud',
      needsSeed: products.length === 0,
      stores: stores,
      products: products,
      shoppingList: shoppingList,
      cachedAt: new Date().toISOString()
    };
  }

  async function loadAllData() {
    const client = getClient();

    if (!client || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      currentMode = 'local';
      const localSnap = getInstantLocalSnapshot();
      localSnap.mode = 'local';
      return localSnap;
    }

    try {
      const [marketsRes, productsRes, pricesRes, listRes] = await Promise.all([
        client.from('mr_markets').select('id, name, color, city').order('name', { ascending: true }),
        client.from('mr_products').select('id, name, normalized_name, category, default_unit').order('name', { ascending: true }),
        client.from('mr_latest_prices').select('*'),
        client.from('mr_shopping_list').select('id, product_id, quantity, checked, updated_at')
      ]);

      const firstError = marketsRes.error || productsRes.error || pricesRes.error || listRes.error;
      if (firstError) {
        throw firstError;
      }

      currentMode = 'cloud';
      const cloudState = assembleCloudState(
        marketsRes.data || [],
        productsRes.data || [],
        pricesRes.data || [],
        listRes.data || []
      );

      // Só sobrescreve o cache local se já houver produtos na nuvem (ou preserva snapshot útil)
      if (!cloudState.needsSeed) {
        saveLocalSnapshot(cloudState);
      }

      return cloudState;
    } catch (err) {
      console.warn('[MercadoRadar] Falha ao conectar ao Supabase, usando Modo Local:', err);
      currentMode = 'local';
      const fallback = getInstantLocalSnapshot();
      fallback.mode = 'local';
      fallback.fallbackError = err && err.message ? err.message : 'Sem conexão com a nuvem';
      return fallback;
    }
  }

  /* =========================================================
     Seed Helper (Popular com dados iniciais em 1 clique)
     ========================================================= */
  async function seedDemoData() {
    const client = getClient();
    if (!client) {
      throw new Error('Supabase não configurado.');
    }

    const DATA = global.MERCADO_RADAR_DATA;

    // 1. Garantir mercados em mr_markets
    const { data: existingMarkets, error: fetchMarketsErr } = await client
      .from('mr_markets')
      .select('id, name, color, city');
    if (fetchMarketsErr) throw fetchMarketsErr;

    const marketIdByMockId = new Map();
    const existingByNorm = new Map(
      (existingMarkets || []).map((m) => [normalizeName(m.name), m])
    );

    const missingMarkets = [];
    DATA.STORES.forEach((store) => {
      const match = existingByNorm.get(normalizeName(store.name));
      if (match) {
        marketIdByMockId.set(store.id, match.id);
      } else {
        missingMarkets.push({
          mockId: store.id,
          row: {
            name: store.name,
            color: store.color,
            city: store.city || store.region || 'SC'
          }
        });
      }
    });

    if (missingMarkets.length > 0) {
      const { data: insertedMarkets, error: insMarketsErr } = await client
        .from('mr_markets')
        .insert(missingMarkets.map((m) => m.row))
        .select('id, name');
      if (insMarketsErr) throw insMarketsErr;

      (insertedMarkets || []).forEach((m) => {
        const mockStore = DATA.STORES.find(
          (s) => normalizeName(s.name) === normalizeName(m.name)
        );
        if (mockStore) {
          marketIdByMockId.set(mockStore.id, m.id);
        }
      });
    }

    // 2. Inserir produtos em mr_products
    const { data: existingProducts, error: fetchProdErr } = await client
      .from('mr_products')
      .select('id, name, normalized_name');
    if (fetchProdErr) throw fetchProdErr;

    const existingProdByNorm = new Map(
      (existingProducts || []).map((p) => [p.normalized_name || normalizeName(p.name), p])
    );

    const productIdByMockId = new Map();
    const productsToInsert = [];

    DATA.INITIAL_PRODUCTS.forEach((p) => {
      const norm = normalizeName(p.name);
      const found = existingProdByNorm.get(norm);
      if (found) {
        productIdByMockId.set(p.id, found.id);
      } else {
        productsToInsert.push({
          mockId: p.id,
          row: {
            name: p.name,
            normalized_name: norm,
            category: p.category,
            default_unit: p.defaultUnit
          }
        });
      }
    });

    if (productsToInsert.length > 0) {
      const { data: insertedProds, error: insProdErr } = await client
        .from('mr_products')
        .insert(productsToInsert.map((item) => item.row))
        .select('id, name, normalized_name');
      if (insProdErr) throw insProdErr;

      (insertedProds || []).forEach((prod) => {
        const norm = prod.normalized_name || normalizeName(prod.name);
        const match = DATA.INITIAL_PRODUCTS.find((p) => normalizeName(p.name) === norm);
        if (match) {
          productIdByMockId.set(match.id, prod.id);
        }
      });
    }

    // 3. Inserir preços em mr_prices
    const pricesToInsert = [];
    DATA.INITIAL_PRODUCTS.forEach((p) => {
      const dbProductId = productIdByMockId.get(p.id);
      if (!dbProductId) return;

      (p.offers || []).forEach((offer) => {
        const dbMarketId = marketIdByMockId.get(offer.storeId);
        if (!dbMarketId) return;

        const base = calculateBaseUnitPrice(offer.price, offer.unit);
        pricesToInsert.push({
          product_id: dbProductId,
          market_id: dbMarketId,
          price: Number(offer.price.toFixed(2)),
          unit: offer.unit,
          base_unit: base.base_unit,
          base_unit_price: base.base_unit_price,
          is_promo: Boolean(offer.isPromo),
          promo_valid_until: offer.isPromo ? (offer.promoValidUntil || null) : null,
          source: offer.source || 'Encarte',
          created_at: offer.createdAt || new Date().toISOString()
        });
      });
    });

    if (pricesToInsert.length > 0) {
      const { error: insPricesErr } = await client
        .from('mr_prices')
        .insert(pricesToInsert);
      if (insPricesErr) throw insPricesErr;
    }

    return loadAllData();
  }

  /* =========================================================
     Quick Add Price (+): Preserva histórico em mr_prices
     ========================================================= */
  async function addPrice(payload, currentState) {
    const {
      productId,
      productName,
      category,
      marketId,
      price,
      unit,
      isPromo,
      promoValidUntil
    } = payload;

    const cleanName = String(productName || '').trim();
    const normName = normalizeName(cleanName);
    const base = calculateBaseUnitPrice(price, unit);
    const nowIso = new Date().toISOString();
    const validUntil = isPromo && promoValidUntil ? promoValidUntil : null;

    const storeObj = (currentState.stores || []).find((s) => String(s.id) === String(marketId));
    const rawMarketId = storeObj && storeObj.rawId !== undefined ? storeObj.rawId : marketId;

    const client = getClient();
    const useCloud = Boolean(client && currentMode === 'cloud' && navigator.onLine !== false);

    if (useCloud) {
      let targetProduct = null;

      if (productId && productId !== '__new__') {
        targetProduct = (currentState.products || []).find((p) => String(p.id) === String(productId)) || null;
      }

      if (!targetProduct && normName) {
        // Verifica primeiro no estado atual
        targetProduct = (currentState.products || []).find(
          (p) => (p.normalizedName || normalizeName(p.name)) === normName
        ) || null;
      }

      if (!targetProduct) {
        // Verifica no Supabase por normalized_name antes de criar
        const { data: existingProd } = await client
          .from('mr_products')
          .select('id, name, normalized_name, category, default_unit')
          .eq('normalized_name', normName)
          .maybeSingle();

        if (existingProd) {
          targetProduct = {
            id: String(existingProd.id),
            rawId: existingProd.id,
            name: existingProd.name,
            normalizedName: existingProd.normalized_name,
            category: existingProd.category,
            defaultUnit: existingProd.default_unit || unit,
            offers: []
          };
        } else {
          const { data: createdProd, error: createProdErr } = await client
            .from('mr_products')
            .insert({
              name: cleanName,
              normalized_name: normName,
              category: category,
              default_unit: unit
            })
            .select('id, name, normalized_name, category, default_unit')
            .single();

          if (createProdErr) throw createProdErr;

          targetProduct = {
            id: String(createdProd.id),
            rawId: createdProd.id,
            name: createdProd.name,
            normalizedName: createdProd.normalized_name,
            category: createdProd.category,
            defaultUnit: createdProd.default_unit || unit,
            offers: []
          };
        }
      }

      // Insere nova linha em mr_prices (preserva histórico sem sobrescrever!)
      const { data: insertedPrice, error: insertPriceErr } = await client
        .from('mr_prices')
        .insert({
          product_id: targetProduct.rawId !== undefined ? targetProduct.rawId : targetProduct.id,
          market_id: rawMarketId,
          price: Number(Number(price).toFixed(2)),
          unit: unit,
          base_unit: base.base_unit,
          base_unit_price: base.base_unit_price,
          is_promo: Boolean(isPromo),
          promo_valid_until: validUntil,
          source: 'Manual'
        })
        .select('*')
        .single();

      if (insertPriceErr) throw insertPriceErr;

      const normalizedOffer = normalizeOfferRecord({
        ...insertedPrice,
        created_at: insertedPrice.created_at || nowIso
      });

      return {
        syncedToCloud: true,
        product: targetProduct,
        offer: normalizedOffer
      };
    }

    // Modo Local
    let targetProduct = null;
    if (productId && productId !== '__new__') {
      targetProduct = (currentState.products || []).find((p) => String(p.id) === String(productId)) || null;
    }
    if (!targetProduct && normName) {
      targetProduct = (currentState.products || []).find(
        (p) => (p.normalizedName || normalizeName(p.name)) === normName
      ) || null;
    }
    if (!targetProduct) {
      const slug = (normName.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'produto') + '-' + Date.now().toString(36).slice(-4);
      targetProduct = {
        id: slug,
        rawId: slug,
        name: cleanName,
        normalizedName: normName,
        category: category,
        defaultUnit: unit,
        offers: []
      };
    }

    const localOffer = normalizeOfferRecord({
      id: 'local-' + Date.now().toString(36),
      market_id: rawMarketId,
      price: Number(Number(price).toFixed(2)),
      unit: unit,
      base_unit: base.base_unit,
      base_unit_price: base.base_unit_price,
      is_promo: Boolean(isPromo),
      promo_valid_until: validUntil,
      source: 'Manual',
      created_at: nowIso
    });

    return {
      syncedToCloud: false,
      product: targetProduct,
      offer: localOffer
    };
  }

  /* =========================================================
     Importação em Lote de Ofertas do Encarte (IA)
     ========================================================= */
  async function batchImportFlyerOffers(payload, currentState) {
    const marketId = payload.marketId;
    const rawItems = Array.isArray(payload.items) ? payload.items : [];

    const validItems = rawItems
      .map((item) => ({
        name: String(item.name || '').trim(),
        normalizedName: normalizeName(item.name),
        category: item.category || 'Mercearia',
        price: Number(Number(item.price).toFixed(2)),
        unit: String(item.unit || 'un').trim() || 'un',
        promoValidUntil: item.promo_valid_until || item.promoValidUntil || null
      }))
      .filter((item) => item.name.length >= 2 && Number.isFinite(item.price) && item.price > 0);

    if (validItems.length === 0) {
      throw new Error('Nenhum item válido selecionado para salvar.');
    }

    const storeObj = (currentState.stores || []).find(
      (s) => String(s.id) === String(marketId)
    );
    const rawMarketId =
      storeObj && storeObj.rawId !== undefined ? storeObj.rawId : marketId;

    const client = getClient();
    const useCloud = Boolean(client && currentMode === 'cloud' && navigator.onLine !== false);

    if (useCloud) {
      // 1. Busca produtos existentes para casar por normalized_name
      const { data: existingProducts, error: fetchErr } = await client
        .from('mr_products')
        .select('id, name, normalized_name');
      if (fetchErr) throw fetchErr;

      const productIdByNorm = new Map();
      (existingProducts || []).forEach((p) => {
        const key = p.normalized_name || normalizeName(p.name);
        if (key) productIdByNorm.set(key, p.id);
      });

      // 2. Insere novos produtos em lote (deduplicados por normalized_name)
      const newProductsMap = new Map();
      validItems.forEach((item) => {
        if (!productIdByNorm.has(item.normalizedName) && !newProductsMap.has(item.normalizedName)) {
          newProductsMap.set(item.normalizedName, {
            name: item.name,
            normalized_name: item.normalizedName,
            category: item.category,
            default_unit: item.unit
          });
        }
      });

      const newProductRows = Array.from(newProductsMap.values());
      if (newProductRows.length > 0) {
        const { data: insertedProducts, error: insProdErr } = await client
          .from('mr_products')
          .insert(newProductRows)
          .select('id, name, normalized_name');
        if (insProdErr) throw insProdErr;

        (insertedProducts || []).forEach((p) => {
          const key = p.normalized_name || normalizeName(p.name);
          if (key) productIdByNorm.set(key, p.id);
        });
      }

      // 3. Insere todos os preços em lote em mr_prices (is_promo: true, source: 'Encarte')
      const priceRows = [];
      validItems.forEach((item) => {
        const dbProductId = productIdByNorm.get(item.normalizedName);
        if (!dbProductId) return;

        const base = calculateBaseUnitPrice(item.price, item.unit);
        priceRows.push({
          product_id: dbProductId,
          market_id: rawMarketId,
          price: item.price,
          unit: item.unit,
          base_unit: base.base_unit,
          base_unit_price: base.base_unit_price,
          is_promo: true,
          promo_valid_until: item.promoValidUntil,
          source: 'Encarte'
        });
      });

      if (priceRows.length === 0) {
        throw new Error('Não foi possível vincular os produtos ao banco de dados.');
      }

      const { error: insPricesErr } = await client
        .from('mr_prices')
        .insert(priceRows);
      if (insPricesErr) throw insPricesErr;

      // 4. Recarrega snapshot atualizado da nuvem e atualiza cache local
      const snapshot = await loadAllData();
      return {
        syncedToCloud: true,
        count: priceRows.length,
        snapshot: snapshot
      };
    }

    // Modo Local: atualiza produtos em memória e salva no localStorage
    const nowIso = new Date().toISOString();
    const updatedProducts = (currentState.products || []).map((p) => ({
      ...p,
      offers: [...(p.offers || [])]
    }));

    validItems.forEach((item, idx) => {
      let target = updatedProducts.find(
        (p) => (p.normalizedName || normalizeName(p.name)) === item.normalizedName
      );

      if (!target) {
        const slug =
          (item.normalizedName.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'produto') +
          '-' +
          Date.now().toString(36).slice(-4) +
          idx;
        target = {
          id: slug,
          rawId: slug,
          name: item.name,
          normalizedName: item.normalizedName,
          category: item.category,
          defaultUnit: item.unit,
          offers: []
        };
        updatedProducts.unshift(target);
      }

      const base = calculateBaseUnitPrice(item.price, item.unit);
      const localOffer = normalizeOfferRecord({
        id: 'flyer-local-' + Date.now().toString(36) + '-' + idx,
        market_id: rawMarketId,
        price: item.price,
        unit: item.unit,
        base_unit: base.base_unit,
        base_unit_price: base.base_unit_price,
        is_promo: true,
        promo_valid_until: item.promoValidUntil,
        source: 'Encarte',
        created_at: nowIso
      });

      const existingIdx = target.offers.findIndex(
        (o) => String(o.storeId) === String(localOffer.storeId)
      );
      if (existingIdx >= 0) {
        target.offers[existingIdx] = localOffer;
      } else {
        target.offers.push(localOffer);
      }
    });

    const localSnapshot = {
      mode: 'local',
      needsSeed: false,
      stores: currentState.stores || [],
      products: updatedProducts,
      shoppingList: currentState.shoppingList || [],
      cachedAt: nowIso
    };
    saveLocalSnapshot(localSnapshot);

    return {
      syncedToCloud: false,
      count: validItems.length,
      snapshot: localSnapshot
    };
  }

  /* =========================================================
     Sincronização da Minha Lista (mr_shopping_list)
     ========================================================= */
  async function syncShoppingListUpsert(item, productObj) {
    const client = getClient();
    if (!client || currentMode !== 'cloud' || navigator.onLine === false) {
      return { synced: false };
    }

    const rawProductId = productObj && productObj.rawId !== undefined
      ? productObj.rawId
      : (item.rawProductId !== undefined ? item.rawProductId : item.productId);

    const payload = {
      product_id: rawProductId,
      quantity: Number(item.qty) || 1,
      checked: Boolean(item.checked),
      updated_at: new Date().toISOString()
    };

    try {
      if (item.id) {
        const { data, error } = await client
          .from('mr_shopping_list')
          .upsert({ id: item.id, ...payload })
          .select('id')
          .single();
        if (error) throw error;
        return { synced: true, id: data ? data.id : item.id };
      }

      // Tenta upsert por product_id (caso haja UNIQUE constraint em product_id)
      const { data: upserted, error: upsertErr } = await client
        .from('mr_shopping_list')
        .upsert(payload, { onConflict: 'product_id' })
        .select('id')
        .single();

      if (!upsertErr) {
        return { synced: true, id: upserted ? upserted.id : null };
      }

      // Fallback caso mr_shopping_list não tenha constraint UNIQUE em product_id
      const { data: existing } = await client
        .from('mr_shopping_list')
        .select('id')
        .eq('product_id', rawProductId)
        .maybeSingle();

      if (existing && existing.id) {
        const { error: updErr } = await client
          .from('mr_shopping_list')
          .update(payload)
          .eq('id', existing.id);
        if (updErr) throw updErr;
        return { synced: true, id: existing.id };
      }

      const { data: inserted, error: insErr } = await client
        .from('mr_shopping_list')
        .insert(payload)
        .select('id')
        .single();
      if (insErr) throw insErr;
      return { synced: true, id: inserted ? inserted.id : null };
    } catch (err) {
      console.warn('[MercadoRadar] Erro ao sincronizar item da lista:', err);
      return { synced: false, error: err };
    }
  }

  async function syncShoppingListDelete(productIds, productsList) {
    const client = getClient();
    if (!client || currentMode !== 'cloud' || navigator.onLine === false) {
      return { synced: false };
    }

    const ids = Array.isArray(productIds) ? productIds : [productIds];
    if (ids.length === 0) return { synced: true };

    const rawIds = ids.map((pid) => {
      const prod = (productsList || []).find((p) => String(p.id) === String(pid));
      return prod && prod.rawId !== undefined ? prod.rawId : pid;
    });

    try {
      const query = client.from('mr_shopping_list').delete();
      const { error } = rawIds.length === 1
        ? await query.eq('product_id', rawIds[0])
        : await query.in('product_id', rawIds);

      if (error) throw error;
      return { synced: true };
    } catch (err) {
      console.warn('[MercadoRadar] Erro ao remover item da lista na nuvem:', err);
      return { synced: false, error: err };
    }
  }

  global.MercadoRadarDB = {
    normalizeName: normalizeName,
    calculateBaseUnitPrice: calculateBaseUnitPrice,
    deriveStorePalette: deriveStorePalette,
    formatRelativeDate: formatRelativeDate,
    formatShortDateBR: formatShortDateBR,
    isCloudConfigured: isCloudConfigured,
    getMode: getMode,
    getInstantLocalSnapshot: getInstantLocalSnapshot,
    saveLocalSnapshot: saveLocalSnapshot,
    loadAllData: loadAllData,
    seedDemoData: seedDemoData,
    addPrice: addPrice,
    batchImportFlyerOffers: batchImportFlyerOffers,
    syncShoppingListUpsert: syncShoppingListUpsert,
    syncShoppingListDelete: syncShoppingListDelete
  };
})(window);
