// Catálogo estruturado de circuitos disponíveis no jogo F1 25.
// Não impõe uma ordem fixa ao campeonato: o calendário é livremente editável e reordenável.

export const CIRCUITS_CATALOG = Object.freeze([
  Object.freeze({ id: 'australia-melbourne', slug: 'melbourne', name: 'Albert Park Circuit', grandPrix: 'GP da Austrália', country: 'Austrália', flag: '🇦🇺' }),
  Object.freeze({ id: 'china-shanghai', slug: 'shanghai', name: 'Shanghai International Circuit', grandPrix: 'GP da China', country: 'China', flag: '🇨🇳' }),
  Object.freeze({ id: 'japan-suzuka', slug: 'suzuka', name: 'Suzuka International Racing Course', grandPrix: 'GP do Japão', country: 'Japão', flag: '🇯🇵' }),
  Object.freeze({ id: 'bahrain-sakhir', slug: 'sakhir', name: 'Bahrain International Circuit', grandPrix: 'GP do Bahrein', country: 'Bahrein', flag: '🇧🇭' }),
  Object.freeze({ id: 'saudi-jeddah', slug: 'jeddah', name: 'Jeddah Corniche Circuit', grandPrix: 'GP da Arábia Saudita', country: 'Arábia Saudita', flag: '🇸🇦' }),
  Object.freeze({ id: 'usa-miami', slug: 'miami', name: 'Miami International Autodrome', grandPrix: 'GP de Miami', country: 'Estados Unidos', flag: '🇺🇸' }),
  Object.freeze({ id: 'italy-imola', slug: 'imola', name: 'Autodromo Enzo e Dino Ferrari (Imola)', grandPrix: 'GP da Emília-Romanha', country: 'Itália', flag: '🇮🇹' }),
  Object.freeze({ id: 'monaco-monte-carlo', slug: 'monaco', name: 'Circuit de Monaco', grandPrix: 'GP de Mônaco', country: 'Mônaco', flag: '🇲🇨' }),
  Object.freeze({ id: 'spain-barcelona', slug: 'barcelona', name: 'Circuit de Barcelona-Catalunya', grandPrix: 'GP da Espanha', country: 'Espanha', flag: '🇪🇸' }),
  Object.freeze({ id: 'canada-montreal', slug: 'montreal', name: 'Circuit Gilles-Villeneuve', grandPrix: 'GP do Canadá', country: 'Canadá', flag: '🇨🇦' }),
  Object.freeze({ id: 'austria-spielberg', slug: 'spielberg', name: 'Red Bull Ring', grandPrix: 'GP da Áustria', country: 'Áustria', flag: '🇦🇹' }),
  Object.freeze({ id: 'uk-silverstone', slug: 'silverstone', name: 'Silverstone Circuit', grandPrix: 'GP da Grã-Bretanha', country: 'Reino Unido', flag: '🇬🇧' }),
  Object.freeze({ id: 'belgium-spa', slug: 'spa-francorchamps', name: 'Circuit de Spa-Francorchamps', grandPrix: 'GP da Bélgica', country: 'Bélgica', flag: '🇧🇪' }),
  Object.freeze({ id: 'hungary-budapest', slug: 'hungaroring', name: 'Hungaroring', grandPrix: 'GP da Hungria', country: 'Hungria', flag: '🇭🇺' }),
  Object.freeze({ id: 'netherlands-zandvoort', slug: 'zandvoort', name: 'Circuit Zandvoort', grandPrix: 'GP dos Países Baixos', country: 'Países Baixos', flag: '🇳🇱' }),
  Object.freeze({ id: 'italy-monza', slug: 'monza', name: 'Autodromo Nazionale Monza', grandPrix: 'GP da Itália', country: 'Itália', flag: '🇮🇹' }),
  Object.freeze({ id: 'azerbaijan-baku', slug: 'baku', name: 'Baku City Circuit', grandPrix: 'GP do Azerbaijão', country: 'Azerbaijão', flag: '🇦🇿' }),
  Object.freeze({ id: 'singapore-marina-bay', slug: 'singapore', name: 'Marina Bay Street Circuit', grandPrix: 'GP de Singapura', country: 'Singapura', flag: '🇸🇬' }),
  Object.freeze({ id: 'usa-austin', slug: 'austin', name: 'Circuit of The Americas', grandPrix: 'GP dos Estados Unidos', country: 'Estados Unidos', flag: '🇺🇸' }),
  Object.freeze({ id: 'mexico-city', slug: 'mexico-city', name: 'Autódromo Hermanos Rodríguez', grandPrix: 'GP da Cidade do México', country: 'México', flag: '🇲🇽' }),
  Object.freeze({ id: 'brazil-interlagos', slug: 'interlagos', name: 'Autódromo José Carlos Pace (Interlagos)', grandPrix: 'GP de São Paulo', country: 'Brasil', flag: '🇧🇷' }),
  Object.freeze({ id: 'usa-las-vegas', slug: 'las-vegas', name: 'Las Vegas Strip Circuit', grandPrix: 'GP de Las Vegas', country: 'Estados Unidos', flag: '🇺🇸' }),
  Object.freeze({ id: 'qatar-lusail', slug: 'lusail', name: 'Lusail International Circuit', grandPrix: 'GP do Catar', country: 'Catar', flag: '🇶🇦' }),
  Object.freeze({ id: 'uae-yas-marina', slug: 'yas-marina', name: 'Yas Marina Circuit', grandPrix: 'GP de Abu Dhabi', country: 'Emirados Árabes Unidos', flag: '🇦🇪' })
]);

export const CIRCUITS_BY_ID = Object.freeze(
  Object.fromEntries(CIRCUITS_CATALOG.map((circuit) => [circuit.id, circuit]))
);
