/* =========================================================
   MercadoRadar — Lógica da Aplicação (Stage 2: Supabase + Cache)
   ========================================================= */
(function () {
  'use strict';

  const DATA = window.MERCADO_RADAR_DATA;
  const DB = window.MercadoRadarDB;
  const FlyerReader = window.MercadoRadarFlyerReader;
  const CATEGORIES = DATA.CATEGORIES;

  /* =========================================================
     Estado da Aplicação
     ========================================================= */
  const state = {
    mode: 'local', // 'cloud' | 'local'
    needsSeed: false,
    isRefreshing: false,
    activeTab: 'compare',
    stores: [],
    products: [],
    shoppingList: [], // [{ id, productId, rawProductId, qty, checked }]
    compare: {
      search: '',
      category: 'Todos'
    },
    deals: {
      storeId: 'all',
      category: 'Todas',
      sortBy: 'savings' // 'savings' | 'price'
    },
    flyer: {
      step: 'upload', // 'upload' | 'loading' | 'review'
      marketId: null,
      defaultValidUntil: '',
      files: [],
      extractedItems: [],
      isSaving: false
    },
    activeProductModalId: null
  };

  /* =========================================================
     Formatadores e Utilitários
     ========================================================= */
  const brlFormatter = new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  });

  function formatBRL(value) {
    return brlFormatter.format(Number(value) || 0);
  }

  function formatPercent(value) {
    return Number(value || 0).toFixed(1).replace('.', ',') + '%';
  }

  function normalizeText(str) {
    return DB.normalizeName(str);
  }

  function escapeHTML(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getStoreById(storeId) {
    const idStr = String(storeId);
    const found = state.stores.find((s) => String(s.id) === idStr);
    if (found) return found;
    return {
      id: idStr,
      name: 'Mercado',
      shortName: 'MK',
      color: '#475569',
      bgLight: '#F1F5F9',
      textColor: '#334155'
    };
  }

  function getCategoryObj(categoryId) {
    return CATEGORIES.find((c) => c.id === categoryId) || {
      id: categoryId,
      label: categoryId,
      icon: '🏷️'
    };
  }

  function renderStoreBadge(storeId) {
    const store = getStoreById(storeId);
    return (
      '<span class="store-badge" style="background:' + store.bgLight + ';color:' + store.textColor + ';">' +
        '<span class="store-badge-dot" style="background:' + store.color + ';"></span>' +
        escapeHTML(store.name) +
      '</span>'
    );
  }

  /**
   * Ordena ofertas sempre por baseUnitPrice crescente (comparação justa por kg/L/un).
   */
  function getSortedOffers(product) {
    return [...(product.offers || [])].sort((a, b) => {
      if (a.baseUnitPrice !== b.baseUnitPrice) {
        return a.baseUnitPrice - b.baseUnitPrice;
      }
      if (a.price !== b.price) {
        return a.price - b.price;
      }
      return Number(b.isPromo) - Number(a.isPromo);
    });
  }

  function shouldShowBasePrice(offer) {
    const u = String(offer.unit || '').trim().toLowerCase();
    const b = String(offer.baseUnit || '').trim().toLowerCase();
    return u !== b;
  }

  function getOfferFreshness(offer) {
    return DB.formatRelativeDate(offer.createdAt, offer.updatedAt);
  }

  function calculateDealMetrics(product, offer) {
    const otherOffers = (product.offers || []).filter(
      (o) => String(o.storeId) !== String(offer.storeId)
    );
    if (otherOffers.length === 0) {
      return {
        avgOtherPrice: null,
        savingsAbs: 0,
        savingsPct: 0
      };
    }

    const avgOtherBase =
      otherOffers.reduce((acc, o) => acc + o.baseUnitPrice, 0) / otherOffers.length;
    const sameUnit = otherOffers.every((o) => o.unit === offer.unit);
    const avgOtherPrice = sameUnit
      ? otherOffers.reduce((acc, o) => acc + o.price, 0) / otherOffers.length
      : avgOtherBase * (offer.price / (offer.baseUnitPrice || 1));

    const savingsAbs = Math.max(0, avgOtherPrice - offer.price);
    const savingsPct = avgOtherPrice > 0 ? (savingsAbs / avgOtherPrice) * 100 : 0;

    return {
      avgOtherPrice: Number(avgOtherPrice.toFixed(2)),
      savingsAbs: Number(savingsAbs.toFixed(2)),
      savingsPct: Number(savingsPct.toFixed(1))
    };
  }

  function persistLocalCache() {
    DB.saveLocalSnapshot({
      stores: state.stores,
      products: state.products,
      shoppingList: state.shoppingList
    });
  }

  /* =========================================================
     Toast Notifications
     ========================================================= */
  function showToast(message) {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML =
      '<span class="toast-dot"></span><span>' + escapeHTML(message) + '</span>';
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px)';
      toast.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
      setTimeout(() => toast.remove(), 220);
    }, 2500);
  }

  /* =========================================================
     Status de Conexão (Nuvem vs Modo Local) & Seed Banner
     ========================================================= */
  function updateConnectionStatusUI() {
    const pill = document.getElementById('connection-status-pill');
    const label = document.getElementById('connection-status-label');
    const seedBanner = document.getElementById('seed-banner');

    if (pill && label) {
      const isCloud = state.mode === 'cloud';
      pill.classList.toggle('status-cloud', isCloud);
      pill.classList.toggle('status-local', !isCloud);
      label.textContent = isCloud ? 'Nuvem' : 'Modo Local';
      pill.title = isCloud
        ? 'Conectado ao Supabase (nuvem)'
        : 'Usando cache local / dados simulados';
    }

    if (seedBanner) {
      const showSeed = state.mode === 'cloud' && state.needsSeed;
      seedBanner.classList.toggle('hidden', !showSeed);
    }
  }

  function applySnapshot(snapshot) {
    state.mode = snapshot.mode || 'local';
    state.needsSeed = Boolean(snapshot.needsSeed);
    state.stores = snapshot.stores || [];
    state.products = snapshot.products || [];
    state.shoppingList = snapshot.shoppingList || [];

    // Garante que o filtro de mercado nas Ofertas continue válido
    if (
      state.deals.storeId !== 'all' &&
      !state.stores.some((s) => String(s.id) === String(state.deals.storeId))
    ) {
      state.deals.storeId = 'all';
    }

    renderAll();

    // Atualiza modal de produto caso esteja aberto durante um refresh
    if (state.activeProductModalId) {
      const stillExists = state.products.some(
        (p) => String(p.id) === String(state.activeProductModalId)
      );
      if (stillExists) {
        openProductModal(state.activeProductModalId);
      } else {
        closeModal('product-modal');
      }
    }
  }

  async function refreshData(options) {
    const opts = options || {};
    if (state.isRefreshing) return;

    state.isRefreshing = true;
    const refreshBtn = document.getElementById('btn-refresh-data');
    if (refreshBtn) {
      refreshBtn.classList.add('is-loading');
      refreshBtn.disabled = true;
    }

    try {
      const snapshot = await DB.loadAllData();
      applySnapshot(snapshot);

      if (!opts.silent) {
        if (snapshot.mode === 'cloud') {
          showToast('Preços atualizados da nuvem');
        } else if (DB.isCloudConfigured()) {
          showToast('Sem conexão — exibindo dados salvos localmente');
        } else {
          showToast('Modo Local ativo (configure supabase-config.js para nuvem)');
        }
      }
    } finally {
      state.isRefreshing = false;
      if (refreshBtn) {
        refreshBtn.classList.remove('is-loading');
        refreshBtn.disabled = false;
      }
    }
  }

  async function handleSeedDemoClick() {
    const btn = document.getElementById('btn-seed-demo');
    if (!btn || btn.disabled) return;

    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Populando banco...';

    try {
      const freshState = await DB.seedDemoData();
      applySnapshot(freshState);
      showToast('Dados iniciais inseridos no Supabase!');
    } catch (err) {
      console.error('[MercadoRadar] Erro ao popular dados:', err);
      showToast('Erro ao popular dados: ' + (err && err.message ? err.message : 'verifique permissões RLS'));
      btn.disabled = false;
      btn.textContent = originalText;
    }
  }

  /* =========================================================
     Manipulação da Lista de Compras (Optimistic UI + Cloud Sync)
     ========================================================= */
  function getListItem(productId) {
    const pid = String(productId);
    return state.shoppingList.find((item) => String(item.productId) === pid);
  }

  function findProductById(productId) {
    const pid = String(productId);
    return state.products.find((p) => String(p.id) === pid);
  }

  function syncItemUpsertInBackground(item, product) {
    if (state.mode !== 'cloud') return;
    DB.syncShoppingListUpsert(item, product).then((res) => {
      if (res && res.synced && res.id && !item.id) {
        item.id = res.id;
        persistLocalCache();
      }
    });
  }

  function addToList(productId, qtyDelta) {
    const delta = qtyDelta || 1;
    const product = findProductById(productId);
    if (!product) return;

    let item = getListItem(productId);
    if (item) {
      item.qty += delta;
      item.checked = false;
      showToast(product.name + ' (' + item.qty + 'x) na sua lista');
    } else {
      item = {
        id: null,
        productId: String(product.id),
        rawProductId: product.rawId !== undefined ? product.rawId : product.id,
        qty: delta,
        checked: false
      };
      state.shoppingList.push(item);
      showToast(product.name + ' adicionado à lista');
    }

    persistLocalCache();
    updateListBadge();
    renderActiveViewsAfterListChange();
    syncItemUpsertInBackground(item, product);
  }

  function updateItemQty(productId, delta) {
    const item = getListItem(productId);
    if (!item) return;
    const nextQty = item.qty + delta;
    if (nextQty < 1) return;

    item.qty = nextQty;
    persistLocalCache();
    updateListBadge();
    renderShoppingList();

    const product = findProductById(productId);
    syncItemUpsertInBackground(item, product);
  }

  function toggleItemChecked(productId) {
    const item = getListItem(productId);
    if (!item) return;

    item.checked = !item.checked;
    persistLocalCache();
    renderShoppingList();

    const product = findProductById(productId);
    syncItemUpsertInBackground(item, product);
  }

  function removeItemFromList(productId) {
    const pid = String(productId);
    const product = findProductById(pid);
    state.shoppingList = state.shoppingList.filter(
      (item) => String(item.productId) !== pid
    );

    persistLocalCache();
    updateListBadge();
    renderActiveViewsAfterListChange();

    if (state.mode === 'cloud') {
      DB.syncShoppingListDelete([pid], state.products);
    }

    if (product) {
      showToast(product.name + ' removido da lista');
    }
  }

  function clearCheckedItems() {
    const toRemove = state.shoppingList
      .filter((item) => item.checked)
      .map((item) => String(item.productId));

    if (toRemove.length === 0) return;

    const removeSet = new Set(toRemove);
    state.shoppingList = state.shoppingList.filter(
      (item) => !removeSet.has(String(item.productId))
    );

    persistLocalCache();
    updateListBadge();
    renderActiveViewsAfterListChange();

    if (state.mode === 'cloud') {
      DB.syncShoppingListDelete(toRemove, state.products);
    }

    showToast(
      toRemove.length === 1
        ? '1 item marcado removido'
        : toRemove.length + ' itens marcados removidos'
    );
  }

  function clearEntireList() {
    if (state.shoppingList.length === 0) return;
    const allIds = state.shoppingList.map((item) => String(item.productId));
    state.shoppingList = [];

    persistLocalCache();
    updateListBadge();
    renderActiveViewsAfterListChange();

    if (state.mode === 'cloud') {
      DB.syncShoppingListDelete(allIds, state.products);
    }

    showToast('Lista de compras limpa');
  }

  function loadSampleList() {
    const productsWithOffers = state.products.filter(
      (p) => p.offers && p.offers.length > 0
    );
    if (productsWithOffers.length === 0) {
      showToast('Adicione produtos primeiro para montar uma lista');
      return;
    }

    const newItems = [];
    DATA.SAMPLE_LIST_IDS.forEach((entry) => {
      // Tenta casar pelo ID direto ou pelo nome normalizado (para IDs reais do Supabase)
      const mockProd = DATA.INITIAL_PRODUCTS.find((mp) => mp.id === entry.productId);
      const targetNorm = mockProd ? normalizeText(mockProd.name) : '';

      const match =
        productsWithOffers.find((p) => String(p.id) === String(entry.productId)) ||
        (targetNorm
          ? productsWithOffers.find(
              (p) => (p.normalizedName || normalizeText(p.name)) === targetNorm
            )
          : null);

      if (match) {
        newItems.push({
          id: null,
          productId: String(match.id),
          rawProductId: match.rawId !== undefined ? match.rawId : match.id,
          qty: entry.qty,
          checked: false
        });
      }
    });

    // Fallback caso o banco tenha outros produtos cadastrados
    if (newItems.length === 0) {
      productsWithOffers.slice(0, 5).forEach((p) => {
        newItems.push({
          id: null,
          productId: String(p.id),
          rawProductId: p.rawId !== undefined ? p.rawId : p.id,
          qty: 1,
          checked: false
        });
      });
    }

    state.shoppingList = newItems;
    persistLocalCache();
    updateListBadge();
    renderActiveViewsAfterListChange();

    newItems.forEach((item) => {
      const prod = findProductById(item.productId);
      syncItemUpsertInBackground(item, prod);
    });

    showToast('Lista de exemplo carregada!');
  }

  function updateListBadge() {
    const badge = document.getElementById('nav-list-badge');
    if (!badge) return;
    const totalQty = state.shoppingList.reduce((acc, item) => acc + item.qty, 0);
    badge.textContent = totalQty > 99 ? '99+' : String(totalQty);
    badge.classList.toggle('hidden', totalQty === 0);
  }

  function renderActiveViewsAfterListChange() {
    renderDealsTab();
    renderShoppingList();
    if (state.activeProductModalId) {
      updateProductModalFooterButton(state.activeProductModalId);
    }
  }

  /* =========================================================
     Navegação entre Abas
     ========================================================= */
  function switchTab(tabName) {
    state.activeTab = tabName;

    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const isActive = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });

    const views = {
      compare: document.getElementById('view-compare'),
      deals: document.getElementById('view-deals'),
      list: document.getElementById('view-list')
    };

    Object.keys(views).forEach((key) => {
      const el = views[key];
      if (!el) return;
      const active = key === tabName;
      el.classList.toggle('active', active);
      el.hidden = !active;
    });

    window.scrollTo(0, 0);
  }

  /* =========================================================
     ABA 1: COMPARAR
     ========================================================= */
  function renderCompareCategoryChips() {
    const container = document.getElementById('compare-category-chips');
    if (!container) return;

    const allChips = [{ id: 'Todos', label: 'Todos', icon: '✨' }].concat(CATEGORIES);
    container.innerHTML = allChips
      .map((cat) => {
        const active = state.compare.category === cat.id;
        return (
          '<button type="button" class="chip' +
            (active ? ' active' : '') +
            '" data-compare-cat="' +
            escapeHTML(cat.id) +
          '">' +
            '<span>' + cat.icon + '</span>' +
            '<span>' + escapeHTML(cat.label) + '</span>' +
          '</button>'
        );
      })
      .join('');
  }

  function renderCompareTab() {
    renderCompareCategoryChips();

    const listEl = document.getElementById('compare-product-list');
    const countEl = document.getElementById('compare-results-count');
    const clearBtn = document.getElementById('btn-clear-search');
    if (!listEl || !countEl) return;

    const query = normalizeText(state.compare.search);
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', query.length === 0);
    }

    const filtered = state.products.filter((product) => {
      if (!product.offers || product.offers.length === 0) return false;
      const matchesCat =
        state.compare.category === 'Todos' ||
        product.category === state.compare.category;
      if (!matchesCat) return false;
      if (!query) return true;
      return (
        normalizeText(product.name).includes(query) ||
        normalizeText(product.category).includes(query)
      );
    });

    countEl.textContent =
      filtered.length === 1
        ? '1 produto encontrado'
        : filtered.length + ' produtos encontrados';

    if (filtered.length === 0) {
      const hasFilters = Boolean(query || state.compare.category !== 'Todos');
      listEl.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-icon">🔍</div>' +
          '<h3 class="empty-title">Nenhum produto encontrado</h3>' +
          '<p class="empty-text">' +
            (hasFilters
              ? 'Não encontramos "' + escapeHTML(state.compare.search || state.compare.category) + '". Você pode cadastrar um preço agora mesmo.'
              : 'Cadastre um preço ou use o botão acima para popular com os dados iniciais.') +
          '</p>' +
          '<div class="empty-actions">' +
            '<button type="button" class="btn-primary-full" id="btn-empty-add-product">+ Cadastrar preço</button>' +
            (hasFilters
              ? '<button type="button" class="btn-ghost" id="btn-empty-reset-filters">Limpar filtros</button>'
              : '') +
          '</div>' +
        '</div>';
      return;
    }

    // Agrupar produtos por categoria na ordem padrão
    const groupsMap = new Map();
    CATEGORIES.forEach((c) => groupsMap.set(c.id, []));

    filtered.forEach((product) => {
      if (!groupsMap.has(product.category)) {
        groupsMap.set(product.category, []);
      }
      groupsMap.get(product.category).push(product);
    });

    const htmlParts = [];
    groupsMap.forEach((items, categoryId) => {
      if (items.length === 0) return;
      const catObj = getCategoryObj(categoryId);

      const cardsHtml = items
        .map((product) => {
          const sorted = getSortedOffers(product);
          const best = sorted[0];
          const showBase = shouldShowBasePrice(best);
          const storeCountLabel =
            sorted.length === 1 ? '1 mercado' : sorted.length + ' mercados';

          return (
            '<button type="button" class="product-card" data-open-product="' + escapeHTML(product.id) + '">' +
              '<div class="product-card-main">' +
                '<div class="product-card-top">' +
                  '<span class="product-cat-tag">' + escapeHTML(product.category) + '</span>' +
                  (best.isPromo ? '<span class="badge-promo">🔥 Oferta</span>' : '') +
                '</div>' +
                '<h3 class="product-name">' + escapeHTML(product.name) + '</h3>' +
                '<div class="product-card-store-row">' +
                  renderStoreBadge(best.storeId) +
                  '<span class="product-stores-count">' + storeCountLabel + '</span>' +
                '</div>' +
              '</div>' +
              '<div class="product-card-price-col">' +
                '<span class="price-kicker">Menor preço</span>' +
                '<span class="price-value">' + formatBRL(best.price) + '</span>' +
                '<span class="price-unit">/' + escapeHTML(best.unit) + '</span>' +
                (showBase
                  ? '<span class="price-base-note">(' + formatBRL(best.baseUnitPrice) + '/' + escapeHTML(best.baseUnit) + ')</span>'
                  : '') +
              '</div>' +
            '</button>'
          );
        })
        .join('');

      htmlParts.push(
        '<div class="category-group">' +
          '<div class="category-group-header">' +
            '<h2 class="category-group-title"><span>' + catObj.icon + '</span> ' + escapeHTML(catObj.label) + '</h2>' +
            '<span class="category-group-count">' + items.length + (items.length === 1 ? ' item' : ' itens') + '</span>' +
          '</div>' +
          cardsHtml +
        '</div>'
      );
    });

    listEl.innerHTML = htmlParts.join('');
  }

  /* =========================================================
     ABA 2: RADAR DE OFERTAS
     ========================================================= */
  function renderDealsFilters() {
    const storeChipsEl = document.getElementById('deals-store-chips');
    const catChipsEl = document.getElementById('deals-category-chips');

    if (storeChipsEl) {
      const storeButtons = [
        '<button type="button" class="chip' +
          (state.deals.storeId === 'all' ? ' active' : '') +
          '" data-deals-store="all">Todos</button>'
      ].concat(
        state.stores.map((store) => {
          const active = String(state.deals.storeId) === String(store.id);
          return (
            '<button type="button" class="chip' +
              (active ? ' active' : '') +
              '" data-deals-store="' +
              escapeHTML(store.id) +
            '">' +
              '<span class="chip-store-dot" style="background:' + store.color + ';"></span>' +
              '<span>' + escapeHTML(store.name) + '</span>' +
            '</button>'
          );
        })
      );
      storeChipsEl.innerHTML = storeButtons.join('');
    }

    if (catChipsEl) {
      const allCats = [{ id: 'Todas', label: 'Todas', icon: '✨' }].concat(CATEGORIES);
      catChipsEl.innerHTML = allCats
        .map((cat) => {
          const active = state.deals.category === cat.id;
          return (
            '<button type="button" class="chip' +
              (active ? ' active' : '') +
              '" data-deals-cat="' +
              escapeHTML(cat.id) +
            '">' +
              '<span>' + cat.icon + '</span>' +
              '<span>' + escapeHTML(cat.label) + '</span>' +
            '</button>'
          );
        })
        .join('');
    }

    document.querySelectorAll('[data-sort]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.sort === state.deals.sortBy);
    });
  }

  function renderDealsTab() {
    renderDealsFilters();

    const feedEl = document.getElementById('deals-feed');
    const totalPillEl = document.getElementById('deals-total-pill');
    const showingEl = document.getElementById('deals-showing-count');
    if (!feedEl) return;

    const allDeals = [];
    state.products.forEach((product) => {
      (product.offers || []).forEach((offer) => {
        if (!offer.isPromo) return;
        const metrics = calculateDealMetrics(product, offer);
        allDeals.push({
          product: product,
          offer: offer,
          avgOtherPrice: metrics.avgOtherPrice,
          savingsAbs: metrics.savingsAbs,
          savingsPct: metrics.savingsPct
        });
      });
    });

    if (totalPillEl) {
      totalPillEl.textContent =
        allDeals.length === 1 ? '1 oferta' : allDeals.length + ' ofertas';
    }

    const filtered = allDeals.filter((entry) => {
      const matchStore =
        state.deals.storeId === 'all' ||
        String(entry.offer.storeId) === String(state.deals.storeId);
      const matchCat =
        state.deals.category === 'Todas' ||
        entry.product.category === state.deals.category;
      return matchStore && matchCat;
    });

    if (state.deals.sortBy === 'price') {
      filtered.sort(
        (a, b) =>
          a.offer.price - b.offer.price ||
          a.offer.baseUnitPrice - b.offer.baseUnitPrice
      );
    } else {
      filtered.sort(
        (a, b) =>
          b.savingsPct - a.savingsPct ||
          b.savingsAbs - a.savingsAbs ||
          a.offer.price - b.offer.price
      );
    }

    if (showingEl) {
      showingEl.textContent =
        filtered.length === 1
          ? '1 oferta ativa'
          : filtered.length + ' ofertas ativas';
    }

    if (filtered.length === 0) {
      feedEl.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-icon">🏷️</div>' +
          '<h3 class="empty-title">Nenhuma oferta com estes filtros</h3>' +
          '<p class="empty-text">Tente selecionar outro supermercado ou categoria para ver mais promoções.</p>' +
          '<div class="empty-actions">' +
            '<button type="button" class="btn-ghost" id="btn-reset-deals-filters">Ver todas as ofertas</button>' +
          '</div>' +
        '</div>';
      return;
    }

    feedEl.innerHTML = filtered
      .map((entry) => {
        const { product, offer, avgOtherPrice, savingsAbs, savingsPct } = entry;
        const listItem = getListItem(product.id);
        const showBase = shouldShowBasePrice(offer);
        const hasSavings = avgOtherPrice !== null && savingsAbs > 0.05;
        const freshness = getOfferFreshness(offer);
        const validUntilShort = offer.promoValidUntil
          ? DB.formatShortDateBR(offer.promoValidUntil)
          : '';

        return (
          '<article class="deal-card">' +
            '<div class="deal-card-top">' +
              '<div class="deal-badges">' +
                renderStoreBadge(offer.storeId) +
                '<span class="badge-promo">🔥 Oferta</span>' +
                (hasSavings
                  ? '<span class="badge-savings">-' + Math.round(savingsPct) + '% vs média</span>'
                  : '') +
              '</div>' +
              '<span class="deal-meta-source">' +
                escapeHTML(offer.source) + ' • ' +
                (freshness.isStale
                  ? '<span class="meta-stale">⚠ ' + escapeHTML(freshness.label) + '</span>'
                  : escapeHTML(freshness.label)) +
              '</span>' +
            '</div>' +

            '<div class="deal-card-body">' +
              '<div class="deal-info">' +
                '<button type="button" class="deal-product-btn" data-open-product="' + escapeHTML(product.id) + '">' +
                  escapeHTML(product.name) +
                '</button>' +
                '<div class="deal-sub-row">' +
                  '<span class="product-cat-tag">' + escapeHTML(product.category) + '</span>' +
                  '<span>Unidade: ' + escapeHTML(offer.unit) + '</span>' +
                  (validUntilShort
                    ? '<span class="promo-valid-tag">· Válida até ' + escapeHTML(validUntilShort) + '</span>'
                    : '') +
                '</div>' +
                (hasSavings
                  ? '<div class="deal-avg-compare">Média outros: <span class="deal-avg-strike">' + formatBRL(avgOtherPrice) + '</span> · Economize <strong>' + formatBRL(savingsAbs) + '</strong></div>'
                  : '<div class="deal-avg-compare">Oferta registrada no radar</div>') +
              '</div>' +

              '<div class="deal-right">' +
                '<div class="deal-price-wrap">' +
                  '<div class="deal-price">' + formatBRL(offer.price) + '</div>' +
                  (showBase
                    ? '<span class="deal-unit-sub">(' + formatBRL(offer.baseUnitPrice) + '/' + escapeHTML(offer.baseUnit) + ')</span>'
                    : '<span class="deal-unit-sub">/' + escapeHTML(offer.unit) + '</span>') +
                '</div>' +
                '<button type="button" class="btn-quick-add' + (listItem ? ' in-list' : '') + '" data-quick-add="' + escapeHTML(product.id) + '">' +
                  (listItem ? '✓ Lista (' + listItem.qty + ')' : '+ Lista') +
                '</button>' +
              '</div>' +
            '</div>' +
          '</article>'
        );
      })
      .join('');
  }

  /* =========================================================
     ABA 3: MINHA LISTA (OTIMIZADOR DE COMPRAS)
     ========================================================= */
  function calculateShoppingOptimization() {
    const detailedItems = state.shoppingList
      .map((item) => {
        const product = findProductById(item.productId);
        if (!product || !product.offers || product.offers.length === 0) return null;
        const sorted = getSortedOffers(product);
        const bestOffer = sorted[0];
        return {
          item: item,
          product: product,
          bestOffer: bestOffer,
          lineBestTotal: Number((bestOffer.price * item.qty).toFixed(2))
        };
      })
      .filter(Boolean);

    if (detailedItems.length === 0) {
      return null;
    }

    // Cenário 2: Compra Otimizada (melhor mercado para cada item)
    const optimizedTotal = detailedItems.reduce((sum, d) => sum + d.lineBestTotal, 0);
    const groupsByStore = new Map();

    detailedItems.forEach((d) => {
      const sid = String(d.bestOffer.storeId);
      if (!groupsByStore.has(sid)) {
        groupsByStore.set(sid, {
          storeId: sid,
          items: [],
          subtotal: 0
        });
      }
      const group = groupsByStore.get(sid);
      group.items.push(d);
      group.subtotal = Number((group.subtotal + d.lineBestTotal).toFixed(2));
    });

    const recommendedGroups = Array.from(groupsByStore.values()).sort(
      (a, b) => b.subtotal - a.subtotal
    );

    // Cenário 1: Compra em Mercado Único
    const storeTotals = state.stores
      .map((store) => {
        let coveredCount = 0;
        let coveredTotal = 0;
        let comparableOptimizedTotal = 0;

        detailedItems.forEach((d) => {
          const storeOffer = d.product.offers.find(
            (o) => String(o.storeId) === String(store.id)
          );
          if (storeOffer) {
            coveredCount += 1;
            coveredTotal += storeOffer.price * d.item.qty;
            comparableOptimizedTotal += d.lineBestTotal;
          }
        });

        return {
          store: store,
          coveredCount: coveredCount,
          totalItems: detailedItems.length,
          isComplete: coveredCount === detailedItems.length,
          total: Number(coveredTotal.toFixed(2)),
          comparableOptimizedTotal: Number(comparableOptimizedTotal.toFixed(2))
        };
      })
      .filter((entry) => entry.coveredCount > 0);

    const completeStores = storeTotals
      .filter((s) => s.isComplete)
      .sort((a, b) => a.total - b.total);

    let bestSingleStore;
    if (completeStores.length > 0) {
      bestSingleStore = completeStores[0];
    } else {
      storeTotals.sort((a, b) => b.coveredCount - a.coveredCount || a.total - b.total);
      bestSingleStore = storeTotals[0] || null;
    }

    let savingsValue = 0;
    let savingsPercent = 0;
    if (bestSingleStore) {
      const baseline = bestSingleStore.isComplete
        ? optimizedTotal
        : bestSingleStore.comparableOptimizedTotal;
      savingsValue = Math.max(0, Number((bestSingleStore.total - baseline).toFixed(2)));
      savingsPercent =
        bestSingleStore.total > 0 ? (savingsValue / bestSingleStore.total) * 100 : 0;
    }

    return {
      detailedItems: detailedItems,
      optimizedTotal: Number(optimizedTotal.toFixed(2)),
      recommendedGroups: recommendedGroups,
      bestSingleStore: bestSingleStore,
      savingsValue: savingsValue,
      savingsPercent: savingsPercent
    };
  }

  function renderShoppingList() {
    const summaryEl = document.getElementById('list-summary-container');
    const toolbarEl = document.getElementById('list-toolbar-container');
    const listEl = document.getElementById('shopping-list-container');
    if (!summaryEl || !toolbarEl || !listEl) return;

    const calc = calculateShoppingOptimization();

    if (!calc) {
      summaryEl.innerHTML = '';
      toolbarEl.innerHTML = '';
      listEl.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-icon">🛒</div>' +
          '<h3 class="empty-title">Sua lista está vazia</h3>' +
          '<p class="empty-text">Adicione produtos das abas Comparar ou Ofertas para descobrir onde comprar mais barato e quanto economizar.</p>' +
          '<div class="empty-actions">' +
            '<button type="button" class="btn-primary-full" id="btn-empty-go-compare">Explorar produtos</button>' +
            '<button type="button" class="btn-ghost" id="btn-empty-load-sample">Testar com lista de exemplo</button>' +
          '</div>' +
        '</div>';
      return;
    }

    const storeCount = calc.recommendedGroups.length;
    const single = calc.bestSingleStore;
    const hasSavings = calc.savingsValue >= 0.01;

    const singleDetailHtml = single
      ? single.isComplete
        ? 'Tudo no ' + renderStoreBadge(single.store.id)
        : renderStoreBadge(single.store.id) + ' (' + single.coveredCount + '/' + single.totalItems + ' itens)'
      : 'Sem comparação';

    summaryEl.innerHTML =
      '<section class="summary-card" aria-label="Resumo da otimização de compras">' +
        '<div class="summary-hero">' +
          '<div>' +
            '<span class="summary-hero-label">Economia estimada</span>' +
            '<div class="summary-hero-savings">' + formatBRL(calc.savingsValue) + '</div>' +
            '<div class="summary-hero-sub">' +
              (hasSavings
                ? 'Dividindo entre ' + storeCount + (storeCount === 1 ? ' mercado' : ' mercados')
                : 'Você já está no menor preço em 1 mercado!') +
            '</div>' +
          '</div>' +
          '<div class="summary-percent-pill">' +
            (hasSavings ? '-' + formatPercent(calc.savingsPercent) : 'Ótimo') +
          '</div>' +
        '</div>' +

        '<div class="scenarios-grid">' +
          '<div class="scenario-box">' +
            '<span class="scenario-tag">Cenário 1 · Mercado Único</span>' +
            '<span class="scenario-total">' + (single ? formatBRL(single.total) : '—') + '</span>' +
            '<div class="scenario-detail">' + singleDetailHtml + '</div>' +
          '</div>' +

          '<div class="scenario-box optimized">' +
            '<span class="scenario-tag">Cenário 2 · Otimizado</span>' +
            '<span class="scenario-total">' + formatBRL(calc.optimizedTotal) + '</span>' +
            '<div class="scenario-detail">Melhor preço em <strong>' + storeCount + (storeCount === 1 ? ' mercado' : ' mercados') + '</strong></div>' +
          '</div>' +
        '</div>' +

        '<div class="summary-footnote">' +
          '<span>Itens agrupados abaixo por mercado recomendado</span>' +
          '<strong>' + calc.detailedItems.length + (calc.detailedItems.length === 1 ? ' produto' : ' produtos') + '</strong>' +
        '</div>' +
      '</section>';

    const checkedCount = calc.detailedItems.filter((d) => d.item.checked).length;
    toolbarEl.innerHTML =
      '<div class="list-toolbar">' +
        '<span class="cart-progress">No carrinho: ' + checkedCount + '/' + calc.detailedItems.length + '</span>' +
        '<div class="list-toolbar-actions">' +
          (checkedCount > 0
            ? '<button type="button" class="btn-text-action" id="btn-clear-checked">Limpar marcados</button>'
            : '') +
          '<button type="button" class="btn-text-action danger" id="btn-clear-all-list">Limpar lista</button>' +
        '</div>' +
      '</div>';

    listEl.innerHTML = calc.recommendedGroups
      .map((group) => {
        const rowsHtml = group.items
          .map((d) => {
            const { item, product, bestOffer, lineBestTotal } = d;
            return (
              '<div class="list-item-row' + (item.checked ? ' checked' : '') + '">' +
                '<label class="cart-checkbox-label" title="Marcar como já no carrinho">' +
                  '<input type="checkbox" class="cart-checkbox" data-toggle-check="' + escapeHTML(product.id) + '"' + (item.checked ? ' checked' : '') + ' aria-label="Marcar ' + escapeHTML(product.name) + ' como já no carrinho">' +
                '</label>' +

                '<div class="list-item-info">' +
                  '<div class="list-item-title-row">' +
                    '<button type="button" class="deal-product-btn list-item-name" data-open-product="' + escapeHTML(product.id) + '">' +
                      escapeHTML(product.name) +
                    '</button>' +
                    (bestOffer.isPromo ? '<span class="badge-promo">Oferta</span>' : '') +
                  '</div>' +
                  '<div class="list-item-price-meta">' +
                    formatBRL(bestOffer.price) + '/' + escapeHTML(bestOffer.unit) +
                    ' × ' + item.qty + ' = <span class="list-item-total">' + formatBRL(lineBestTotal) + '</span>' +
                  '</div>' +
                '</div>' +

                '<div class="list-item-controls">' +
                  '<div class="qty-stepper">' +
                    '<button type="button" class="qty-btn" data-qty-dec="' + escapeHTML(product.id) + '" aria-label="Diminuir quantidade"' + (item.qty <= 1 ? ' disabled style="opacity:0.35;cursor:not-allowed;"' : '') + '>−</button>' +
                    '<span class="qty-value">' + item.qty + '</span>' +
                    '<button type="button" class="qty-btn" data-qty-inc="' + escapeHTML(product.id) + '" aria-label="Aumentar quantidade">+</button>' +
                  '</div>' +
                  '<button type="button" class="btn-remove-item" data-remove-item="' + escapeHTML(product.id) + '" aria-label="Remover ' + escapeHTML(product.name) + '">' +
                    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">' +
                      '<polyline points="3 6 5 6 21 6"></polyline>' +
                      '<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>' +
                      '<path d="M10 11v6"></path>' +
                      '<path d="M14 11v6"></path>' +
                    '</svg>' +
                  '</button>' +
                '</div>' +
              '</div>'
            );
          })
          .join('');

        return (
          '<section class="store-group-card">' +
            '<div class="store-group-header">' +
              '<div class="store-group-left">' +
                renderStoreBadge(group.storeId) +
                '<span class="store-group-count">' + group.items.length + (group.items.length === 1 ? ' item' : ' itens') + '</span>' +
              '</div>' +
              '<span class="store-group-subtotal">' + formatBRL(group.subtotal) + '</span>' +
            '</div>' +
            rowsHtml +
          '</section>'
        );
      })
      .join('');
  }

  /* =========================================================
     MODAL: DETALHES DO PRODUTO
     ========================================================= */
  function openProductModal(productId) {
    const product = findProductById(productId);
    if (!product) return;

    state.activeProductModalId = String(product.id);

    const modal = document.getElementById('product-modal');
    const titleEl = document.getElementById('product-modal-title');
    const catEl = document.getElementById('product-modal-category');
    const bodyEl = document.getElementById('product-modal-body');

    const sorted = getSortedOffers(product);
    const best = sorted[0];
    const worst = sorted[sorted.length - 1];
    const maxSpread = sorted.length > 1 ? Number((worst.price - best.price).toFixed(2)) : 0;

    catEl.textContent = product.category + ' · ' + product.defaultUnit;
    titleEl.textContent = product.name;

    const calloutHtml =
      maxSpread > 0.05
        ? '<div class="detail-savings-callout">' +
            '<span>Diferença entre mercados</span>' +
            '<strong>Economize até ' + formatBRL(maxSpread) + '</strong>' +
          '</div>'
        : '';

    const rowsHtml = sorted
      .map((offer, index) => {
        const isBest = index === 0;
        const diff = Number((offer.price - best.price).toFixed(2));
        const freshness = getOfferFreshness(offer);
        const validUntilShort = offer.isPromo && offer.promoValidUntil
          ? DB.formatShortDateBR(offer.promoValidUntil)
          : '';

        return (
          '<div class="comparison-row' + (isBest ? ' is-best' : '') + '">' +
            '<div class="comparison-left">' +
              '<div class="comparison-badges">' +
                renderStoreBadge(offer.storeId) +
                (isBest ? '<span class="badge-best">★ Melhor Preço</span>' : '') +
                (offer.isPromo ? '<span class="badge-promo">🔥 Oferta</span>' : '') +
              '</div>' +
              '<div class="comparison-meta">' +
                '<span>' + escapeHTML(offer.source) + '</span>' +
                '<span>·</span>' +
                (freshness.isStale
                  ? '<span class="meta-stale" title="Preço registrado há mais de 7 dias">⚠ ' + escapeHTML(freshness.label) + '</span>'
                  : '<span>Atualizado: ' + escapeHTML(freshness.label) + '</span>') +
                (validUntilShort
                  ? '<span class="promo-valid-tag">· Até ' + escapeHTML(validUntilShort) + '</span>'
                  : '') +
              '</div>' +
            '</div>' +
            '<div class="comparison-right">' +
              '<div class="comparison-price">' + formatBRL(offer.price) + '</div>' +
              '<div class="comparison-base">(' + formatBRL(offer.baseUnitPrice) + '/' + escapeHTML(offer.baseUnit) + ')</div>' +
              (!isBest && diff > 0
                ? '<div class="comparison-diff">+' + formatBRL(diff) + '</div>'
                : '') +
            '</div>' +
          '</div>'
        );
      })
      .join('');

    bodyEl.innerHTML = calloutHtml + '<div class="comparison-list">' + rowsHtml + '</div>';

    updateProductModalFooterButton(product.id);
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function updateProductModalFooterButton(productId) {
    const addBtn = document.getElementById('btn-modal-add-list');
    if (!addBtn) return;
    const item = getListItem(productId);
    addBtn.textContent = item
      ? '+ Adicionar mais (' + item.qty + ' na lista)'
      : '+ Adicionar à Lista';
  }

  function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    modal.classList.add('hidden');
    if (modalId === 'product-modal') {
      state.activeProductModalId = null;
    }
    const anyOpen = document.querySelector('.modal-backdrop:not(.hidden)');
    if (!anyOpen) {
      document.body.style.overflow = '';
    }
  }

  /* =========================================================
     MODAL: ADICIONAR NOVO PREÇO (+)
     ========================================================= */
  function populateAddPriceForm(preselectedProductId) {
    const productSelect = document.getElementById('add-product-select');
    const newNameWrap = document.getElementById('new-product-name-wrap');
    const newNameInput = document.getElementById('add-product-new');
    const categorySelect = document.getElementById('add-category-select');
    const storePicker = document.getElementById('add-store-picker');
    const priceInput = document.getElementById('add-price-input');
    const promoToggle = document.getElementById('add-promo-toggle');
    const promoUntilWrap = document.getElementById('promo-valid-until-wrap');
    const promoUntilInput = document.getElementById('add-promo-until');
    const errorEl = document.getElementById('add-form-error');

    const sortedProducts = [...state.products].sort((a, b) =>
      a.name.localeCompare(b.name, 'pt-BR')
    );

    productSelect.innerHTML =
      sortedProducts
        .map((p) => '<option value="' + escapeHTML(p.id) + '">' + escapeHTML(p.name) + '</option>')
        .join('') +
      '<option value="__new__">+ Cadastrar novo produto...</option>';

    categorySelect.innerHTML = CATEGORIES
      .map((c) => '<option value="' + escapeHTML(c.id) + '">' + escapeHTML(c.label) + '</option>')
      .join('');

    storePicker.innerHTML = state.stores
      .map(
        (s, idx) =>
          '<label class="store-radio-option">' +
            '<input type="radio" name="add-store" value="' + escapeHTML(s.id) + '"' + (idx === 0 ? ' checked' : '') + '>' +
            '<span class="store-radio-card">' +
              '<span class="store-badge-dot" style="background:' + s.color + ';width:9px;height:9px;"></span>' +
              '<span>' + escapeHTML(s.name) + '</span>' +
            '</span>' +
          '</label>'
      )
      .join('');

    if (preselectedProductId === '__new__' || sortedProducts.length === 0) {
      productSelect.value = '__new__';
      newNameWrap.classList.remove('hidden');
      newNameInput.value = state.compare.search.trim();
    } else if (
      preselectedProductId &&
      state.products.some((p) => String(p.id) === String(preselectedProductId))
    ) {
      productSelect.value = String(preselectedProductId);
      newNameWrap.classList.add('hidden');
      newNameInput.value = '';
    } else {
      productSelect.selectedIndex = 0;
      newNameWrap.classList.add('hidden');
      newNameInput.value = '';
    }

    syncFormWithSelectedProduct();

    priceInput.value = '';
    promoToggle.checked = false;
    if (promoUntilInput) promoUntilInput.value = '';
    if (promoUntilWrap) promoUntilWrap.classList.add('hidden');

    errorEl.classList.add('hidden');
    errorEl.textContent = '';
    updateBasePricePreview();
  }

  function syncFormWithSelectedProduct() {
    const productSelect = document.getElementById('add-product-select');
    const newNameWrap = document.getElementById('new-product-name-wrap');
    const categorySelect = document.getElementById('add-category-select');
    const unitSelect = document.getElementById('add-unit-select');

    const val = productSelect.value;
    if (val === '__new__') {
      newNameWrap.classList.remove('hidden');
      categorySelect.disabled = false;
    } else {
      newNameWrap.classList.add('hidden');
      const prod = findProductById(val);
      if (prod) {
        categorySelect.value = prod.category;
        categorySelect.disabled = true;

        const hasOpt = Array.from(unitSelect.options).some(
          (o) => o.value === prod.defaultUnit
        );
        if (!hasOpt && prod.defaultUnit) {
          const opt = document.createElement('option');
          opt.value = prod.defaultUnit;
          opt.textContent = prod.defaultUnit;
          unitSelect.appendChild(opt);
        }
        if (prod.defaultUnit) {
          unitSelect.value = prod.defaultUnit;
        }
      }
    }
    updateBasePricePreview();
  }

  function parseBRLInput(raw) {
    let cleaned = String(raw || '').replace(/[^\d.,]/g, '');
    if (cleaned.includes(',') && cleaned.includes('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(',', '.');
    }
    const num = parseFloat(cleaned);
    return Number.isFinite(num) ? num : NaN;
  }

  function updateBasePricePreview() {
    const priceInput = document.getElementById('add-price-input');
    const unitSelect = document.getElementById('add-unit-select');
    const previewEl = document.getElementById('add-base-price-preview');
    if (!priceInput || !unitSelect || !previewEl) return;

    const price = parseBRLInput(priceInput.value);
    const unit = unitSelect.value;

    if (!Number.isFinite(price) || price <= 0) {
      previewEl.classList.add('hidden');
      return;
    }

    const base = DB.calculateBaseUnitPrice(price, unit);
    previewEl.textContent =
      'Comparação justa: ' + formatBRL(price) + ' (' + formatBRL(base.baseUnitPrice) + '/' + base.baseUnit + ')';
    previewEl.classList.remove('hidden');
  }

  function openAddPriceModal(preselectedProductId) {
    populateAddPriceForm(preselectedProductId);
    const modal = document.getElementById('add-price-modal');
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    setTimeout(() => {
      if (preselectedProductId === '__new__' || state.products.length === 0) {
        document.getElementById('add-product-new').focus();
      } else {
        document.getElementById('add-price-input').focus();
      }
    }, 100);
  }

  async function handleAddPriceSubmit(event) {
    event.preventDefault();

    const productSelect = document.getElementById('add-product-select');
    const newNameInput = document.getElementById('add-product-new');
    const categorySelect = document.getElementById('add-category-select');
    const unitSelect = document.getElementById('add-unit-select');
    const priceInput = document.getElementById('add-price-input');
    const promoToggle = document.getElementById('add-promo-toggle');
    const promoUntilInput = document.getElementById('add-promo-until');
    const errorEl = document.getElementById('add-form-error');
    const submitBtn = document.getElementById('btn-submit-price');

    const selectedStoreRadio = document.querySelector('input[name="add-store"]:checked');

    const isNewProduct = productSelect.value === '__new__';
    const existingProd = isNewProduct ? null : findProductById(productSelect.value);
    const productName = isNewProduct ? newNameInput.value.trim() : (existingProd ? existingProd.name : '');
    const price = parseBRLInput(priceInput.value);
    const unit = unitSelect.value;
    const marketId = selectedStoreRadio
      ? selectedStoreRadio.value
      : (state.stores[0] ? state.stores[0].id : '');
    const isPromo = promoToggle.checked;
    const promoValidUntil = isPromo && promoUntilInput ? promoUntilInput.value : null;

    if (isNewProduct && productName.length < 2) {
      errorEl.textContent = 'Informe o nome do novo produto (mínimo 2 caracteres).';
      errorEl.classList.remove('hidden');
      newNameInput.focus();
      return;
    }

    if (!Number.isFinite(price) || price <= 0 || price > 9999) {
      errorEl.textContent = 'Informe um preço válido em reais (ex: 12,90).';
      errorEl.classList.remove('hidden');
      priceInput.focus();
      return;
    }

    errorEl.classList.add('hidden');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Salvando...';
    }

    try {
      const result = await DB.addPrice(
        {
          productId: isNewProduct ? '__new__' : productSelect.value,
          productName: productName,
          category: categorySelect.value,
          marketId: marketId,
          price: price,
          unit: unit,
          isPromo: isPromo,
          promoValidUntil: promoValidUntil
        },
        state
      );

      // Atualiza estado em memória com o produto/preço mais recente
      let target = findProductById(result.product.id);
      if (!target) {
        target = {
          ...result.product,
          offers: []
        };
        state.products.unshift(target);
      }

      upsertLatestOfferInMemory(target, result.offer);
      state.needsSeed = false;

      persistLocalCache();
      renderAll();
      closeModal('add-price-modal');

      const store = getStoreById(marketId);
      const suffix = result.syncedToCloud ? ' na nuvem' : ' localmente';
      showToast(target.name + ' salvo' + suffix + ' (' + store.name + ' · ' + formatBRL(price) + ')');
    } catch (err) {
      console.error('[MercadoRadar] Erro ao salvar preço:', err);
      errorEl.textContent =
        'Não foi possível salvar no Supabase: ' +
        (err && err.message ? err.message : 'tente novamente.');
      errorEl.classList.remove('hidden');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Salvar Preço';
      }
    }
  }

  function upsertLatestOfferInMemory(product, newOffer) {
    const idx = product.offers.findIndex(
      (o) => String(o.storeId) === String(newOffer.storeId)
    );
    if (idx >= 0) {
      product.offers[idx] = newOffer;
    } else {
      product.offers.push(newOffer);
    }
  }

  /* =========================================================
     MODAL: CONFIGURAÇÕES (CHAVE API GEMINI)
     ========================================================= */
  function updateGeminiKeyIndicators() {
    const hasKey = FlyerReader && FlyerReader.hasApiKey();

    const gearBtn = document.getElementById('btn-open-settings');
    if (gearBtn) {
      gearBtn.classList.toggle('has-key', hasKey);
    }

    const statusPill = document.getElementById('gemini-key-status');
    const statusLabel = document.getElementById('gemini-key-status-label');
    if (statusPill && statusLabel) {
      statusPill.classList.toggle('status-cloud', hasKey);
      statusPill.classList.toggle('status-local', !hasKey);
      statusLabel.textContent = hasKey ? 'Chave configurada' : 'Não configurada';
    }

    const clearBtn = document.getElementById('btn-clear-api-key');
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', !hasKey);
    }

    const missingKeyAlert = document.getElementById('flyer-missing-key-alert');
    if (missingKeyAlert) {
      missingKeyAlert.classList.toggle('hidden', hasKey);
    }
  }

  function openSettingsModal() {
    const input = document.getElementById('gemini-api-key-input');
    const toggleBtn = document.getElementById('btn-toggle-key-visibility');
    const modal = document.getElementById('settings-modal');

    if (input) {
      input.value = FlyerReader ? FlyerReader.getApiKey() : '';
      input.type = 'password';
    }
    if (toggleBtn) {
      toggleBtn.textContent = 'Mostrar';
    }

    updateGeminiKeyIndicators();
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    setTimeout(() => {
      if (input) input.focus();
    }, 100);
  }

  function handleSettingsSubmit(event) {
    event.preventDefault();
    const input = document.getElementById('gemini-api-key-input');
    const rawKey = input ? input.value.trim() : '';

    if (!rawKey) {
      FlyerReader.clearApiKey();
      updateGeminiKeyIndicators();
      closeModal('settings-modal');
      showToast('Chave da API removida');
      return;
    }

    FlyerReader.setApiKey(rawKey);
    updateGeminiKeyIndicators();
    closeModal('settings-modal');
    showToast('Chave da API Gemini salva neste dispositivo!');
  }

  function handleClearApiKey() {
    FlyerReader.clearApiKey();
    const input = document.getElementById('gemini-api-key-input');
    if (input) input.value = '';
    updateGeminiKeyIndicators();
    showToast('Chave da API Gemini removida');
  }

  /* =========================================================
     MODAL: IMPORTAR ENCARTE COM IA (GEMINI 2.5 FLASH)
     ========================================================= */
  function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
  }

  function formatPriceInputValue(price) {
    return Number(price || 0).toFixed(2).replace('.', ',');
  }

  function setFlyerStep(step) {
    state.flyer.step = step;

    const uploadEl = document.getElementById('flyer-step-upload');
    const loadingEl = document.getElementById('flyer-step-loading');
    const reviewEl = document.getElementById('flyer-step-review');
    const reviewFooterEl = document.getElementById('flyer-review-footer');

    if (uploadEl) uploadEl.classList.toggle('hidden', step !== 'upload');
    if (loadingEl) loadingEl.classList.toggle('hidden', step !== 'loading');
    if (reviewEl) reviewEl.classList.toggle('hidden', step !== 'review');
    if (reviewFooterEl) reviewFooterEl.classList.toggle('hidden', step !== 'review');
  }

  function populateFlyerStorePicker() {
    const picker = document.getElementById('flyer-store-picker');
    if (!picker) return;

    const validCurrent = state.stores.some(
      (s) => String(s.id) === String(state.flyer.marketId)
    );
    if (!validCurrent && state.stores.length > 0) {
      state.flyer.marketId = String(state.stores[0].id);
    }

    picker.innerHTML = state.stores
      .map((s) => {
        const checked = String(s.id) === String(state.flyer.marketId);
        return (
          '<label class="store-radio-option">' +
            '<input type="radio" name="flyer-store" value="' + escapeHTML(s.id) + '"' + (checked ? ' checked' : '') + '>' +
            '<span class="store-radio-card">' +
              '<span class="store-badge-dot" style="background:' + s.color + ';width:9px;height:9px;"></span>' +
              '<span>' + escapeHTML(s.name) + '</span>' +
            '</span>' +
          '</label>'
        );
      })
      .join('');
  }

  function renderSelectedFlyerFiles() {
    const listEl = document.getElementById('flyer-files-list');
    if (!listEl) return;

    if (state.flyer.files.length === 0) {
      listEl.classList.add('hidden');
      listEl.innerHTML = '';
      return;
    }

    listEl.classList.remove('hidden');
    listEl.innerHTML = state.flyer.files
      .map((file, idx) => {
        const isPdf =
          file.type === 'application/pdf' ||
          String(file.name || '').toLowerCase().endsWith('.pdf');
        return (
          '<div class="selected-file-chip">' +
            '<div class="selected-file-info">' +
              '<span class="file-type-tag' + (isPdf ? ' pdf' : '') + '">' + (isPdf ? 'PDF' : 'IMG') + '</span>' +
              '<span class="selected-file-name">' + escapeHTML(file.name) + '</span>' +
              '<span class="selected-file-size">' + formatFileSize(file.size) + '</span>' +
            '</div>' +
            '<button type="button" class="btn-remove-file" data-remove-flyer-file="' + idx + '" aria-label="Remover arquivo">×</button>' +
          '</div>'
        );
      })
      .join('');
  }

  function openFlyerModal() {
    populateFlyerStorePicker();
    updateGeminiKeyIndicators();

    const errorEl = document.getElementById('flyer-error');
    if (errorEl) {
      errorEl.classList.add('hidden');
      errorEl.textContent = '';
    }

    const validInput = document.getElementById('flyer-default-valid-until');
    if (validInput) {
      validInput.value = state.flyer.defaultValidUntil || '';
    }

    renderSelectedFlyerFiles();
    setFlyerStep(state.flyer.extractedItems.length > 0 && state.flyer.step === 'review' ? 'review' : 'upload');

    const modal = document.getElementById('flyer-modal');
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function handleFlyerFilesSelected(event) {
    const input = event.target;
    const picked = Array.from(input.files || []);
    if (picked.length === 0) return;

    const errorEl = document.getElementById('flyer-error');
    const existingSig = new Set(
      state.flyer.files.map((f) => f.name + ':' + f.size + ':' + f.lastModified)
    );

    const unsupported = [];
    picked.forEach((file) => {
      if (!FlyerReader.isSupportedFile(file)) {
        unsupported.push(file.name);
        return;
      }
      const sig = file.name + ':' + file.size + ':' + file.lastModified;
      if (!existingSig.has(sig)) {
        state.flyer.files.push(file);
        existingSig.add(sig);
      }
    });

    if (unsupported.length > 0 && errorEl) {
      errorEl.textContent =
        'Formato não suportado ignorado: ' + unsupported.join(', ') + '. Use JPG, PNG, WebP ou PDF.';
      errorEl.classList.remove('hidden');
    } else if (errorEl) {
      errorEl.classList.add('hidden');
    }

    input.value = '';
    renderSelectedFlyerFiles();
  }

  async function handleAnalyzeFlyer() {
    const errorEl = document.getElementById('flyer-error');
    const selectedRadio = document.querySelector('input[name="flyer-store"]:checked');
    const validInput = document.getElementById('flyer-default-valid-until');

    if (selectedRadio) {
      state.flyer.marketId = selectedRadio.value;
    }
    state.flyer.defaultValidUntil = validInput ? validInput.value : '';

    if (errorEl) {
      errorEl.classList.add('hidden');
      errorEl.textContent = '';
    }

    if (!FlyerReader.hasApiKey()) {
      updateGeminiKeyIndicators();
      if (errorEl) {
        errorEl.textContent =
          'Configure sua Chave da API Gemini primeiro clicando em "Configurar ⚙️" acima.';
        errorEl.classList.remove('hidden');
      }
      return;
    }

    if (state.flyer.files.length === 0) {
      if (errorEl) {
        errorEl.textContent = 'Selecione ao menos uma imagem ou PDF do encarte.';
        errorEl.classList.remove('hidden');
      }
      return;
    }

    const store = getStoreById(state.flyer.marketId);
    const loadingSub = document.getElementById('flyer-loading-sub');
    if (loadingSub) {
      const count = state.flyer.files.length;
      loadingSub.textContent =
        'Analisando ' +
        count +
        (count === 1 ? ' arquivo' : ' arquivos') +
        ' de ' +
        store.name +
        ' com Gemini 2.5 Flash...';
    }

    setFlyerStep('loading');

    try {
      const extracted = await FlyerReader.analyzeFlyerFiles(state.flyer.files, {
        marketName: store.name,
        defaultValidUntil: state.flyer.defaultValidUntil
      });

      state.flyer.extractedItems = extracted;
      renderFlyerReviewList();
      setFlyerStep('review');
    } catch (err) {
      console.error('[MercadoRadar] Erro ao ler encarte:', err);
      setFlyerStep('upload');
      if (errorEl) {
        errorEl.textContent =
          err && err.message ? err.message : 'Erro ao analisar o encarte com IA.';
        errorEl.classList.remove('hidden');
      }
    }
  }

  function updateFlyerReviewCounter() {
    const items = state.flyer.extractedItems;
    const selectedCount = items.filter((item) => item.selected).length;

    const countEl = document.getElementById('flyer-selected-count');
    if (countEl) {
      countEl.textContent =
        selectedCount === 1
          ? '1 item selecionado'
          : selectedCount + ' itens selecionados';
    }

    const toggleAllBtn = document.getElementById('btn-flyer-toggle-all');
    if (toggleAllBtn) {
      toggleAllBtn.textContent =
        selectedCount === items.length && items.length > 0
          ? 'Desmarcar todos'
          : 'Selecionar todos';
    }

    const saveBtn = document.getElementById('btn-flyer-save');
    if (saveBtn && !state.flyer.isSaving) {
      saveBtn.disabled = selectedCount === 0;
      saveBtn.textContent =
        selectedCount > 0
          ? 'Salvar Ofertas na Nuvem (' + selectedCount + ')'
          : 'Salvar Ofertas na Nuvem';
    }
  }

  function renderFlyerReviewList() {
    const listEl = document.getElementById('flyer-review-list');
    const summaryEl = document.getElementById('flyer-review-market-summary');
    const reviewErrEl = document.getElementById('flyer-review-error');
    if (!listEl) return;

    if (reviewErrEl) {
      reviewErrEl.classList.add('hidden');
      reviewErrEl.textContent = '';
    }

    if (summaryEl) {
      summaryEl.innerHTML =
        '<span>Destino: ' + renderStoreBadge(state.flyer.marketId) + '</span>' +
        '<span>' + state.flyer.extractedItems.length + ' extraídos · Fonte: <strong>Encarte</strong></span>';
    }

    listEl.innerHTML = state.flyer.extractedItems
      .map((item, idx) => {
        const base = DB.calculateBaseUnitPrice(item.price, item.unit);
        const validShort = item.promo_valid_until
          ? DB.formatShortDateBR(item.promo_valid_until)
          : '';

        const catOptions = CATEGORIES.map(
          (c) =>
            '<option value="' + escapeHTML(c.id) + '"' + (c.id === item.category ? ' selected' : '') + '>' +
              escapeHTML(c.label) +
            '</option>'
        ).join('');

        return (
          '<div class="flyer-review-item' + (item.selected ? '' : ' unchecked') + '" data-review-card="' + idx + '">' +
            '<div class="review-item-top">' +
              '<label class="cart-checkbox-label" title="Selecionar oferta">' +
                '<input type="checkbox" class="cart-checkbox" data-flyer-toggle="' + idx + '"' + (item.selected ? ' checked' : '') + ' aria-label="Selecionar ' + escapeHTML(item.name) + '">' +
              '</label>' +
              '<input type="text" class="review-input-name" data-flyer-field="name" data-flyer-idx="' + idx + '" value="' + escapeHTML(item.name) + '" placeholder="Nome do produto" aria-label="Nome do produto">' +
            '</div>' +

            '<div class="review-item-grid">' +
              '<select class="review-select-cat" data-flyer-field="category" data-flyer-idx="' + idx + '" aria-label="Categoria">' +
                catOptions +
              '</select>' +
              '<input type="text" inputmode="decimal" class="review-input-price" data-flyer-field="price" data-flyer-idx="' + idx + '" value="' + formatPriceInputValue(item.price) + '" placeholder="0,00" aria-label="Preço em reais">' +
              '<input type="text" list="unit-suggestions" class="review-input-unit" data-flyer-field="unit" data-flyer-idx="' + idx + '" value="' + escapeHTML(item.unit) + '" placeholder="un" aria-label="Unidade">' +
            '</div>' +

            '<div class="review-item-footer">' +
              '<span class="review-base-pill" id="flyer-base-preview-' + idx + '">' +
                formatBRL(base.baseUnitPrice) + '/' + escapeHTML(base.baseUnit) +
              '</span>' +
              '<span>' +
                (validShort ? '🔥 Válida até ' + escapeHTML(validShort) : '🔥 Oferta de encarte') +
              '</span>' +
            '</div>' +
          '</div>'
        );
      })
      .join('');

    updateFlyerReviewCounter();
  }

  function handleFlyerReviewInput(event) {
    const target = event.target;
    const field = target.dataset.flyerField;
    if (!field) return;

    const idx = parseInt(target.dataset.flyerIdx, 10);
    const item = state.flyer.extractedItems[idx];
    if (!item) return;

    if (field === 'name') {
      item.name = target.value;
    } else if (field === 'category') {
      item.category = target.value;
    } else if (field === 'price') {
      item.price = parseBRLInput(target.value);
    } else if (field === 'unit') {
      item.unit = target.value.trim();
    }

    if (field === 'price' || field === 'unit') {
      const previewEl = document.getElementById('flyer-base-preview-' + idx);
      if (previewEl) {
        if (Number.isFinite(item.price) && item.price > 0) {
          const base = DB.calculateBaseUnitPrice(item.price, item.unit || 'un');
          previewEl.textContent = formatBRL(base.baseUnitPrice) + '/' + base.baseUnit;
        } else {
          previewEl.textContent = 'Preço inválido';
        }
      }
    }
  }

  async function handleFlyerBatchSave() {
    const reviewErrEl = document.getElementById('flyer-review-error');
    const saveBtn = document.getElementById('btn-flyer-save');
    if (reviewErrEl) {
      reviewErrEl.classList.add('hidden');
      reviewErrEl.textContent = '';
    }

    const selected = state.flyer.extractedItems.filter((item) => item.selected);
    if (selected.length === 0) return;

    const invalidItem = selected.find(
      (item) =>
        !String(item.name || '').trim() ||
        !Number.isFinite(item.price) ||
        item.price <= 0
    );

    if (invalidItem) {
      if (reviewErrEl) {
        reviewErrEl.textContent =
          'Verifique os itens selecionados: todos precisam ter nome e preço válido maior que zero.';
        reviewErrEl.classList.remove('hidden');
      }
      return;
    }

    state.flyer.isSaving = true;
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Salvando ofertas...';
    }

    try {
      const result = await DB.batchImportFlyerOffers(
        {
          marketId: state.flyer.marketId,
          items: selected
        },
        state
      );

      applySnapshot(result.snapshot);

      // Limpa o estado do encarte após importação bem-sucedida
      state.flyer.files = [];
      state.flyer.extractedItems = [];
      state.flyer.step = 'upload';
      closeModal('flyer-modal');

      const count = result.count;
      showToast(
        count === 1
          ? '1 oferta importada com sucesso!'
          : count + ' ofertas importadas com sucesso!'
      );
    } catch (err) {
      console.error('[MercadoRadar] Erro ao salvar ofertas do encarte:', err);
      if (reviewErrEl) {
        reviewErrEl.textContent =
          'Erro ao salvar ofertas: ' +
          (err && err.message ? err.message : 'verifique a conexão e permissões.');
        reviewErrEl.classList.remove('hidden');
      }
    } finally {
      state.flyer.isSaving = false;
      updateFlyerReviewCounter();
    }
  }

  /* =========================================================
     Renderização Geral & Eventos
     ========================================================= */
  function updateHeaderSubtitle() {
    const sub = document.getElementById('header-subtitle');
    if (!sub) return;
    sub.textContent = state.stores.length + ' mercados · ' + state.products.length + ' produtos';
  }

  function renderAll() {
    updateConnectionStatusUI();
    updateGeminiKeyIndicators();
    updateHeaderSubtitle();
    updateListBadge();
    renderCompareTab();
    renderDealsTab();
    renderShoppingList();
  }

  function bindEvents() {
    // Bottom navigation tabs
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Header actions: Settings, Refresh, Importar Encarte, "+" Preço Manual
    document.getElementById('btn-open-settings').addEventListener('click', openSettingsModal);

    document.getElementById('btn-open-flyer-importer').addEventListener('click', openFlyerModal);

    document.getElementById('btn-open-add-price').addEventListener('click', () => {
      openAddPriceModal();
    });

    document.getElementById('btn-refresh-data').addEventListener('click', () => {
      refreshData({ silent: false });
    });

    // Seed demo data button
    document.getElementById('btn-seed-demo').addEventListener('click', handleSeedDemoClick);

    // Settings modal events
    document.getElementById('settings-form').addEventListener('submit', handleSettingsSubmit);
    document.getElementById('btn-clear-api-key').addEventListener('click', handleClearApiKey);
    document.getElementById('btn-toggle-key-visibility').addEventListener('click', () => {
      const input = document.getElementById('gemini-api-key-input');
      const btn = document.getElementById('btn-toggle-key-visibility');
      if (!input || !btn) return;
      const isHidden = input.type === 'password';
      input.type = isHidden ? 'text' : 'password';
      btn.textContent = isHidden ? 'Ocultar' : 'Mostrar';
    });

    // Flyer importer modal events
    document.getElementById('btn-flyer-open-settings').addEventListener('click', () => {
      openSettingsModal();
    });

    document.getElementById('flyer-file-input').addEventListener('change', handleFlyerFilesSelected);

    document.getElementById('flyer-files-list').addEventListener('click', (e) => {
      const removeBtn = e.target.closest('[data-remove-flyer-file]');
      if (!removeBtn) return;
      const idx = parseInt(removeBtn.dataset.removeFlyerFile, 10);
      if (!Number.isNaN(idx)) {
        state.flyer.files.splice(idx, 1);
        renderSelectedFlyerFiles();
      }
    });

    document.getElementById('btn-analyze-flyer').addEventListener('click', handleAnalyzeFlyer);

    document.getElementById('btn-flyer-back').addEventListener('click', () => {
      setFlyerStep('upload');
    });

    document.getElementById('btn-flyer-cancel-review').addEventListener('click', () => {
      closeModal('flyer-modal');
    });

    document.getElementById('btn-flyer-toggle-all').addEventListener('click', () => {
      const allSelected = state.flyer.extractedItems.every((item) => item.selected);
      state.flyer.extractedItems.forEach((item) => {
        item.selected = !allSelected;
      });
      renderFlyerReviewList();
    });

    document.getElementById('flyer-review-list').addEventListener('change', (e) => {
      const cb = e.target.closest('[data-flyer-toggle]');
      if (cb) {
        const idx = parseInt(cb.dataset.flyerToggle, 10);
        const item = state.flyer.extractedItems[idx];
        if (item) {
          item.selected = cb.checked;
          const card = cb.closest('.flyer-review-item');
          if (card) card.classList.toggle('unchecked', !item.selected);
          updateFlyerReviewCounter();
        }
        return;
      }
      if (e.target.dataset.flyerField) {
        handleFlyerReviewInput(e);
      }
    });

    document.getElementById('flyer-review-list').addEventListener('input', handleFlyerReviewInput);

    document.getElementById('btn-flyer-save').addEventListener('click', handleFlyerBatchSave);

    // Compare: instant search
    const searchInput = document.getElementById('compare-search');
    searchInput.addEventListener('input', (e) => {
      state.compare.search = e.target.value;
      renderCompareTab();
    });

    document.getElementById('btn-clear-search').addEventListener('click', () => {
      state.compare.search = '';
      searchInput.value = '';
      searchInput.focus();
      renderCompareTab();
    });

    // Compare: category chips & product cards
    document.getElementById('compare-category-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-compare-cat]');
      if (!btn) return;
      state.compare.category = btn.dataset.compareCat;
      renderCompareTab();
    });

    document.getElementById('compare-product-list').addEventListener('click', (e) => {
      const card = e.target.closest('[data-open-product]');
      if (card) {
        openProductModal(card.dataset.openProduct);
        return;
      }
      if (e.target.closest('#btn-empty-add-product')) {
        openAddPriceModal('__new__');
        return;
      }
      if (e.target.closest('#btn-empty-reset-filters')) {
        state.compare.search = '';
        state.compare.category = 'Todos';
        searchInput.value = '';
        renderCompareTab();
      }
    });

    // Deals: store chips, category chips, sort buttons, quick add & open modal
    document.getElementById('deals-store-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-deals-store]');
      if (!btn) return;
      state.deals.storeId = btn.dataset.dealsStore;
      renderDealsTab();
    });

    document.getElementById('deals-category-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-deals-cat]');
      if (!btn) return;
      state.deals.category = btn.dataset.dealsCat;
      renderDealsTab();
    });

    document.querySelectorAll('[data-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.deals.sortBy = btn.dataset.sort;
        renderDealsTab();
      });
    });

    document.getElementById('deals-feed').addEventListener('click', (e) => {
      const quickAdd = e.target.closest('[data-quick-add]');
      if (quickAdd) {
        addToList(quickAdd.dataset.quickAdd, 1);
        return;
      }
      const openProd = e.target.closest('[data-open-product]');
      if (openProd) {
        openProductModal(openProd.dataset.openProduct);
        return;
      }
      if (e.target.closest('#btn-reset-deals-filters')) {
        state.deals.storeId = 'all';
        state.deals.category = 'Todas';
        renderDealsTab();
      }
    });

    // Shopping list: toolbar & items
    document.getElementById('list-toolbar-container').addEventListener('click', (e) => {
      if (e.target.closest('#btn-clear-checked')) {
        clearCheckedItems();
      } else if (e.target.closest('#btn-clear-all-list')) {
        clearEntireList();
      }
    });

    document.getElementById('shopping-list-container').addEventListener('click', (e) => {
      if (e.target.closest('#btn-empty-go-compare')) {
        switchTab('compare');
        return;
      }
      if (e.target.closest('#btn-empty-load-sample')) {
        loadSampleList();
        return;
      }
      const incBtn = e.target.closest('[data-qty-inc]');
      if (incBtn) {
        updateItemQty(incBtn.dataset.qtyInc, 1);
        return;
      }
      const decBtn = e.target.closest('[data-qty-dec]');
      if (decBtn) {
        updateItemQty(decBtn.dataset.qtyDec, -1);
        return;
      }
      const remBtn = e.target.closest('[data-remove-item]');
      if (remBtn) {
        removeItemFromList(remBtn.dataset.removeItem);
        return;
      }
      const prodBtn = e.target.closest('[data-open-product]');
      if (prodBtn) {
        openProductModal(prodBtn.dataset.openProduct);
      }
    });

    document.getElementById('shopping-list-container').addEventListener('change', (e) => {
      const cb = e.target.closest('[data-toggle-check]');
      if (cb) {
        toggleItemChecked(cb.dataset.toggleCheck);
      }
    });

    // Product detail modal footer buttons
    document.getElementById('btn-modal-add-list').addEventListener('click', () => {
      if (state.activeProductModalId) {
        addToList(state.activeProductModalId, 1);
      }
    });

    document.getElementById('btn-modal-report-price').addEventListener('click', () => {
      const pid = state.activeProductModalId;
      closeModal('product-modal');
      openAddPriceModal(pid);
    });

    // Add price form interactions
    document.getElementById('add-product-select').addEventListener('change', syncFormWithSelectedProduct);
    document.getElementById('add-price-input').addEventListener('input', updateBasePricePreview);
    document.getElementById('add-unit-select').addEventListener('change', updateBasePricePreview);
    document.getElementById('add-promo-toggle').addEventListener('change', (e) => {
      const wrap = document.getElementById('promo-valid-until-wrap');
      if (wrap) {
        wrap.classList.toggle('hidden', !e.target.checked);
      }
    });
    document.getElementById('add-price-form').addEventListener('submit', handleAddPriceSubmit);

    // Close modals via button, backdrop click, or Escape
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          if (backdrop.id === 'flyer-modal' && (state.flyer.step === 'loading' || state.flyer.isSaving)) {
            return;
          }
          closeModal(backdrop.id);
        }
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeModal('settings-modal');
        closeModal('product-modal');
        closeModal('add-price-modal');
        if (state.flyer.step !== 'loading' && !state.flyer.isSaving) {
          closeModal('flyer-modal');
        }
      }
    });

    // Detectar retorno / queda de internet no celular
    window.addEventListener('offline', () => {
      state.mode = 'local';
      updateConnectionStatusUI();
      showToast('Você está offline — Modo Local ativo');
    });

    window.addEventListener('online', () => {
      if (DB.isCloudConfigured()) {
        refreshData({ silent: true });
      }
    });
  }

  /* =========================================================
     Inicialização & Service Worker (PWA)
     ========================================================= */
  function registerServiceWorker() {
    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Registro silencioso caso SW falhe em ambiente local
      });
    }
  }

  function init() {
    // 1. Carga instantânea a partir do cache/localStorage (zero espera no celular)
    const instantSnap = DB.getInstantLocalSnapshot();
    applySnapshot(instantSnap);

    bindEvents();
    registerServiceWorker();

    // 2. Sincroniza com o Supabase em segundo plano (se configurado e online)
    if (DB.isCloudConfigured() && navigator.onLine !== false) {
      refreshData({ silent: true });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
