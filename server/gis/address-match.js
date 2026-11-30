const STREET_ABBREVIATIONS = new Map([
  // Cyrillic / CIS abbreviations
  ['ул', 'улица'],
  ['мкр', 'микрорайон'],
  ['мкрн', 'микрорайон'],
  ['просп', 'проспект'],
  ['пр', 'проспект'],
  ['пр-т', 'проспект'],
  ['пер', 'переулок'],
  ['бул', 'бульвар'],
  ['б-р', 'бульвар'],
  ['ш', 'шоссе'],
  ['кв-л', 'квартал'],
  ['р-н', 'район'],
  // International / English / European abbreviations
  ['st', 'street'],
  ['ave', 'avenue'],
  ['av', 'avenue'],
  ['rd', 'road'],
  ['blvd', 'boulevard'],
  ['ln', 'lane'],
  ['dr', 'drive'],
  ['ct', 'court'],
  ['pl', 'place'],
  ['ter', 'terrace'],
  ['terr', 'terrace'],
  ['pkwy', 'parkway'],
  ['hwy', 'highway'],
  ['cir', 'circle'],
  ['sq', 'square'],
  ['str', 'strasse'],
  ['straße', 'strasse']
]);

const GENERIC_STREET_TYPES = new Set([
  'улица', 'проспект', 'переулок', 'бульвар', 'шоссе', 'проезд', 'площадь', 'набережная', 'тупик',
  'street', 'avenue', 'road', 'boulevard', 'lane', 'drive', 'way', 'court', 'place', 'terrace',
  'parkway', 'highway', 'circle', 'square', 'strasse', 'rue', 'calle', 'via', 'corso', 'allee'
]);

const APARTMENT_MARKERS = new Set([
  'кв', 'квартира', 'подъезд', 'под', 'офис', 'оф',
  'apt', 'apartment', 'unit', 'suite', 'ste', 'flat', 'fl', 'floor', 'room', 'rm', 'office', 'lot'
]);

const HOUSE_MARKERS = new Set(['д', 'дом', 'стр', 'здание', 'корп', 'building', 'bldg', 'no', 'nr']);

function searchKey(text) {
  return String(text || '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLowerCase()
    .replaceAll('ё', 'е');
}

function classifyDistrictGroup(district, explicitGroup = '') {
  if (explicitGroup && String(explicitGroup).trim()) return String(explicitGroup).trim();
  const folded = searchKey(district);
  if (!folded) return 'Districts';
  if (folded.includes('микрорайон') || /\bмкр\b/u.test(folded)) return 'Микрорайоны';
  if (folded.includes('квартал')) return 'Кварталы';
  if (/[\u0400-\u04FF]/u.test(folded)) return 'Районы';
  if (folded.includes('ward')) return 'Wards';
  if (folded.includes('zone') || folded.includes('sector')) return 'Zones';
  if (folded.includes('borough') || folded.includes('parish')) return 'Boroughs';
  return 'Districts';
}

function stripTrailingPostalCode(cleaned) {
  // Strip common international trailing postal codes (5-6 digit ZIP/postcodes, UK/CA alphanumeric codes)
  return cleaned
    .replace(/(?:,|\s)+\b[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}\b\s*$/iu, '')
    .replace(/(?:,|\s)+\b[a-z]\d[a-z]\s*\d[a-z]\d\b\s*$/iu, '')
    .replace(/(?:,|\s)+\b\d{5}(?:-\d{4})?\b\s*$/u, '')
    .replace(/(?:,|\s)+\b\d{6}\b\s*$/u, '')
    .trim();
}

function tokenizeAddress(raw) {
  const withoutPostal = stripTrailingPostalCode(searchKey(raw));
  if (!withoutPostal) return [];
  // Strip inline "#3B" apartment notation before tokenizing
  const withoutHashUnit = withoutPostal.replace(/\s*#[\p{L}\p{N}-]+.*$/u, '').trim();
  // Keep slash/hyphen house numbers intact (e.g. "107/2", "12а/1", "14-b")
  const rawTokens = withoutHashUnit.match(/[\p{L}\p{N}]+(?:[/-][\p{L}\p{N}]+)?/gu) || [];
  const tokens = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const token = rawTokens[i];
    if (APARTMENT_MARKERS.has(token)) {
      // Stop at apartment/unit/suite suffix so building-level matching stays exact
      break;
    }
    if (HOUSE_MARKERS.has(token)) {
      continue;
    }
    const expanded = STREET_ABBREVIATIONS.get(token) || token;
    tokens.push(expanded);
  }
  return tokens;
}

function normalizeAddressKey(text) {
  return tokenizeAddress(text).join(' ');
}

function isHouseToken(token) {
  return /^\d+[a-zа-яё]?(?:[/-][\da-zа-яё]+)?$/iu.test(token);
}

/**
 * Parse an international address into canonical building-level components:
 *  - Street-first (RU/KZ/DE/ES):
 *      "улица Ленина, 107"      -> { streetCore: "ленина", houseNumber: "107", canonicalKey: "ленина 107" }
 *      "Ленина 107, кв. 12"     -> { streetCore: "ленина", houseNumber: "107", canonicalKey: "ленина 107" }
 *      "Hauptstraße 42a, 10115" -> { streetCore: "hauptstraße", houseNumber: "42a", canonicalKey: "hauptstraße 42a" }
 *  - Number-first (US/UK/CA/AU/FR):
 *      "1420 Harbor Way, Unit 4B" -> { streetCore: "harbor", houseNumber: "1420", canonicalKey: "harbor 1420" }
 *      "14B High Street, SW1A 1AA" -> { streetCore: "high", houseNumber: "14b", canonicalKey: "high 14b" }
 *  - Never confuses house 10 with 107 or 42 with 420.
 */
function parseCanonicalAddress(text, explicitStreet = '', explicitHouse = '') {
  const fullKey = normalizeAddressKey(text);
  const tokens = fullKey ? fullKey.split(' ') : [];

  if (explicitStreet && explicitHouse) {
    const sTokens = tokenizeAddress(explicitStreet).filter((t) => !GENERIC_STREET_TYPES.has(t));
    const hToken = searchKey(explicitHouse).replace(/\s+/gu, '');
    const streetCore = sTokens.join(' ') || tokenizeAddress(explicitStreet).join(' ');
    const canonicalKey = [streetCore, hToken].filter(Boolean).join(' ');
    return {
      fullKey: fullKey || normalizeAddressKey(`${explicitStreet} ${explicitHouse}`),
      canonicalKey,
      streetCore,
      houseNumber: hToken,
      hasHouseNumber: Boolean(hToken)
    };
  }

  let houseIndex = -1;
  // 1. Check trailing house number (street-first format: "улица Ленина, 107", "Hauptstraße 42a")
  for (let i = tokens.length - 1; i >= 1; i -= 1) {
    if (isHouseToken(tokens[i])) {
      const next = tokens[i + 1] || '';
      if (next === 'лет' || next === 'микрорайон' || next === 'квартал' || next === 'й') continue;
      houseIndex = i;
      break;
    }
  }

  // 2. If no trailing house number, check leading house number (number-first format: "1420 Harbor Way", "14B High St")
  if (houseIndex === -1 && tokens.length >= 2 && isHouseToken(tokens[0])) {
    const second = tokens[1] || '';
    if (second !== 'лет' && second !== 'микрорайон' && second !== 'квартал' && second !== 'й') {
      houseIndex = 0;
    }
  }

  // 3. Single numeric token fallback
  if (houseIndex === -1 && tokens.length === 1 && isHouseToken(tokens[0])) {
    houseIndex = 0;
  }

  const houseNumber = houseIndex >= 0 ? tokens[houseIndex] : '';
  const streetTokens = tokens
    .filter((_t, idx) => idx !== houseIndex)
    .filter((t) => !GENERIC_STREET_TYPES.has(t));

  const streetCore = streetTokens.join(' ') || tokens.filter((_t, idx) => idx !== houseIndex).join(' ');
  const canonicalKey = houseNumber
    ? [streetCore, houseNumber].filter(Boolean).join(' ')
    : streetCore;

  return {
    fullKey,
    canonicalKey,
    streetCore,
    houseNumber,
    hasHouseNumber: Boolean(houseNumber)
  };
}

function canonicalAddressKey(text, explicitStreet = '', explicitHouse = '') {
  return parseCanonicalAddress(text, explicitStreet, explicitHouse).canonicalKey;
}

/**
 * Exact building comparison:
 *  - Never matches house 10 with house 107 or 42 with 420.
 *  - Never uses substring `.includes()` on building numbers.
 *  - Respects district conflict if both sides have districts and they differ.
 */
function isExactBuildingMatch(aAddress, bAddress, aDistrict = '', bDistrict = '') {
  const pa = typeof aAddress === 'object' ? aAddress : parseCanonicalAddress(aAddress);
  const pb = typeof bAddress === 'object' ? bAddress : parseCanonicalAddress(bAddress);
  if (!pa.canonicalKey || !pb.canonicalKey) return false;
  if (pa.canonicalKey !== pb.canonicalKey) return false;
  if (pa.hasHouseNumber !== pb.hasHouseNumber) return false;
  const da = searchKey(aDistrict);
  const db = searchKey(bDistrict);
  if (da && db && da !== db) return false;
  return true;
}

module.exports = {
  GENERIC_STREET_TYPES,
  STREET_ABBREVIATIONS,
  canonicalAddressKey,
  classifyDistrictGroup,
  isExactBuildingMatch,
  normalizeAddressKey,
  parseCanonicalAddress,
  searchKey,
  stripTrailingPostalCode,
  tokenizeAddress
};
