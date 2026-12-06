/* =========================================================
   MercadoRadar — Leitor de Encartes com IA (Gemini 2.5 Flash)
   ========================================================= */
(function (global) {
  'use strict';

  const API_KEY_STORAGE = 'mr_gemini_api_key';
  const GEMINI_MODEL = 'gemini-2.5-flash';
  const GEMINI_ENDPOINT =
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    GEMINI_MODEL +
    ':generateContent';

  const ACCEPTED_MIME_TYPES = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/pdf'
  ];

  const VALID_CATEGORIES = [
    'Hortifrúti',
    'Açougue',
    'Laticínios',
    'Mercearia',
    'Bebidas',
    'Limpeza'
  ];

  const MAX_FILE_SIZE_BYTES = 18 * 1024 * 1024; // 18 MB por arquivo (limite seguro inline_data)

  /* =========================================================
     Gestão da Chave da API (localStorage)
     ========================================================= */
  function getApiKey() {
    try {
      return (localStorage.getItem(API_KEY_STORAGE) || '').trim();
    } catch (_) {
      return '';
    }
  }

  function setApiKey(key) {
    try {
      const clean = String(key || '').trim();
      if (clean) {
        localStorage.setItem(API_KEY_STORAGE, clean);
      } else {
        localStorage.removeItem(API_KEY_STORAGE);
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function clearApiKey() {
    try {
      localStorage.removeItem(API_KEY_STORAGE);
    } catch (_) {
      // Ignora erro de storage
    }
  }

  function hasApiKey() {
    return getApiKey().length > 0;
  }

  /* =========================================================
     Utilitários de Arquivo e Normalização
     ========================================================= */
  function isSupportedFile(file) {
    if (!file) return false;
    if (ACCEPTED_MIME_TYPES.includes(file.type)) return true;
    const lower = String(file.name || '').toLowerCase();
    return (
      lower.endsWith('.jpg') ||
      lower.endsWith('.jpeg') ||
      lower.endsWith('.png') ||
      lower.endsWith('.webp') ||
      lower.endsWith('.pdf')
    );
  }

  function resolveMimeType(file) {
    if (file.type && ACCEPTED_MIME_TYPES.includes(file.type)) {
      return file.type;
    }
    const lower = String(file.name || '').toLowerCase();
    if (lower.endsWith('.pdf')) return 'application/pdf';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    return 'image/jpeg';
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const commaIdx = result.indexOf(',');
        const base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
        resolve({
          mime_type: resolveMimeType(file),
          data: base64
        });
      };
      reader.onerror = () => {
        reject(new Error('Não foi possível ler o arquivo "' + file.name + '".'));
      };
      reader.readAsDataURL(file);
    });
  }

  function normalizeCategory(rawCategory) {
    const clean = String(rawCategory || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();

    if (clean.includes('horti') || clean.includes('fruta') || clean.includes('verdura') || clean.includes('legume')) {
      return 'Hortifrúti';
    }
    if (clean.includes('acougue') || clean.includes('carne') || clean.includes('ave') || clean.includes('peixe') || clean.includes('frango')) {
      return 'Açougue';
    }
    if (clean.includes('laticin') || clean.includes('frio') || clean.includes('leite') || clean.includes('queijo') || clean.includes('ovo')) {
      return 'Laticínios';
    }
    if (clean.includes('bebida') || clean.includes('suco') || clean.includes('refrigerante') || clean.includes('cerveja') || clean.includes('agua')) {
      return 'Bebidas';
    }
    if (clean.includes('limpeza') || clean.includes('higiene') || clean.includes('sabao') || clean.includes('detergente')) {
      return 'Limpeza';
    }
    return 'Mercearia';
  }

  function parseNumericPrice(val) {
    if (typeof val === 'number') {
      return Number.isFinite(val) ? Number(val.toFixed(2)) : NaN;
    }
    let cleaned = String(val || '').replace(/[^\d.,]/g, '');
    if (cleaned.includes(',') && cleaned.includes('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(',', '.');
    }
    const num = parseFloat(cleaned);
    return Number.isFinite(num) ? Number(num.toFixed(2)) : NaN;
  }

  function normalizeValidUntil(rawDate, defaultValidUntil) {
    const str = String(rawDate || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
      return str;
    }
    // Tenta converter DD/MM/YYYY
    const brMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (brMatch) {
      return brMatch[3] + '-' + brMatch[2] + '-' + brMatch[1];
    }
    return defaultValidUntil || null;
  }

  function buildExtractionPrompt(marketName) {
    const currentYear = new Date().getFullYear();
    const todayIso = new Date().toISOString().slice(0, 10);

    return [
      'Você é um especialista em leitura de encartes e tabloides de supermercados brasileiros.',
      'Analise todas as imagens/páginas do encarte anexado' + (marketName ? ' (supermercado: ' + marketName + ')' : '') + ' e extraia TODOS os produtos em oferta visíveis.',
      '',
      'Retorne EXCLUSIVAMENTE um JSON válido contendo um array de objetos com exatamente estas propriedades:',
      '- "name": string — Nome limpo e padronizado do produto em português do Brasil, incluindo marca e peso/volume quando constar no encarte (ex.: "Banana Caturra", "Leite Integral Tirol 1L", "Arroz Branco 5kg"). Não inclua o preço no nome.',
      '- "category": string — Deve ser EXATAMENTE uma destas 6 opções: "Hortifrúti", "Açougue", "Laticínios", "Mercearia", "Bebidas", "Limpeza".',
      '- "price": number — Preço promocional em reais como número decimal com ponto (ex.: 5.99). Se houver preço de clube/app e preço normal, use o menor preço promocional destacado.',
      '- "unit": string — Unidade de venda correspondente ao preço (ex.: "kg", "L", "un", "500g", "5kg", "12un", "250ml", "300g", "2L", "1,5L", "1,6kg"). Se for vendido por quilo, use "kg". Se for embalagem de peso/volume específico, informe o peso/volume (ex.: "500g", "5kg", "1L" -> "L").',
      '- "promo_valid_until": string ou null — Data final de validade da promoção no formato "YYYY-MM-DD" caso esteja visível no encarte (considere hoje ' + todayIso + ' e o ano ' + currentYear + ' se o encarte mostrar apenas dia/mês). Caso não seja possível identificar a data, retorne null.',
      '',
      'Regras importantes:',
      '1. Ignore textos institucionais, endereços, slogans ou itens sem preço legível.',
      '2. Não invente produtos nem preços.',
      '3. Se nenhum produto com preço for encontrado, retorne um array vazio [].'
    ].join('\n');
  }

  function extractJsonPayload(rawText) {
    let text = String(rawText || '').trim();
    // Remove eventuais blocos markdown ```json ... ```
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      // Tenta recuperar o primeiro array JSON dentro da resposta
      const start = text.indexOf('[');
      const end = text.lastIndexOf(']');
      if (start >= 0 && end > start) {
        parsed = JSON.parse(text.slice(start, end + 1));
      } else {
        throw new Error('A IA retornou uma resposta em formato inesperado (JSON inválido). Tente novamente.');
      }
    }

    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.items)) return parsed.items;
    if (parsed && Array.isArray(parsed.ofertas)) return parsed.ofertas;
    if (parsed && Array.isArray(parsed.products)) return parsed.products;

    throw new Error('A resposta da IA não contém uma lista de ofertas válida.');
  }

  /* =========================================================
     Chamada Principal à API REST do Gemini 2.5 Flash
     ========================================================= */
  async function analyzeFlyerFiles(files, options) {
    const opts = options || {};
    const apiKey = getApiKey();

    if (!apiKey) {
      const err = new Error(
        'Chave da API Gemini não configurada. Abra as Configurações (⚙️) no topo e informe sua chave do Google AI Studio.'
      );
      err.code = 'MISSING_API_KEY';
      throw err;
    }

    const fileList = Array.from(files || []);
    if (fileList.length === 0) {
      throw new Error('Selecione ao menos uma imagem ou PDF de encarte para analisar.');
    }

    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      if (!isSupportedFile(f)) {
        throw new Error(
          'Formato não suportado: "' + f.name + '". Use JPG, PNG, WebP ou PDF.'
        );
      }
      if (f.size > MAX_FILE_SIZE_BYTES) {
        throw new Error(
          'O arquivo "' + f.name + '" excede 18 MB. Envie uma imagem ou PDF menor.'
        );
      }
    }

    // Converte todos os arquivos em Base64 em paralelo
    const inlineFiles = await Promise.all(fileList.map(fileToBase64));

    const parts = [{ text: buildExtractionPrompt(opts.marketName) }];
    inlineFiles.forEach((item) => {
      parts.push({
        inline_data: {
          mime_type: item.mime_type,
          data: item.data
        }
      });
    });

    const requestBody = {
      contents: [
        {
          role: 'user',
          parts: parts
        }
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.1
      }
    };

    let response;
    try {
      response = await fetch(
        GEMINI_ENDPOINT + '?key=' + encodeURIComponent(apiKey),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(requestBody)
        }
      );
    } catch (_) {
      throw new Error(
        'Falha de conexão com a API Gemini. Verifique sua internet e tente novamente.'
      );
    }

    let jsonRes = null;
    try {
      jsonRes = await response.json();
    } catch (_) {
      jsonRes = null;
    }

    if (!response.ok) {
      const apiMsg =
        jsonRes && jsonRes.error && jsonRes.error.message
          ? jsonRes.error.message
          : '';

      if (response.status === 400 || response.status === 401 || response.status === 403) {
        throw new Error(
          'Chave da API Gemini inválida ou sem permissão. Verifique em Configurações (⚙️).' +
            (apiMsg ? ' (' + apiMsg + ')' : '')
        );
      }
      if (response.status === 429) {
        throw new Error(
          'Limite de requisições da API Gemini atingido (cota). Aguarde alguns instantes e tente novamente.'
        );
      }
      if (response.status === 413) {
        throw new Error(
          'Os arquivos enviados são muito grandes para a API. Tente enviar menos páginas por vez.'
        );
      }
      throw new Error(
        'Erro na API Gemini (' + response.status + ')' + (apiMsg ? ': ' + apiMsg : '.')
      );
    }

    const candidate =
      jsonRes &&
      Array.isArray(jsonRes.candidates) &&
      jsonRes.candidates.length > 0
        ? jsonRes.candidates[0]
        : null;

    const rawText =
      candidate &&
      candidate.content &&
      Array.isArray(candidate.content.parts)
        ? candidate.content.parts
            .map((p) => (p && typeof p.text === 'string' ? p.text : ''))
            .join('\n')
            .trim()
        : '';

    if (!rawText) {
      throw new Error(
        'A IA não retornou conteúdo legível para este encarte. Tente uma imagem mais nítida.'
      );
    }

    const rawItems = extractJsonPayload(rawText);

    const sanitized = rawItems
      .map((item, idx) => {
        if (!item || typeof item !== 'object') return null;
        const name = String(item.name || '').trim();
        const price = parseNumericPrice(item.price);
        if (name.length < 2 || !Number.isFinite(price) || price <= 0) {
          return null;
        }
        const unit = String(item.unit || 'un').trim() || 'un';
        const category = normalizeCategory(item.category);
        const promoValidUntil = normalizeValidUntil(
          item.promo_valid_until,
          opts.defaultValidUntil
        );

        return {
          tempId: 'flyer-' + idx + '-' + Date.now().toString(36),
          selected: true,
          name: name,
          category: category,
          price: price,
          unit: unit,
          promo_valid_until: promoValidUntil
        };
      })
      .filter(Boolean);

    if (sanitized.length === 0) {
      throw new Error(
        'Nenhuma oferta com preço legível foi identificada neste encarte. Tente uma foto mais nítida ou com melhor iluminação.'
      );
    }

    return sanitized;
  }

  global.MercadoRadarFlyerReader = {
    API_KEY_STORAGE: API_KEY_STORAGE,
    VALID_CATEGORIES: VALID_CATEGORIES,
    ACCEPTED_MIME_TYPES: ACCEPTED_MIME_TYPES,
    getApiKey: getApiKey,
    setApiKey: setApiKey,
    clearApiKey: clearApiKey,
    hasApiKey: hasApiKey,
    isSupportedFile: isSupportedFile,
    analyzeFlyerFiles: analyzeFlyerFiles
  };
})(window);
