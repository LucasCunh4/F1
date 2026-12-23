// Catálogo completo das 27 pistas oficiais do F1 25 (24 oficiais + 3 invertidas).
// Não impõe ordem fixa ao campeonato: o criador escolhe e reordena livremente.

export const CIRCUITS_CATALOG = Object.freeze([
  // 24 pistas oficiais da temporada 2025
  Object.freeze({ id: 'australia-melbourne', slug: 'melbourne', shortName: 'Austrália (Melbourne)', name: 'Melbourne', grandPrix: 'GP da Austrália', country: 'Austrália', flag: '🇦🇺', isInverted: false }),
  Object.freeze({ id: 'china-shanghai', slug: 'shanghai', shortName: 'China (Xangai)', name: 'Xangai', grandPrix: 'GP da China', country: 'China', flag: '🇨🇳', isInverted: false }),
  Object.freeze({ id: 'japan-suzuka', slug: 'suzuka', shortName: 'Japão (Suzuka)', name: 'Suzuka', grandPrix: 'GP do Japão', country: 'Japão', flag: '🇯🇵', isInverted: false }),
  Object.freeze({ id: 'bahrain-sakhir', slug: 'sakhir', shortName: 'Bahrein (Sakhir)', name: 'Sakhir', grandPrix: 'GP do Bahrein', country: 'Bahrein', flag: '🇧🇭', isInverted: false }),
  Object.freeze({ id: 'saudi-jeddah', slug: 'jeddah', shortName: 'Arábia Saudita (Jeddah)', name: 'Jeddah', grandPrix: 'GP da Arábia Saudita', country: 'Arábia Saudita', flag: '🇸🇦', isInverted: false }),
  Object.freeze({ id: 'usa-miami', slug: 'miami', shortName: 'Miami', name: 'Miami', grandPrix: 'GP de Miami', country: 'Estados Unidos', flag: '🇺🇸', isInverted: false }),
  Object.freeze({ id: 'italy-imola', slug: 'imola', shortName: 'Imola', name: 'Imola', grandPrix: 'GP de Imola', country: 'Itália', flag: '🇮🇹', isInverted: false }),
  Object.freeze({ id: 'monaco-monte-carlo', slug: 'monaco', shortName: 'Mônaco', name: 'Mônaco', grandPrix: 'GP de Mônaco', country: 'Mônaco', flag: '🇲🇨', isInverted: false }),
  Object.freeze({ id: 'spain-barcelona', slug: 'barcelona', shortName: 'Espanha (Barcelona)', name: 'Barcelona', grandPrix: 'GP da Espanha', country: 'Espanha', flag: '🇪🇸', isInverted: false }),
  Object.freeze({ id: 'canada-montreal', slug: 'montreal', shortName: 'Canadá (Montreal)', name: 'Montreal', grandPrix: 'GP do Canadá', country: 'Canadá', flag: '🇨🇦', isInverted: false }),
  Object.freeze({ id: 'austria-spielberg', slug: 'spielberg', shortName: 'Áustria (Red Bull Ring)', name: 'Red Bull Ring', grandPrix: 'GP da Áustria', country: 'Áustria', flag: '🇦🇹', isInverted: false }),
  Object.freeze({ id: 'uk-silverstone', slug: 'silverstone', shortName: 'Reino Unido (Silverstone)', name: 'Silverstone', grandPrix: 'GP do Reino Unido', country: 'Reino Unido', flag: '🇬🇧', isInverted: false }),
  Object.freeze({ id: 'belgium-spa', slug: 'spa-francorchamps', shortName: 'Bélgica (Spa-Francorchamps)', name: 'Spa-Francorchamps', grandPrix: 'GP da Bélgica', country: 'Bélgica', flag: '🇧🇪', isInverted: false }),
  Object.freeze({ id: 'hungary-budapest', slug: 'hungaroring', shortName: 'Hungria (Hungaroring)', name: 'Hungaroring', grandPrix: 'GP da Hungria', country: 'Hungria', flag: '🇭🇺', isInverted: false }),
  Object.freeze({ id: 'netherlands-zandvoort', slug: 'zandvoort', shortName: 'Países Baixos (Zandvoort)', name: 'Zandvoort', grandPrix: 'GP dos Países Baixos', country: 'Países Baixos', flag: '🇳🇱', isInverted: false }),
  Object.freeze({ id: 'italy-monza', slug: 'monza', shortName: 'Monza', name: 'Monza', grandPrix: 'GP de Monza', country: 'Itália', flag: '🇮🇹', isInverted: false }),
  Object.freeze({ id: 'azerbaijan-baku', slug: 'baku', shortName: 'Azerbaijão (Baku)', name: 'Baku', grandPrix: 'GP do Azerbaijão', country: 'Azerbaijão', flag: '🇦🇿', isInverted: false }),
  Object.freeze({ id: 'singapore-marina-bay', slug: 'singapore', shortName: 'Singapura', name: 'Marina Bay', grandPrix: 'GP de Singapura', country: 'Singapura', flag: '🇸🇬', isInverted: false }),
  Object.freeze({ id: 'usa-austin', slug: 'austin', shortName: 'Austin', name: 'Austin', grandPrix: 'GP de Austin', country: 'Estados Unidos', flag: '🇺🇸', isInverted: false }),
  Object.freeze({ id: 'mexico-city', slug: 'mexico-city', shortName: 'México', name: 'Cidade do México', grandPrix: 'GP do México', country: 'México', flag: '🇲🇽', isInverted: false }),
  Object.freeze({ id: 'brazil-interlagos', slug: 'interlagos', shortName: 'Brasil (Interlagos)', name: 'Interlagos', grandPrix: 'GP do Brasil', country: 'Brasil', flag: '🇧🇷', isInverted: false }),
  Object.freeze({ id: 'usa-las-vegas', slug: 'las-vegas', shortName: 'Las Vegas', name: 'Las Vegas', grandPrix: 'GP de Las Vegas', country: 'Estados Unidos', flag: '🇺🇸', isInverted: false }),
  Object.freeze({ id: 'qatar-lusail', slug: 'lusail', shortName: 'Catar (Lusail)', name: 'Lusail', grandPrix: 'GP do Catar', country: 'Catar', flag: '🇶🇦', isInverted: false }),
  Object.freeze({ id: 'uae-yas-marina', slug: 'yas-marina', shortName: 'Abu Dhabi (Yas Marina)', name: 'Yas Marina', grandPrix: 'GP de Abu Dhabi', country: 'Emirados Árabes Unidos', flag: '🇦🇪', isInverted: false }),

  // 3 pistas invertidas oficiais do F1 25
  Object.freeze({ id: 'austria-spielberg-reverse', slug: 'spielberg-reverse', shortName: 'Áustria Invertida (Red Bull Ring)', name: 'Red Bull Ring Invertido', grandPrix: 'GP da Áustria Invertida', country: 'Áustria', flag: '🇦🇹', isInverted: true }),
  Object.freeze({ id: 'uk-silverstone-reverse', slug: 'silverstone-reverse', shortName: 'Reino Unido Invertida (Silverstone)', name: 'Silverstone Invertido', grandPrix: 'GP do Reino Unido Invertida', country: 'Reino Unido', flag: '🇬🇧', isInverted: true }),
  Object.freeze({ id: 'netherlands-zandvoort-reverse', slug: 'zandvoort-reverse', shortName: 'Países Baixos Invertida (Zandvoort)', name: 'Zandvoort Invertido', grandPrix: 'GP dos Países Baixos Invertida', country: 'Países Baixos', flag: '🇳🇱', isInverted: true })
]);

export const OFFICIAL_SEASON_24_IDS = Object.freeze(
  CIRCUITS_CATALOG.filter((c) => !c.isInverted).map((c) => c.id)
);

export const CIRCUITS_BY_ID = Object.freeze(
  Object.fromEntries(CIRCUITS_CATALOG.map((circuit) => [circuit.id, circuit]))
);
