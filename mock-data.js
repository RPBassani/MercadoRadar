/* MercadoRadar — Base de Dados Simulada (Fallback Local + Seed Inicial) */
(function (global) {
  'use strict';

  const STORES = [
    {
      id: 'cooper',
      name: 'Cooper',
      shortName: 'CP',
      color: '#0284C7',
      bgLight: '#E0F2FE',
      textColor: '#0369A1',
      city: 'Blumenau'
    },
    {
      id: 'komprao',
      name: 'Komprão',
      shortName: 'KP',
      color: '#EA580C',
      bgLight: '#FFEDD5',
      textColor: '#C2410C',
      city: 'Itajaí'
    },
    {
      id: 'angeloni',
      name: 'Angeloni',
      shortName: 'AN',
      color: '#1E3A8A',
      bgLight: '#DBEAFE',
      textColor: '#1E40AF',
      city: 'Florianópolis'
    },
    {
      id: 'rancho-bom',
      name: 'Rancho Bom',
      shortName: 'RB',
      color: '#15803D',
      bgLight: '#DCFCE7',
      textColor: '#166534',
      city: 'Jaraguá do Sul'
    },
    {
      id: 'condor',
      name: 'Condor',
      shortName: 'CD',
      color: '#DC2626',
      bgLight: '#FEE2E2',
      textColor: '#B91C1C',
      city: 'Joinville'
    }
  ];

  const CATEGORIES = [
    { id: 'Hortifrúti', label: 'Hortifrúti', icon: '🥬' },
    { id: 'Açougue', label: 'Açougue', icon: '🥩' },
    { id: 'Laticínios', label: 'Laticínios', icon: '🥛' },
    { id: 'Mercearia', label: 'Mercearia', icon: '🛒' },
    { id: 'Bebidas', label: 'Bebidas', icon: '🥤' },
    { id: 'Limpeza', label: 'Limpeza', icon: '🧼' }
  ];

  function isoHoursAgo(hours) {
    return new Date(Date.now() - hours * 3600000).toISOString();
  }

  function isoDaysFromNow(days) {
    const d = new Date(Date.now() + days * 86400000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return yyyy + '-' + mm + '-' + dd;
  }

  /**
   * Calcula o preço por unidade base (kg, L ou un) para comparação justa.
   */
  function parseUnitInfo(unit) {
    const raw = String(unit || 'un').trim().toLowerCase().replace(',', '.');

    if (raw === 'kg' || raw === '1kg') return { factor: 1, baseUnit: 'kg' };
    if (raw === 'l' || raw === '1l') return { factor: 1, baseUnit: 'L' };
    if (raw === 'un' || raw === '1un') return { factor: 1, baseUnit: 'un' };

    const kgMatch = raw.match(/^(\d+(?:\.\d+)?)\s*kg$/);
    if (kgMatch) return { factor: parseFloat(kgMatch[1]) || 1, baseUnit: 'kg' };

    const gMatch = raw.match(/^(\d+(?:\.\d+)?)\s*g$/);
    if (gMatch) return { factor: (parseFloat(gMatch[1]) || 1000) / 1000, baseUnit: 'kg' };

    const lMatch = raw.match(/^(\d+(?:\.\d+)?)\s*l$/);
    if (lMatch) return { factor: parseFloat(lMatch[1]) || 1, baseUnit: 'L' };

    const mlMatch = raw.match(/^(\d+(?:\.\d+)?)\s*ml$/);
    if (mlMatch) return { factor: (parseFloat(mlMatch[1]) || 1000) / 1000, baseUnit: 'L' };

    const unMatch = raw.match(/^(\d+(?:\.\d+)?)\s*(?:un|rolos|ovos|pct)$/);
    if (unMatch) return { factor: parseFloat(unMatch[1]) || 1, baseUnit: 'un' };

    return { factor: 1, baseUnit: 'un' };
  }

  function computeBaseUnitPrice(price, unit) {
    const info = parseUnitInfo(unit);
    const baseUnitPrice = Number((price / info.factor).toFixed(2));
    return {
      baseUnitPrice: baseUnitPrice,
      baseUnit: info.baseUnit
    };
  }

  function makeOffer(storeId, price, unit, isPromo, source, hoursAgo, promoDaysLeft) {
    const base = computeBaseUnitPrice(price, unit);
    return {
      storeId: storeId,
      price: Number(price.toFixed(2)),
      unit: unit,
      baseUnitPrice: base.baseUnitPrice,
      baseUnit: base.baseUnit,
      isPromo: Boolean(isPromo),
      promoValidUntil: isPromo && promoDaysLeft ? isoDaysFromNow(promoDaysLeft) : null,
      source: source,
      createdAt: isoHoursAgo(hoursAgo)
    };
  }

  const INITIAL_PRODUCTS = [
    // HORTIFRÚTI
    {
      id: 'banana-caturra',
      name: 'Banana Caturra',
      category: 'Hortifrúti',
      defaultUnit: 'kg',
      offers: [
        makeOffer('rancho-bom', 4.49, 'kg', true, 'Encarte', 2, 3),
        makeOffer('komprao', 4.89, 'kg', false, 'Site', 5),
        makeOffer('condor', 5.19, 'kg', false, 'Encarte', 26),
        makeOffer('cooper', 5.29, 'kg', false, 'Site', 4),
        makeOffer('angeloni', 6.49, 'kg', false, 'Site', 216) // 9 dias (alerta de desatualizado)
      ]
    },
    {
      id: 'tomate-italiano',
      name: 'Tomate Italiano',
      category: 'Hortifrúti',
      defaultUnit: 'kg',
      offers: [
        makeOffer('komprao', 6.99, 'kg', true, 'Encarte', 1, 2),
        makeOffer('rancho-bom', 7.79, 'kg', false, 'Site', 4),
        makeOffer('condor', 7.99, 'kg', true, 'Encarte', 25, 4),
        makeOffer('cooper', 8.49, 'kg', false, 'Site', 6),
        makeOffer('angeloni', 9.90, 'kg', false, 'Site', 52)
      ]
    },
    {
      id: 'batata-monalisa',
      name: 'Batata Monalisa',
      category: 'Hortifrúti',
      defaultUnit: 'kg',
      offers: [
        makeOffer('cooper', 5.49, 'kg', true, 'Encarte', 3, 5),
        makeOffer('rancho-bom', 5.89, 'kg', false, 'Site', 28),
        makeOffer('komprao', 5.99, 'kg', false, 'Site', 5),
        makeOffer('angeloni', 7.29, 'kg', false, 'Site', 30)
      ]
    },

    // AÇOUGUE
    {
      id: 'peito-frango',
      name: 'Peito de Frango sem Osso',
      category: 'Açougue',
      defaultUnit: 'kg',
      offers: [
        makeOffer('komprao', 17.90, 'kg', true, 'Encarte', 2, 4),
        makeOffer('condor', 18.90, 'kg', true, 'Encarte', 4, 3),
        makeOffer('rancho-bom', 19.49, 'kg', false, 'Site', 27),
        makeOffer('cooper', 20.90, 'kg', false, 'Site', 3),
        makeOffer('angeloni', 23.90, 'kg', false, 'Site', 29)
      ]
    },
    {
      id: 'patinho-moido',
      name: 'Patinho Bovino Moído',
      category: 'Açougue',
      defaultUnit: 'kg',
      offers: [
        makeOffer('condor', 36.90, 'kg', true, 'Encarte', 2, 3),
        makeOffer('komprao', 38.50, 'kg', false, 'Site', 5),
        makeOffer('cooper', 39.90, 'kg', false, 'Site', 28),
        makeOffer('angeloni', 44.90, 'kg', false, 'Site', 192) // 8 dias
      ]
    },
    {
      id: 'linguica-toscana',
      name: 'Linguiça Toscana',
      category: 'Açougue',
      defaultUnit: 'kg',
      offers: [
        makeOffer('rancho-bom', 18.90, 'kg', true, 'Encarte', 3, 4),
        makeOffer('komprao', 19.90, 'kg', false, 'Site', 26),
        makeOffer('condor', 20.49, 'kg', false, 'Site', 4),
        makeOffer('cooper', 21.90, 'kg', false, 'Site', 28)
      ]
    },

    // LATICÍNIOS
    {
      id: 'leite-integral',
      name: 'Leite Integral 1L',
      category: 'Laticínios',
      defaultUnit: 'L',
      offers: [
        makeOffer('cooper', 4.39, 'L', true, 'Encarte', 1, 5),
        makeOffer('komprao', 4.59, 'L', true, 'Site', 3, 2),
        makeOffer('rancho-bom', 4.69, 'L', false, 'Site', 5),
        makeOffer('condor', 4.79, 'L', false, 'Encarte', 27),
        makeOffer('angeloni', 5.29, 'L', false, 'Site', 4)
      ]
    },
    {
      id: 'queijo-mussarela',
      name: 'Queijo Mussarela Fatiado 300g',
      category: 'Laticínios',
      defaultUnit: '300g',
      offers: [
        makeOffer('angeloni', 14.90, '300g', true, 'Encarte', 2, 4),
        makeOffer('komprao', 16.49, '300g', false, 'Site', 28),
        makeOffer('cooper', 16.90, '300g', false, 'Site', 5),
        makeOffer('condor', 16.99, '300g', false, 'Site', 30),
        makeOffer('rancho-bom', 17.50, '300g', false, 'Site', 54)
      ]
    },
    {
      id: 'ovos-brancos',
      name: 'Ovos Brancos Grandes (12 un)',
      category: 'Laticínios',
      defaultUnit: '12un',
      offers: [
        makeOffer('rancho-bom', 9.49, '12un', true, 'Encarte', 2, 3),
        makeOffer('komprao', 9.99, '12un', false, 'Site', 4),
        makeOffer('condor', 10.49, '12un', false, 'Site', 26),
        makeOffer('cooper', 10.90, '12un', false, 'Site', 5),
        makeOffer('angeloni', 12.49, '12un', false, 'Site', 29)
      ]
    },

    // MERCEARIA
    {
      id: 'arroz-5kg',
      name: 'Arroz Parboilizado 5kg',
      category: 'Mercearia',
      defaultUnit: '5kg',
      offers: [
        makeOffer('komprao', 24.90, '5kg', true, 'Encarte', 1, 5),
        makeOffer('rancho-bom', 26.90, '5kg', true, 'Encarte', 3, 3),
        makeOffer('condor', 27.49, '5kg', false, 'Site', 26),
        makeOffer('cooper', 27.90, '5kg', false, 'Site', 4),
        makeOffer('angeloni', 31.90, '5kg', false, 'Site', 240) // 10 dias
      ]
    },
    {
      id: 'feijao-preto',
      name: 'Feijão Preto 1kg',
      category: 'Mercearia',
      defaultUnit: 'kg',
      offers: [
        makeOffer('condor', 6.49, 'kg', true, 'Encarte', 2, 4),
        makeOffer('komprao', 6.99, 'kg', false, 'Site', 4),
        makeOffer('rancho-bom', 7.29, 'kg', false, 'Site', 27),
        makeOffer('cooper', 7.69, 'kg', false, 'Site', 5),
        makeOffer('angeloni', 8.49, 'kg', false, 'Site', 52)
      ]
    },
    {
      id: 'azeite-oliva',
      name: 'Azeite de Oliva Extra Virgem 500ml',
      category: 'Mercearia',
      defaultUnit: '500ml',
      offers: [
        makeOffer('angeloni', 36.90, '500ml', true, 'Encarte', 2, 6),
        makeOffer('komprao', 39.90, '500ml', true, 'Site', 3, 3),
        makeOffer('condor', 40.90, '500ml', false, 'Site', 28),
        makeOffer('rancho-bom', 41.90, '500ml', false, 'Site', 29),
        makeOffer('cooper', 42.90, '500ml', false, 'Site', 5)
      ]
    },
    {
      id: 'cafe-500g',
      name: 'Café Torrado e Moído 500g',
      category: 'Mercearia',
      defaultUnit: '500g',
      offers: [
        makeOffer('cooper', 19.90, '500g', true, 'Encarte', 2, 4),
        makeOffer('komprao', 21.50, '500g', false, 'Site', 5),
        makeOffer('condor', 21.90, '500g', false, 'Site', 27),
        makeOffer('rancho-bom', 22.49, '500g', false, 'Site', 29),
        makeOffer('angeloni', 24.90, '500g', false, 'Site', 4)
      ]
    },

    // BEBIDAS
    {
      id: 'refrigerante-cola-2l',
      name: 'Refrigerante Cola 2L',
      category: 'Bebidas',
      defaultUnit: '2L',
      offers: [
        makeOffer('condor', 8.49, '2L', true, 'Encarte', 1, 3),
        makeOffer('komprao', 8.99, '2L', false, 'Site', 4),
        makeOffer('rancho-bom', 9.49, '2L', false, 'Site', 26),
        makeOffer('cooper', 9.79, '2L', false, 'Site', 5),
        makeOffer('angeloni', 10.49, '2L', false, 'Site', 28)
      ]
    },
    {
      id: 'suco-laranja-1l',
      name: 'Suco de Laranja Integral 1L',
      category: 'Bebidas',
      defaultUnit: 'L',
      offers: [
        makeOffer('angeloni', 10.90, 'L', true, 'Encarte', 2, 4),
        makeOffer('komprao', 11.90, 'L', false, 'Site', 5),
        makeOffer('cooper', 12.49, 'L', false, 'Site', 28),
        makeOffer('condor', 12.90, 'L', false, 'Site', 53)
      ]
    },
    {
      id: 'agua-mineral-15l',
      name: 'Água Mineral sem Gás 1,5L',
      category: 'Bebidas',
      defaultUnit: '1,5L',
      offers: [
        makeOffer('rancho-bom', 2.49, '1,5L', true, 'Encarte', 3, 5),
        makeOffer('komprao', 2.79, '1,5L', false, 'Site', 4),
        makeOffer('cooper', 2.99, '1,5L', false, 'Site', 27),
        makeOffer('angeloni', 3.49, '1,5L', false, 'Site', 29)
      ]
    },

    // LIMPEZA
    {
      id: 'detergente-500ml',
      name: 'Detergente Líquido Neutro 500ml',
      category: 'Limpeza',
      defaultUnit: '500ml',
      offers: [
        makeOffer('komprao', 2.19, '500ml', true, 'Encarte', 2, 4),
        makeOffer('rancho-bom', 2.49, '500ml', false, 'Site', 4),
        makeOffer('condor', 2.59, '500ml', false, 'Site', 27),
        makeOffer('cooper', 2.69, '500ml', false, 'Site', 5),
        makeOffer('angeloni', 2.99, '500ml', false, 'Site', 54)
      ]
    },
    {
      id: 'sabao-po-16kg',
      name: 'Sabão em Pó 1,6kg',
      category: 'Limpeza',
      defaultUnit: '1,6kg',
      offers: [
        makeOffer('cooper', 17.90, '1,6kg', true, 'Encarte', 2, 5),
        makeOffer('condor', 19.49, '1,6kg', true, 'Site', 4, 3),
        makeOffer('komprao', 19.90, '1,6kg', false, 'Site', 26),
        makeOffer('rancho-bom', 20.90, '1,6kg', false, 'Site', 29),
        makeOffer('angeloni', 23.49, '1,6kg', false, 'Site', 5)
      ]
    },
    {
      id: 'papel-higienico-12',
      name: 'Papel Higiênico Folha Dupla 12 rolos',
      category: 'Limpeza',
      defaultUnit: '12un',
      offers: [
        makeOffer('condor', 16.90, '12un', true, 'Encarte', 2, 4),
        makeOffer('komprao', 17.90, '12un', false, 'Site', 4),
        makeOffer('cooper', 19.49, '12un', false, 'Site', 28),
        makeOffer('angeloni', 21.90, '12un', false, 'Site', 30)
      ]
    }
  ];

  // Itens sugeridos para o botão "Testar com lista de exemplo" na aba Minha Lista
  const SAMPLE_LIST_IDS = [
    { productId: 'banana-caturra', qty: 2 },
    { productId: 'peito-frango', qty: 1 },
    { productId: 'leite-integral', qty: 4 },
    { productId: 'arroz-5kg', qty: 1 },
    { productId: 'feijao-preto', qty: 2 },
    { productId: 'azeite-oliva', qty: 1 },
    { productId: 'sabao-po-16kg', qty: 1 }
  ];

  global.MERCADO_RADAR_DATA = {
    STORES: STORES,
    CATEGORIES: CATEGORIES,
    INITIAL_PRODUCTS: INITIAL_PRODUCTS,
    SAMPLE_LIST_IDS: SAMPLE_LIST_IDS,
    computeBaseUnitPrice: computeBaseUnitPrice,
    parseUnitInfo: parseUnitInfo
  };
})(window);
