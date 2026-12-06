/* =========================================================
   MercadoRadar — Configuração do Supabase (Stage 2)
   =========================================================
   Substitua os valores abaixo pelas credenciais do seu projeto
   em: Supabase Dashboard -> Settings -> API.
   Enquanto mantiver os placeholders, o app roda em Modo Local
   (mock-data.js + localStorage) sem erros.
   ========================================================= */
(function (global) {
  'use strict';

const SUPABASE_URL = 'https://zgimgfqqibuarlkxhfux.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_Liw7amOu-JVqDJ2XZc1kpQ_9hKtYenB';

  function isValidConfig(url, key) {
    if (!url || !key) return false;
    const u = String(url).trim();
    const k = String(key).trim();
    if (!u.startsWith('https://') && !u.startsWith('http://')) return false;
    if (
      u.includes('SEU-PROJETO') ||
      u.includes('YOUR_SUPABASE') ||
      u.includes('example.supabase.co')
    ) {
      return false;
    }
    if (
      k.includes('SUA-CHAVE') ||
      k.includes('YOUR_SUPABASE') ||
      k.length < 20
    ) {
      return false;
    }
    return true;
  }

  const hasValidCredentials = isValidConfig(SUPABASE_URL, SUPABASE_ANON_KEY);
  const sdkAvailable = Boolean(
    global.supabase && typeof global.supabase.createClient === 'function'
  );

  let client = null;
  if (hasValidCredentials && sdkAvailable) {
    try {
      client = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    } catch (err) {
      console.warn('[MercadoRadar] Falha ao inicializar cliente Supabase:', err);
      client = null;
    }
  }

  global.supabaseClient = client;
  global.MERCADO_RADAR_SUPABASE = {
    SUPABASE_URL: SUPABASE_URL,
    SUPABASE_ANON_KEY: SUPABASE_ANON_KEY,
    isConfigured: Boolean(client),
    getClient: function () {
      return global.supabaseClient;
    }
  };
})(window);
