// Grade oficial da temporada 2025 da Fórmula 1 para o F1 25 Campeonato.
// Mantido em módulo estruturado único para permitir substituições futuras sem alterar componentes.

export const TEAMS_2025 = Object.freeze([
  Object.freeze({
    id: 'mclaren',
    name: 'McLaren',
    fullName: 'McLaren Formula 1 Team',
    primaryColor: '#FF8000',
    secondaryColors: Object.freeze(['#181A20', '#47C7FC']),
    sortOrder: 1
  }),
  Object.freeze({
    id: 'ferrari',
    name: 'Ferrari',
    fullName: 'Scuderia Ferrari HP',
    primaryColor: '#E80020',
    secondaryColors: Object.freeze(['#FFF200', '#FFFFFF']),
    sortOrder: 2
  }),
  Object.freeze({
    id: 'red-bull',
    name: 'Red Bull Racing',
    fullName: 'Oracle Red Bull Racing',
    primaryColor: '#3671C6',
    secondaryColors: Object.freeze(['#CC1E4A', '#FFD300']),
    sortOrder: 3
  }),
  Object.freeze({
    id: 'mercedes',
    name: 'Mercedes',
    fullName: 'Mercedes-AMG PETRONAS F1 Team',
    primaryColor: '#00A19B',
    secondaryColors: Object.freeze(['#27F4D2', '#C0C6CC']),
    sortOrder: 4
  }),
  Object.freeze({
    id: 'aston-martin',
    name: 'Aston Martin',
    fullName: 'Aston Martin Aramco F1 Team',
    primaryColor: '#229971',
    secondaryColors: Object.freeze(['#CEDC00', '#0A2F26']),
    sortOrder: 5
  }),
  Object.freeze({
    id: 'alpine',
    name: 'Alpine',
    fullName: 'BWT Alpine Formula One Team',
    primaryColor: '#0093CC',
    secondaryColors: Object.freeze(['#FF87BC', '#0B1E36']),
    sortOrder: 6
  }),
  Object.freeze({
    id: 'haas',
    name: 'Haas',
    fullName: 'MoneyGram Haas F1 Team',
    primaryColor: '#D6D9DF',
    secondaryColors: Object.freeze(['#E6002B', '#16181C']),
    sortOrder: 7
  }),
  Object.freeze({
    id: 'racing-bulls',
    name: 'Racing Bulls',
    fullName: 'Visa Cash App Racing Bulls F1 Team',
    primaryColor: '#6692FF',
    secondaryColors: Object.freeze(['#FFFFFF', '#1434CB']),
    sortOrder: 8
  }),
  Object.freeze({
    id: 'williams',
    name: 'Williams',
    fullName: 'Atlassian Williams Racing',
    primaryColor: '#1868DB',
    secondaryColors: Object.freeze(['#00A3E0', '#FFFFFF']),
    sortOrder: 9
  }),
  Object.freeze({
    id: 'kick-sauber',
    name: 'Kick Sauber',
    fullName: 'Stake F1 Team Kick Sauber',
    primaryColor: '#52E252',
    secondaryColors: Object.freeze(['#0B150E', '#FFFFFF']),
    sortOrder: 10
  })
]);

export const DRIVERS_2025 = Object.freeze([
  // 1. McLaren
  Object.freeze({
    id: 'oscar-piastri',
    code: 'PIA',
    carNumber: 81,
    name: 'Oscar Piastri',
    nationality: 'Austrália',
    flag: '🇦🇺',
    teamId: 'mclaren',
    available: true,
    aliases: Object.freeze(['piastri', 'o. piastri', 'oscar piastri', 'pia'])
  }),
  Object.freeze({
    id: 'lando-norris',
    code: 'NOR',
    carNumber: 4,
    name: 'Lando Norris',
    nationality: 'Reino Unido',
    flag: '🇬🇧',
    teamId: 'mclaren',
    available: true,
    aliases: Object.freeze(['norris', 'l. norris', 'lando norris', 'nor'])
  }),

  // 2. Ferrari
  Object.freeze({
    id: 'charles-leclerc',
    code: 'LEC',
    carNumber: 16,
    name: 'Charles Leclerc',
    nationality: 'Mônaco',
    flag: '🇲🇨',
    teamId: 'ferrari',
    available: true,
    aliases: Object.freeze(['leclerc', 'c. leclerc', 'charles leclerc', 'lec'])
  }),
  Object.freeze({
    id: 'lewis-hamilton',
    code: 'HAM',
    carNumber: 44,
    name: 'Lewis Hamilton',
    nationality: 'Reino Unido',
    flag: '🇬🇧',
    teamId: 'ferrari',
    available: true,
    aliases: Object.freeze(['hamilton', 'l. hamilton', 'lewis hamilton', 'ham'])
  }),

  // 3. Red Bull Racing
  Object.freeze({
    id: 'max-verstappen',
    code: 'VER',
    carNumber: 1,
    name: 'Max Verstappen',
    nationality: 'Países Baixos',
    flag: '🇳🇱',
    teamId: 'red-bull',
    available: true,
    aliases: Object.freeze(['verstappen', 'm. verstappen', 'max verstappen', 'ver'])
  }),
  Object.freeze({
    id: 'yuki-tsunoda',
    code: 'TSU',
    carNumber: 22,
    name: 'Yuki Tsunoda',
    nationality: 'Japão',
    flag: '🇯🇵',
    teamId: 'red-bull',
    available: true,
    aliases: Object.freeze(['tsunoda', 'y. tsunoda', 'yuki tsunoda', 'tsu'])
  }),

  // 4. Mercedes
  Object.freeze({
    id: 'george-russell',
    code: 'RUS',
    carNumber: 63,
    name: 'George Russell',
    nationality: 'Reino Unido',
    flag: '🇬🇧',
    teamId: 'mercedes',
    available: true,
    aliases: Object.freeze(['russell', 'g. russell', 'george russell', 'rus'])
  }),
  Object.freeze({
    id: 'kimi-antonelli',
    code: 'ANT',
    carNumber: 12,
    name: 'Kimi Antonelli',
    nationality: 'Itália',
    flag: '🇮🇹',
    teamId: 'mercedes',
    available: true,
    aliases: Object.freeze(['antonelli', 'k. antonelli', 'andrea kimi antonelli', 'kimi antonelli', 'ant'])
  }),

  // 5. Aston Martin
  Object.freeze({
    id: 'fernando-alonso',
    code: 'ALO',
    carNumber: 14,
    name: 'Fernando Alonso',
    nationality: 'Espanha',
    flag: '🇪🇸',
    teamId: 'aston-martin',
    available: true,
    aliases: Object.freeze(['alonso', 'f. alonso', 'fernando alonso', 'alo'])
  }),
  Object.freeze({
    id: 'lance-stroll',
    code: 'STR',
    carNumber: 18,
    name: 'Lance Stroll',
    nationality: 'Canadá',
    flag: '🇨🇦',
    teamId: 'aston-martin',
    available: true,
    aliases: Object.freeze(['stroll', 'l. stroll', 'lance stroll', 'str'])
  }),

  // 6. Alpine (Franco Colapinto ocupa a vaga titular; Jack Doohan não faz parte da formação inicial)
  Object.freeze({
    id: 'pierre-gasly',
    code: 'GAS',
    carNumber: 10,
    name: 'Pierre Gasly',
    nationality: 'França',
    flag: '🇫🇷',
    teamId: 'alpine',
    available: true,
    aliases: Object.freeze(['gasly', 'p. gasly', 'pierre gasly', 'gas'])
  }),
  Object.freeze({
    id: 'franco-colapinto',
    code: 'COL',
    carNumber: 43,
    name: 'Franco Colapinto',
    nationality: 'Argentina',
    flag: '🇦🇷',
    teamId: 'alpine',
    available: true,
    aliases: Object.freeze(['colapinto', 'f. colapinto', 'franco colapinto', 'col'])
  }),

  // 7. Haas
  Object.freeze({
    id: 'esteban-ocon',
    code: 'OCO',
    carNumber: 31,
    name: 'Esteban Ocon',
    nationality: 'França',
    flag: '🇫🇷',
    teamId: 'haas',
    available: true,
    aliases: Object.freeze(['ocon', 'e. ocon', 'esteban ocon', 'oco'])
  }),
  Object.freeze({
    id: 'oliver-bearman',
    code: 'BEA',
    carNumber: 87,
    name: 'Oliver Bearman',
    nationality: 'Reino Unido',
    flag: '🇬🇧',
    teamId: 'haas',
    available: true,
    aliases: Object.freeze(['bearman', 'o. bearman', 'ollie bearman', 'oliver bearman', 'bea'])
  }),

  // 8. Racing Bulls
  Object.freeze({
    id: 'isack-hadjar',
    code: 'HAD',
    carNumber: 6,
    name: 'Isack Hadjar',
    nationality: 'França',
    flag: '🇫🇷',
    teamId: 'racing-bulls',
    available: true,
    aliases: Object.freeze(['hadjar', 'i. hadjar', 'isack hadjar', 'had'])
  }),
  Object.freeze({
    id: 'liam-lawson',
    code: 'LAW',
    carNumber: 30,
    name: 'Liam Lawson',
    nationality: 'Nova Zelândia',
    flag: '🇳🇿',
    teamId: 'racing-bulls',
    available: true,
    aliases: Object.freeze(['lawson', 'l. lawson', 'liam lawson', 'law'])
  }),

  // 9. Williams
  Object.freeze({
    id: 'alexander-albon',
    code: 'ALB',
    carNumber: 23,
    name: 'Alexander Albon',
    nationality: 'Tailândia',
    flag: '🇹🇭',
    teamId: 'williams',
    available: true,
    aliases: Object.freeze(['albon', 'a. albon', 'alex albon', 'alexander albon', 'alb'])
  }),
  Object.freeze({
    id: 'carlos-sainz',
    code: 'SAI',
    carNumber: 55,
    name: 'Carlos Sainz',
    nationality: 'Espanha',
    flag: '🇪🇸',
    teamId: 'williams',
    available: true,
    aliases: Object.freeze(['sainz', 'c. sainz', 'carlos sainz', 'sai'])
  }),

  // 10. Kick Sauber
  Object.freeze({
    id: 'nico-hulkenberg',
    code: 'HUL',
    carNumber: 27,
    name: 'Nico Hülkenberg',
    nationality: 'Alemanha',
    flag: '🇩🇪',
    teamId: 'kick-sauber',
    available: true,
    aliases: Object.freeze(['hulkenberg', 'hülkenberg', 'n. hulkenberg', 'n. hülkenberg', 'nico hulkenberg', 'nico hülkenberg', 'hul'])
  }),
  Object.freeze({
    id: 'gabriel-bortoleto',
    code: 'BOR',
    carNumber: 5,
    name: 'Gabriel Bortoleto',
    nationality: 'Brasil',
    flag: '🇧🇷',
    teamId: 'kick-sauber',
    available: true,
    aliases: Object.freeze(['bortoleto', 'g. bortoleto', 'gabriel bortoleto', 'bor'])
  })
]);

export const TEAMS_BY_ID = Object.freeze(
  Object.fromEntries(TEAMS_2025.map((team) => [team.id, team]))
);

export const DRIVERS_BY_ID = Object.freeze(
  Object.fromEntries(DRIVERS_2025.map((driver) => [driver.id, driver]))
);

export function enrichDriverWithTeam(driver, teamsMap = TEAMS_BY_ID) {
  const team = teamsMap[driver.teamId || driver.team_id] || null;
  return {
    id: driver.id,
    code: driver.code,
    carNumber: driver.carNumber ?? driver.car_number ?? 0,
    name: driver.name,
    nationality: driver.nationality,
    flag: driver.flag,
    teamId: driver.teamId || driver.team_id,
    teamName: team?.name || driver.teamName || 'Equipe',
    teamColor: team?.primaryColor || team?.primary_color || driver.teamColor || '#888888',
    teamSecondaryColors: team?.secondaryColors || [],
    available: driver.available === undefined ? true : Boolean(driver.available)
  };
}
