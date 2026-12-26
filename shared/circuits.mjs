// Catálogo completo das 27 pistas oficiais do F1 25 (24 oficiais + 3 invertidas),
// com aliases PT/EN para detecção automática pela IA no canto superior esquerdo da tela.

export const CIRCUITS_CATALOG = Object.freeze([
  // 24 pistas oficiais da temporada 2025
  Object.freeze({
    id: 'australia-melbourne', code: 'AUS', slug: 'melbourne', shortName: 'Austrália (Melbourne)', name: 'Melbourne', grandPrix: 'GP da Austrália', country: 'Austrália', flag: '🇦🇺', isInverted: false,
    aliases: ['Austrália', 'Australia', 'Australian Grand Prix', 'GP da Austrália', 'Melbourne', 'Albert Park']
  }),
  Object.freeze({
    id: 'china-shanghai', code: 'CHN', slug: 'shanghai', shortName: 'China (Xangai)', name: 'Xangai', grandPrix: 'GP da China', country: 'China', flag: '🇨🇳', isInverted: false,
    aliases: ['China', 'Chinese Grand Prix', 'GP da China', 'Xangai', 'Shanghai']
  }),
  Object.freeze({
    id: 'japan-suzuka', code: 'JPN', slug: 'suzuka', shortName: 'Japão (Suzuka)', name: 'Suzuka', grandPrix: 'GP do Japão', country: 'Japão', flag: '🇯🇵', isInverted: false,
    aliases: ['Japão', 'Japan', 'Japanese Grand Prix', 'GP do Japão', 'Suzuka']
  }),
  Object.freeze({
    id: 'bahrain-sakhir', code: 'BHR', slug: 'sakhir', shortName: 'Bahrein (Sakhir)', name: 'Sakhir', grandPrix: 'GP do Bahrein', country: 'Bahrein', flag: '🇧🇭', isInverted: false,
    aliases: ['Bahrein', 'Bahrain', 'Bahrain Grand Prix', 'GP do Bahrein', 'Sakhir']
  }),
  Object.freeze({
    id: 'saudi-jeddah', code: 'SAU', slug: 'jeddah', shortName: 'Arábia Saudita (Jeddah)', name: 'Jeddah', grandPrix: 'GP da Arábia Saudita', country: 'Arábia Saudita', flag: '🇸🇦', isInverted: false,
    aliases: ['Arábia Saudita', 'Saudi Arabia', 'Saudi Arabian Grand Prix', 'GP da Arábia Saudita', 'Jeddah', 'Jidá']
  }),
  Object.freeze({
    id: 'usa-miami', code: 'MIA', slug: 'miami', shortName: 'Miami', name: 'Miami', grandPrix: 'GP de Miami', country: 'Estados Unidos', flag: '🇺🇸', isInverted: false,
    aliases: ['Miami', 'Miami Grand Prix', 'GP de Miami']
  }),
  Object.freeze({
    id: 'italy-imola', code: 'IMO', slug: 'imola', shortName: 'Imola', name: 'Imola', grandPrix: 'GP de Imola', country: 'Itália', flag: '🇮🇹', isInverted: false,
    aliases: ['Imola', 'Emilia Romagna', 'Emília-Romanha', 'Emilia Romagna Grand Prix', 'GP da Emília-Romanha', 'GP de Imola']
  }),
  Object.freeze({
    id: 'monaco-monte-carlo', code: 'MCO', slug: 'monaco', shortName: 'Mônaco', name: 'Mônaco', grandPrix: 'GP de Mônaco', country: 'Mônaco', flag: '🇲🇨', isInverted: false,
    aliases: ['Mônaco', 'Monaco', 'Monaco Grand Prix', 'GP de Mônaco', 'Monte Carlo']
  }),
  Object.freeze({
    id: 'spain-barcelona', code: 'ESP', slug: 'barcelona', shortName: 'Espanha (Barcelona)', name: 'Barcelona', grandPrix: 'GP da Espanha', country: 'Espanha', flag: '🇪🇸', isInverted: false,
    aliases: ['Espanha', 'Spain', 'Spanish Grand Prix', 'GP da Espanha', 'Barcelona', 'Catalunya', 'Catalunha']
  }),
  Object.freeze({
    id: 'canada-montreal', code: 'CAN', slug: 'montreal', shortName: 'Canadá (Montreal)', name: 'Montreal', grandPrix: 'GP do Canadá', country: 'Canadá', flag: '🇨🇦', isInverted: false,
    aliases: ['Canadá', 'Canada', 'Canadian Grand Prix', 'GP do Canadá', 'Montreal', 'Gilles Villeneuve']
  }),
  Object.freeze({
    id: 'austria-spielberg', code: 'AUT', slug: 'spielberg', shortName: 'Áustria (Red Bull Ring)', name: 'Red Bull Ring', grandPrix: 'GP da Áustria', country: 'Áustria', flag: '🇦🇹', isInverted: false,
    aliases: ['Áustria', 'Austria', 'Austrian Grand Prix', 'GP da Áustria', 'Red Bull Ring', 'Spielberg']
  }),
  Object.freeze({
    id: 'uk-silverstone', code: 'GBR', slug: 'silverstone', shortName: 'Reino Unido (Silverstone)', name: 'Silverstone', grandPrix: 'GP do Reino Unido', country: 'Reino Unido', flag: '🇬🇧', isInverted: false,
    aliases: ['Reino Unido', 'Grã-Bretanha', 'Great Britain', 'British Grand Prix', 'GP da Grã-Bretanha', 'GP do Reino Unido', 'Silverstone']
  }),
  Object.freeze({
    id: 'belgium-spa', code: 'BEL', slug: 'spa-francorchamps', shortName: 'Bélgica (Spa-Francorchamps)', name: 'Spa-Francorchamps', grandPrix: 'GP da Bélgica', country: 'Bélgica', flag: '🇧🇪', isInverted: false,
    aliases: ['Bélgica', 'Belgium', 'Belgian Grand Prix', 'GP da Bélgica', 'Spa', 'Spa-Francorchamps']
  }),
  Object.freeze({
    id: 'hungary-budapest', code: 'HUN', slug: 'hungaroring', shortName: 'Hungria (Hungaroring)', name: 'Hungaroring', grandPrix: 'GP da Hungria', country: 'Hungria', flag: '🇭🇺', isInverted: false,
    aliases: ['Hungria', 'Hungary', 'Hungarian Grand Prix', 'GP da Hungria', 'Hungaroring', 'Budapeste', 'Budapest']
  }),
  Object.freeze({
    id: 'netherlands-zandvoort', code: 'NLD', slug: 'zandvoort', shortName: 'Países Baixos (Zandvoort)', name: 'Zandvoort', grandPrix: 'GP dos Países Baixos', country: 'Países Baixos', flag: '🇳🇱', isInverted: false,
    aliases: ['Países Baixos', 'Holanda', 'Netherlands', 'Dutch Grand Prix', 'GP dos Países Baixos', 'GP da Holanda', 'Zandvoort']
  }),
  Object.freeze({
    id: 'italy-monza', code: 'ITA', slug: 'monza', shortName: 'Monza', name: 'Monza', grandPrix: 'GP de Monza', country: 'Itália', flag: '🇮🇹', isInverted: false,
    aliases: ['Monza', 'Itália', 'Italy', 'Italian Grand Prix', 'GP da Itália', 'GP de Monza']
  }),
  Object.freeze({
    id: 'azerbaijan-baku', code: 'AZE', slug: 'baku', shortName: 'Azerbaijão (Baku)', name: 'Baku', grandPrix: 'GP do Azerbaijão', country: 'Azerbaijão', flag: '🇦🇿', isInverted: false,
    aliases: ['Azerbaijão', 'Azerbaijan', 'Azerbaijan Grand Prix', 'GP do Azerbaijão', 'Baku']
  }),
  Object.freeze({
    id: 'singapore-marina-bay', code: 'SGP', slug: 'singapore', shortName: 'Singapura', name: 'Marina Bay', grandPrix: 'GP de Singapura', country: 'Singapura', flag: '🇸🇬', isInverted: false,
    aliases: ['Singapura', 'Cingapura', 'Singapore', 'Singapore Grand Prix', 'GP de Singapura', 'Marina Bay']
  }),
  Object.freeze({
    id: 'usa-austin', code: 'EUA', slug: 'austin', shortName: 'Austin', name: 'Austin', grandPrix: 'GP de Austin', country: 'Estados Unidos', flag: '🇺🇸', isInverted: false,
    aliases: ['Austin', 'Estados Unidos', 'United States', 'United States Grand Prix', 'USA', 'COTA', 'GP dos Estados Unidos', 'Texas']
  }),
  Object.freeze({
    id: 'mexico-city', code: 'MEX', slug: 'mexico-city', shortName: 'México', name: 'Cidade do México', grandPrix: 'GP do México', country: 'México', flag: '🇲🇽', isInverted: false,
    aliases: ['México', 'Mexico', 'Mexico City', 'Mexico City Grand Prix', 'Mexican Grand Prix', 'GP do México', 'GP da Cidade do México', 'Hermanos Rodríguez']
  }),
  Object.freeze({
    id: 'brazil-interlagos', code: 'BRA', slug: 'interlagos', shortName: 'Brasil (Interlagos)', name: 'Interlagos', grandPrix: 'GP do Brasil', country: 'Brasil', flag: '🇧🇷', isInverted: false,
    aliases: ['Brasil', 'Brazil', 'São Paulo', 'Sao Paulo', 'São Paulo Grand Prix', 'Brazilian Grand Prix', 'GP de São Paulo', 'GP do Brasil', 'Interlagos']
  }),
  Object.freeze({
    id: 'usa-las-vegas', code: 'VGS', slug: 'las-vegas', shortName: 'Las Vegas', name: 'Las Vegas', grandPrix: 'GP de Las Vegas', country: 'Estados Unidos', flag: '🇺🇸', isInverted: false,
    aliases: ['Las Vegas', 'Las Vegas Grand Prix', 'GP de Las Vegas', 'Vegas']
  }),
  Object.freeze({
    id: 'qatar-lusail', code: 'QAT', slug: 'lusail', shortName: 'Catar (Lusail)', name: 'Lusail', grandPrix: 'GP do Catar', country: 'Catar', flag: '🇶🇦', isInverted: false,
    aliases: ['Catar', 'Qatar', 'Qatar Grand Prix', 'GP do Catar', 'Lusail', 'Losail']
  }),
  Object.freeze({
    id: 'uae-yas-marina', code: 'EAU', slug: 'yas-marina', shortName: 'Abu Dhabi (Yas Marina)', name: 'Yas Marina', grandPrix: 'GP de Abu Dhabi', country: 'Emirados Árabes Unidos', flag: '🇦🇪', isInverted: false,
    aliases: ['Abu Dhabi', 'Abu Dhabi Grand Prix', 'GP de Abu Dhabi', 'Yas Marina']
  }),

  // 3 pistas invertidas oficiais do F1 25
  Object.freeze({
    id: 'austria-spielberg-reverse', code: 'AUT', slug: 'spielberg-reverse', shortName: 'Áustria Invertida (Red Bull Ring)', name: 'Red Bull Ring Invertido', grandPrix: 'GP da Áustria Invertida', country: 'Áustria', flag: '🇦🇹', isInverted: true,
    aliases: ['Áustria Invertida', 'Áustria (Invertido)', 'Austria Reverse', 'Austrian Grand Prix Reverse', 'Red Bull Ring Reverse', 'Spielberg Reverse', 'GP da Áustria Invertida']
  }),
  Object.freeze({
    id: 'uk-silverstone-reverse', code: 'GBR', slug: 'silverstone-reverse', shortName: 'Reino Unido Invertida (Silverstone)', name: 'Silverstone Invertido', grandPrix: 'GP do Reino Unido Invertida', country: 'Reino Unido', flag: '🇬🇧', isInverted: true,
    aliases: ['Reino Unido Invertida', 'Grã-Bretanha Invertida', 'Great Britain Reverse', 'British Grand Prix Reverse', 'Silverstone Reverse', 'Silverstone (Invertido)', 'GP do Reino Unido Invertida']
  }),
  Object.freeze({
    id: 'netherlands-zandvoort-reverse', code: 'NLD', slug: 'zandvoort-reverse', shortName: 'Países Baixos Invertida (Zandvoort)', name: 'Zandvoort Invertido', grandPrix: 'GP dos Países Baixos Invertida', country: 'Países Baixos', flag: '🇳🇱', isInverted: true,
    aliases: ['Países Baixos Invertida', 'Holanda Invertida', 'Netherlands Reverse', 'Dutch Grand Prix Reverse', 'Zandvoort Reverse', 'Zandvoort (Invertido)', 'GP dos Países Baixos Invertida']
  })
]);

export const OFFICIAL_SEASON_24_IDS = Object.freeze(
  CIRCUITS_CATALOG.filter((c) => !c.isInverted).map((c) => c.id)
);

export const CIRCUITS_BY_ID = Object.freeze(
  Object.fromEntries(CIRCUITS_CATALOG.map((circuit) => [circuit.id, circuit]))
);

export function getCircuitShortCode(circuitOrId) {
  const id = typeof circuitOrId === 'string' ? circuitOrId : circuitOrId?.id;
  if (id && CIRCUITS_BY_ID[id]?.code) {
    return CIRCUITS_BY_ID[id].code;
  }
  if (circuitOrId && typeof circuitOrId === 'object' && circuitOrId.code) {
    return String(circuitOrId.code).toUpperCase().slice(0, 3);
  }
  const fallback = String(circuitOrId?.shortName || circuitOrId?.country || circuitOrId?.name || id || 'GP')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z]/g, '')
    .toUpperCase();
  return (fallback || 'GP').slice(0, 3);
}
