// ============================================================
// Choice Properties — Multi-site Listing Extractor Registry
// GENERATED FILE — DO NOT EDIT DIRECTLY.
// Edit src/extractors/shared-extractors.js and run:
//   node scripts/build-extractors.js
// ============================================================
// ============================================================
// Choice Properties — Canonical Multi-site Listing Extractor
// ============================================================
// THIS IS THE SINGLE SOURCE OF TRUTH for all listing extraction.
// Supported sites: Zillow, Realtor.com, Apartments.com, Redfin, Opendoor,
// Progress Residential, CJ Real Estate, Invitation Homes
// Multi-Tier Resilient Ingestion: NextData -> JSON-LD -> Meta -> DOM
// ============================================================
(function (global) {
  'use strict';

  // ── DOM helpers ──────────────────────────────────────────────
  function getNextData(source) {
    if (!source) return null;
    if (typeof source.getElementById === 'function') {
      const el = source.getElementById('__NEXT_DATA__');
      if (!el) return null;
      try { return JSON.parse(el.textContent); } catch (_) { return null; }
    }
    if (typeof source === 'string') {
      try { return JSON.parse(source); } catch (_) { return null; }
    }
    if (typeof source === 'object') {
      return source;
    }
    return null;
  }

  function getJsonLdData(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
    const items = [];
    scripts.forEach(s => {
      try {
        const raw = JSON.parse(s.textContent || '{}');
        if (Array.isArray(raw)) items.push(...raw);
        else if (raw['@graph'] && Array.isArray(raw['@graph'])) items.push(...raw['@graph']);
        else items.push(raw);
      } catch (_) {}
    });
    return items;
  }

  function walk(obj, path) {
    let node = obj;
    for (const key of path) {
      if (!node || typeof node !== 'object') return null;
      node = node[key];
    }
    return node;
  }

  // ── Value helpers ────────────────────────────────────────────
  function bestJpeg(ms) {
    const jpegs = (ms && ms.jpeg) || [];
    let best = null, bestW = 0;
    for (const j of jpegs) { if ((j.width || 0) > bestW) { bestW = j.width || 0; best = j.url || null; } }
    return best;
  }

  // Zillow CDN serves the same photo at multiple variant suffixes.
  // Dedup by base image hash, keep highest-resolution variant.
  function dedupZillowPhotos(urls) {
    const byHash = new Map();
    const scoreOf = (u) => {
      if (/-uncropped_scaled_within_1536_1152\.jpg/.test(u)) return 3;
      if (/-cc_ft_1536\.jpg/.test(u)) return 2;
      if (/-p_h\.jpg/.test(u)) return 1;
      return 0;
    };
    for (const u of urls) {
      if (!u || typeof u !== 'string') continue;
      const m = u.match(/\/fp\/([a-f0-9]{16,})-/i);
      const hash = m ? m[1] : u;
      const score = scoreOf(u);
      const cur = byHash.get(hash);
      if (!cur || score > cur.score) byHash.set(hash, { url: u, score });
    }
    return [...byHash.values()].map(v => v.url);
  }

  function collectPhotos(prop) {
    const photos = [], seen = new Set();
    const add = (u) => { if (u && typeof u === 'string' && u.startsWith('http') && !seen.has(u)) { photos.push(u); seen.add(u); } };
    for (const p of (prop.responsivePhotosOriginalRatio || [])) add(bestJpeg(p.mixedSources) || p.url);
    for (const p of (prop.responsivePhotos || []))              add(bestJpeg(p.mixedSources) || p.url);
    for (const p of (prop.hugePhotos || prop.largePhotos || [])) add(typeof p === 'string' ? p : (p && p.url));
    for (const p of (prop.photos || []))                         add(typeof p === 'string' ? p : (p && p.url));
    add(prop.desktopWebHdpImageLink);
    add(prop.heroImage);
    return dedupZillowPhotos(photos).slice(0, 50);
  }

  function collectPhotoMetadata(prop) {
    const metaByHash = new Map();
    const scoreOf = (u) => {
      if (/-uncropped_scaled_within_1536_1152\.jpg/.test(u)) return 3;
      if (/-cc_ft_1536\.jpg/.test(u)) return 2;
      if (/-p_h\.jpg/.test(u)) return 1;
      return 0;
    };
    const pushMeta = (raw, caption, roomLabel) => {
      if (!raw || typeof raw !== 'string' || !raw.startsWith('http')) return;
      const m = raw.match(/\/fp\/([a-f0-9]{16,})-/i);
      const hash = m ? m[1] : raw;
      const score = scoreOf(raw);
      const cur = metaByHash.get(hash);
      const cleanCap = caption && String(caption).trim() ? String(caption).trim() : (cur ? cur.caption : null);
      const cleanRoom = roomLabel && String(roomLabel).trim() ? String(roomLabel).trim() : (cur ? cur.room_label : null);
      if (!cur || score > cur.score) {
        metaByHash.set(hash, {
          url: raw,
          caption: cleanCap,
          room_label: cleanRoom,
          source_url: raw,
          media_type: 'photo',
          score
        });
      } else {
        cur.caption = cleanCap;
        cur.room_label = cleanRoom;
      }
    };
    for (const arr of [prop.responsivePhotosOriginalRatio, prop.responsivePhotos, prop.hugePhotos, prop.largePhotos, prop.photos]) {
      for (const p of (arr || [])) {
        if (typeof p === 'string') pushMeta(p, null, null);
        else if (p && typeof p === 'object') {
          const u = bestJpeg(p.mixedSources) || p.url || p.href || p.src;
          pushMeta(u, p.caption || p.description || null, p.subjectType || p.roomType || null);
        }
      }
    }
    pushMeta(prop.desktopWebHdpImageLink, null, null);
    pushMeta(prop.heroImage, null, 'Exterior');
    return [...metaByHash.values()].slice(0, 50).map(({ score, ...rest }) => rest);
  }

  function collectPhotoUrls(prop, keys) {
    const photos = [], seen = new Set();
    const add = (u) => { if (u && typeof u === 'string' && u.startsWith('http') && !seen.has(u)) { photos.push(u); seen.add(u); } };
    for (const key of keys) {
      for (const p of (prop[key] || [])) add(typeof p === 'string' ? p : (p && (p.href || p.url)));
    }
    return photos.slice(0, 50);
  }

  function parseDate(v) {
    if (!v) return null;
    const s = String(v).trim();
    if (/now|immediate|today|ready|available/i.test(s)) {
      return new Date().toISOString().slice(0, 10);
    }
    const m = s.match(/^(\d{4}-\d{2}-\d{2})/); if (m) return m[1];
    if (/^\d{13}$/.test(s)) { try { return new Date(parseInt(s, 10)).toISOString().slice(0, 10); } catch (_) {} }
    if (/^\d{10}$/.test(s)) { try { return new Date(parseInt(s, 10) * 1000).toISOString().slice(0, 10); } catch (_) {} }
    try { const d = new Date(s); if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10); } catch (_) {}
    return s.slice(0, 40);
  }

  function safeI(v) {
    if (!v && v !== 0) return null;
    const n = parseInt(String(v).replace(/[^0-9]/g, ''), 10);
    return isNaN(n) || n <= 0 ? null : n;
  }

  function parseRent(rawPrice) {
    let rent = null;
    if (typeof rawPrice === 'number' && rawPrice > 0) rent = rawPrice;
    else if (rawPrice) {
      const match = String(rawPrice).replace(/,/g, '').match(/(\d+(?:\.\d{1,2})?)/);
      rent = match ? parseFloat(match[1]) : null;
    }
    return rent;
  }

  function parseUnit(street) {
    if (!street || typeof street !== 'string') return null;
    const m = street.match(/(?:,?\s+(?:#|apt\.?|unit|ste\.?|suite)\s*([a-z0-9-]+))$/i);
    return m ? m[1].trim() : null;
  }

  function parseLeaseMonths(raw) {
    if (!raw) return null;
    const s = Array.isArray(raw) ? raw.join(' ') : String(raw);
    const l = s.toLowerCase();
    const m = l.match(/(\d+)\s*month/);
    if (m) return parseInt(m[1], 10);
    if (/month[\s-]*to[\s-]*month|m2m|mtm/.test(l)) return 1;
    if (/\byear\b|12[\s-]*month|annual/.test(l)) return 12;
    return null;
  }

  function extractLotSqft(prop, factMap) {
    const rf = (prop && prop.resoFacts) || {};
    const val = prop.lotAreaValue != null ? prop.lotAreaValue : (rf.lotAreaValue != null ? rf.lotAreaValue : null);
    const unit = String(prop.lotAreaUnit || rf.lotAreaUnits || prop.lotAreaUnits || '').toLowerCase();
    if (val != null) {
      const num = parseFloat(String(val).replace(/,/g, ''));
      if (!isNaN(num) && num > 0) {
        if (unit.includes('acre') || /\bac\b/.test(unit)) return Math.round(num * 43560);
        return Math.round(num);
      }
    }
    const rawStr = prop.lotSize || rf.lotSize || (factMap && factMap['lot size']) || null;
    if (rawStr != null) {
      if (typeof rawStr === 'number' && rawStr > 0) return Math.round(rawStr);
      const s = String(rawStr).trim();
      const acreM = s.match(/([\d.,]+)\s*(?:acres?|ac\.?)/i);
      if (acreM) {
        const av = parseFloat(acreM[1].replace(/,/g, ''));
        if (!isNaN(av) && av > 0) return Math.round(av * 43560);
      }
      const sqftM = s.match(/([\d,]+)\s*(?:sqft|sq\.?\s*ft\.?|square\s*feet)?/i);
      if (sqftM) {
        const sv = parseInt(sqftM[1].replace(/,/g, ''), 10);
        if (!isNaN(sv) && sv > 0) return sv;
      }
    }
    if (prop.lotSizeSquareFeet > 0) return Math.round(Number(prop.lotSizeSquareFeet));
    if (rf.lotSizeSquareFeet > 0) return Math.round(Number(rf.lotSizeSquareFeet));
    return null;
  }

  function sanitizeHoaFeeFrequencyExt(raw) {
    if (raw == null) return null;
    const s = String(raw).trim();
    if (!s || /[$€£]/.test(s) || /^\d[\d,.\s]*$/.test(s)) return null;
    const low = s.toLowerCase();
    const MAP = {
      monthly: 'monthly', mo: 'monthly', 'per month': 'monthly',
      quarterly: 'quarterly', qtr: 'quarterly',
      annually: 'annually', annual: 'annually', yearly: 'annually', yr: 'annually',
      'semi-annual': 'semi-annual', semiannual: 'semi-annual', 'semi-annually': 'semi-annual',
      weekly: 'weekly', 'bi-weekly': 'bi-weekly',
    };
    if (MAP[low]) return MAP[low];
    for (const k of Object.keys(MAP)) {
      if (low.includes(k)) return MAP[k];
    }
    return null;
  }

  function cleanMisclassifiedExteriorExt(exterior, interior) {
    const RE = /\b(?:double\s+sink|vanity|island\s+kitchen|kitchen\s+island|walk[- ]?in\s+closet|large\s+closets?|pantry|ceiling\s+fan|fresh\s+paint|new\s+paint|sitting\s+area\s+upstairs|all\s+bedrooms\s+upstairs|\d+\s+full\s+bath|\d+\s+bedroom|primary\s+suite|master\s+suite|quartz\s+counter|granite\s+counter|stainless\s+steel|tray\s+ceiling|utility\s+room\s+inside)\b/i;
    const extIn = Array.isArray(exterior) ? exterior.map(x => String(x || '').trim()).filter(Boolean) : [];
    const intSet = new Set(Array.isArray(interior) ? interior.map(x => String(x || '').trim()).filter(Boolean) : []);
    const extOut = [];
    for (const item of extIn) {
      if (RE.test(item)) intSet.add(item);
      else extOut.push(item);
    }
    return {
      exterior: extOut.length ? extOut : null,
      interior: intSet.size ? Array.from(intSet) : null,
    };
  }

  function parseDollarNumExt(v) {
    if (v == null) return null;
    const m = String(v).replace(/,/g, '').match(/\d+(?:\.\d+)?/);
    if (!m) return null;
    const n = parseFloat(m[0]);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  }

  function buildCompactRawPayload(prop, url) {
    if (!prop || typeof prop !== 'object') return null;
    const cleanHoa = prop.hoa && typeof prop.hoa === 'object'
      ? { ...prop.hoa, feeFrequency: sanitizeHoaFeeFrequencyExt(prop.hoa.feeFrequency) }
      : null;
    const snap = {
      source: 'zillow',
      source_url: url || null,
      captured_at: new Date().toISOString(),
      zpid: prop.zpid || null,
      homeStatus: prop.homeStatus || prop.listingStatus || null,
      homeType: prop.homeType || null,
      propertySubType: (prop.resoFacts && prop.resoFacts.propertySubType) || prop.homeSubType || null,
      isForRent: prop.isForRent ?? null,
      isForSale: prop.isForSale ?? null,
      isDualListed: prop.isDualListed ?? null,
      address: prop.address || null,
      streetAddress: prop.streetAddress || null,
      city: prop.city || null,
      state: prop.state || null,
      zipcode: prop.zipcode || null,
      county: prop.county || null,
      neighborhood: prop.neighborhoodName || prop.neighborhood || null,
      latitude: prop.latitude || (prop.latLong && prop.latLong.latitude) || null,
      longitude: prop.longitude || (prop.latLong && prop.latLong.longitude) || null,
      price: prop.price || null,
      unformattedPrice: prop.unformattedPrice || null,
      zestimate: prop.zestimate || null,
      rentZestimate: prop.rentZestimate || null,
      taxAnnualAmount: prop.taxAnnualAmount || null,
      monthlyHoaFee: prop.monthlyHoaFee || prop.hoaFee || null,
      hoa: cleanHoa,
      datePosted: prop.datePosted || prop.datePostedString || null,
      dateSold: prop.dateSold || null,
      timeOnZillow: prop.timeOnZillow || null,
      yearBuiltEffective: (prop.resoFacts && prop.resoFacts.yearBuiltEffective) || prop.yearBuiltEffective || null,
      attic: (prop.resoFacts && prop.resoFacts.attic) || prop.attic || null,
      basementYN: (prop.resoFacts && prop.resoFacts.basementYN) ?? null,
      resoFacts: prop.resoFacts || null,
      buildingAttributes: prop.buildingAttributes || null,
      specialOffers: prop.specialOffers || null,
      propertyFeatures: prop.propertyFeatures || null,
      atAGlanceFacts: (prop.resoFacts && prop.resoFacts.atAGlanceFacts) || prop.atAGlanceFacts || null,
      feesAndDues: (prop.resoFacts && prop.resoFacts.feesAndDues) || prop.feesAndDues || null,
      attrMap: prop.attrMap || null,
      attributionInfo: prop.attributionInfo || null,
      schools: Array.isArray(prop.schools) ? prop.schools.slice(0, 10) : null,
      nearbyCities: Array.isArray(prop.nearbyCities) ? prop.nearbyCities.slice(0, 8) : null,
      nearbyNeighborhoods: Array.isArray(prop.nearbyNeighborhoods) ? prop.nearbyNeighborhoods.slice(0, 8) : null,
      priceHistory: Array.isArray(prop.priceHistory) ? prop.priceHistory.slice(0, 25) : null,
      taxHistory: Array.isArray(prop.taxHistory) ? prop.taxHistory.slice(0, 15) : null,
      floorPlans: prop.floorPlans || prop.buildingFloorPlans || null,
      videos: prop.videos || prop.videoUrl || null,
      virtualTourUrl: prop.virtualTourUrl || prop.threeDimensionalTourUrl || prop.tour3d || prop.view3dUrl || null
    };
    try {
      const json = JSON.stringify(snap);
      if (json.length > 180000) {
        delete snap.priceHistory;
        delete snap.taxHistory;
      }
      return snap;
    } catch (_) {
      return null;
    }
  }

  const TYPE_MAP = {
    SINGLE_FAMILY: 'SINGLE_FAMILY', MULTI_FAMILY: 'MULTI_FAMILY', CONDO: 'CONDOS',
    CONDO_TOWNHOME: 'CONDOS', TOWNHOUSE: 'TOWNHOMES', APARTMENT: 'APARTMENT',
    MANUFACTURED: 'MOBILE', MOBILE: 'MOBILE', LOT: 'LAND', LAND: 'LAND', FARM: 'FARM',
  };
  function normalizeType(homeType) {
    const t = (homeType || '').toUpperCase().replace(/[^A-Z_]/g, '_');
    return TYPE_MAP[t] || t || null;
  }
  function fmtType(t) {
    return !t ? 'Rental' : t.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }
  function parseBaths(rawBaths, descText) {
    let baths = rawBaths != null ? parseFloat(rawBaths) : null;
    let half = null;
    if (baths != null && baths % 1 !== 0) {
      half = 1;
    }
    const text = String(descText || '').toLowerCase();
    if (baths === 1 || baths === null) {
      if (text.includes('1.5 bath') || text.includes('1 and a half bath') || text.includes('one and a half bath') || text.includes('half bath') || text.includes('powder room')) {
        baths = 1.5;
        half = 1;
      }
    } else if (baths === 2) {
      if (text.includes('2.5 bath') || text.includes('2 and a half bath') || text.includes('two and a half bath')) {
        baths = 2.5;
        half = 1;
      }
    } else if (baths === 3) {
      if (text.includes('3.5 bath') || text.includes('3 and a half bath') || text.includes('three and a half bath')) {
        baths = 3.5;
        half = 1;
      }
    }
    return { bathrooms: baths, half_bathrooms: half };
  }
  function resolveResoBaths(prop, rf, rawBathsFallback, descText) {
    const p = prop && typeof prop === 'object' ? prop : {};
    const r = rf && typeof rf === 'object' ? rf : (p.resoFacts && typeof p.resoFacts === 'object' ? p.resoFacts : {});
    const toNum = (v) => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const full = toNum(r.bathroomsFull != null ? r.bathroomsFull : p.bathroomsFull);
    const halfCount = toNum(r.bathroomsHalf != null ? r.bathroomsHalf : p.bathroomsHalf);
    const threeQ = toNum(r.bathroomsThreeQuarter != null ? r.bathroomsThreeQuarter : p.bathroomsThreeQuarter);
    const oneQ = toNum(r.bathroomsOneQuarter != null ? r.bathroomsOneQuarter : p.bathroomsOneQuarter);

    // Zillow RESO often stores total bathroom room count (2 full + 1 half = 3) in
    // prop.bathrooms/resoFacts.bathrooms instead of 2.5. Reconstruct true decimal baths.
    if (full !== null && halfCount !== null && halfCount > 0) {
      const computed = full + (halfCount * 0.5) + ((threeQ || 0) * 0.75) + ((oneQ || 0) * 0.25);
      return {
        bathrooms: Number(computed.toFixed(2)),
        half_bathrooms: Math.round(halfCount),
      };
    }
    if (full !== null && ((threeQ !== null && threeQ > 0) || (oneQ !== null && oneQ > 0))) {
      const computed = full + ((threeQ || 0) * 0.75) + ((oneQ || 0) * 0.25);
      return {
        bathrooms: Number(computed.toFixed(2)),
        half_bathrooms: null,
      };
    }
    if (rawBathsFallback != null) {
      return parseBaths(rawBathsFallback, descText);
    }
    if (full !== null) {
      return parseBaths(full, descText);
    }
    return parseBaths(null, descText);
  }
  function extractFeaturesFromNarrative(desc) {
    if (!desc || typeof desc !== 'string') return {};
    const text = desc.toLowerCase();
    const res = {};

    // 1. Appliances
    const appSet = new Set();
    if (/\b(?:gas\s*range|gas\s*stove)\b/i.test(text)) appSet.add('Gas Range');
    else if (/\b(?:electric\s*range|electric\s*stove|range|stove)\b/i.test(text)) appSet.add('Range / Oven');
    if (/\b(?:double\s*ovens?)\b/i.test(text)) appSet.add('Double Oven');
    else if (/\bovens?\b/i.test(text) && !appSet.has('Range / Oven')) appSet.add('Oven');
    if (/\bdishwashers?\b/i.test(text)) appSet.add('Dishwasher');
    if (/\b(?:refrigerators?|fridge)\b/i.test(text)) appSet.add('Refrigerator');
    if (/\bmicrowaves?\b/i.test(text)) appSet.add('Microwave');
    if (/\bs\/r\/dw(?:\/mw)?\b/i.test(text)) {
      appSet.add('Range / Oven');
      appSet.add('Refrigerator');
      appSet.add('Dishwasher');
      if (/\bs\/r\/dw\/mw\b/i.test(text)) appSet.add('Microwave');
    } else if (/\bdw\/mw\b/i.test(text)) {
      appSet.add('Dishwasher');
      appSet.add('Microwave');
    }
    if (/\b(?:garbage\s*disposal|disposal)\b/i.test(text)) appSet.add('Garbage Disposal');
    if (/\bfreezer\b/i.test(text)) appSet.add('Freezer');
    if (/\b(?:full\s*size\s*washer|washer\s*(?:and|&|\/)\s*dryer|washer\s*and\s*dryer\s*units?)\b/i.test(text) && !/\bhook[\s-]*ups?\b|\bconnections?\b/i.test(text)) {
      appSet.add('Washer');
      appSet.add('Dryer');
    } else {
      if (/\bwashers?\b/i.test(text) && !/\bdishwasher/i.test(text) && !/\bwasher\s*hook[\s-]*ups?\b/i.test(text)) appSet.add('Washer');
      if (/\bdryers?\b/i.test(text) && !/\bdryer\s*hook[\s-]*ups?\b/i.test(text)) appSet.add('Dryer');
    }
    if (appSet.size > 0) res.appliances = Array.from(appSet);

    // 2. Garage / Parking
    const garageMatch = text.match(/\b([1-4])\s*(?:car|bay)[-\s]*garage\b/i);
    if (garageMatch) {
      res.garage_spaces = parseInt(garageMatch[1], 10);
      res.parking = `${garageMatch[1]}-Car Garage`;
    } else if (/\battached\s*garage\b/i.test(text)) {
      res.parking = 'Attached Garage';
    } else if (/\bdetached\s*garage\b/i.test(text)) {
      res.parking = 'Detached Garage';
    } else if (/\bgarage\b/i.test(text) && !/\bno\s+garage\b/i.test(text)) {
      res.parking = 'Garage';
    } else if (/\bcarport\b/i.test(text)) {
      res.parking = 'Carport';
    } else if (/\b(?:off-street\s*parking|off\s*street\s*parking|driveway)\b/i.test(text)) {
      res.parking = 'Off-Street Parking';
    }

    // 3. Laundry
    if (/\b(?:washer\s*(?:and|&|\/)\s*dryer\s*hook[\s-]*ups?|w\/d\s*(?:hook[\s-]*ups?|connections?)|washer\s*(?:and|&|\/)\s*dryer\s*connections?|washer\s*hook[\s-]*ups?|dryer\s*hook[\s-]*ups?|laundry\s*hook[\s-]*ups?)\b/i.test(text)) {
      res.laundry_type = 'Hookups';
    } else if (/\b(?:separate\s*laundry\s*room|laundry\s*room|in[-\s]*unit\s*(?:washer|laundry)|washer\s*(?:and|&|\/)\s*dryer\s*(?:in[-\s]*unit|included|provided))\b/i.test(text)) {
      res.laundry_type = 'In Unit';
    } else if (/\b(?:shared\s*laundry|on-site\s*laundry)\b/i.test(text)) {
      res.laundry_type = 'On-Site Laundry';
    }

    // 4. Flooring
    const floorSet = new Set();
    if (/\b(?:hardwood|hardwood\s*floors?|wood\s*floors?)\b/i.test(text)) floorSet.add('Hardwood');
    if (/\b(?:carpet|carpeted|carpeting)\b/i.test(text)) floorSet.add('Carpet');
    if (/\b(?:tile|ceramic\s*tile|tiled)\b/i.test(text)) floorSet.add('Tile');
    if (/\b(?:vinyl|luxury\s*vinyl|lvp|plank)\b/i.test(text)) floorSet.add('Vinyl Plank');
    if (floorSet.size > 0) res.flooring = Array.from(floorSet);

    // 5. HVAC
    if (/\b(?:central\s*air|central\s*a\/c|central\s*ac|central\s*cooling)\b/i.test(text)) {
      res.cooling_type = 'Central Air';
      res.has_central_air = true;
    }
    if (/\b(?:wall\s*furnace|forced\s*air|heat\s*pump|central\s*heat)\b/i.test(text)) {
      if (/\bwall\s*furnace\b/i.test(text)) res.heating_type = 'Wall Furnace';
      else if (/\bheat\s*pump\b/i.test(text)) res.heating_type = 'Heat Pump';
      else res.heating_type = 'Forced Air Heat';
    }

    // 6. Amenities (Strict source-truth: never claim Fenced Yard without an explicit fence mention)
    const extraAmenities = [];
    if (/\b(?:swimming\s*pool|pool)\b/i.test(text)) extraAmenities.push('Swimming Pool');
    if (/\b(?:fenced\s*(?:yard|backyard|lawn)|privacy\s*fence|fully\s*fenced)\b/i.test(text)) {
      extraAmenities.push('Private Fenced Yard');
    } else if (/\b(?:private\s*backyard|landscaped\s*backyard)\b/i.test(text)) {
      extraAmenities.push('Private Backyard');
    } else if (/\b(?:backyard|large\s*yard)\b/i.test(text)) {
      extraAmenities.push('Backyard');
    }
    if (/\b(?:patio|balcony|deck)\b/i.test(text)) extraAmenities.push('Patio / Outdoor Living Area');
    if (/\bfireplaces?\b/i.test(text)) extraAmenities.push('Fireplace');
    if (/\bbasement\b/i.test(text) && !/\bno\s*basement\b/i.test(text)) {
      extraAmenities.push('Basement Storage');
      res.has_basement = true;
    }
    if (extraAmenities.length > 0) res.amenities = extraAmenities;

    return res;
  }

  function detectPropType(homeType, descText, titleText, addressText) {
    const fullText = (String(descText || '') + ' ' + String(titleText || '') + ' ' + String(addressText || '')).toLowerCase();

    // Strict Duplex check (Rule 6B)
    if (/\b(?:1\/2\s*duplex|half\s*duplex|half-duplex|duplex|side-by-side|two-family)\b/i.test(fullText)) {
      return 'DUPLEX';
    }
    // Strict Townhouse check (Rule 6B)
    if (/\b(?:townhouse|townhome|rowhouse|row-house)\b/i.test(fullText)) {
      return 'TOWNHOUSE';
    }

    // Clean out agent/manager contact signatures before evaluating apartment keywords so broker lines do not trigger false positives
    const cleanDesc = String(descText || '')
      .replace(/(?:call|contact|managed by|professionally managed|agent|broker|cell|phone|realtor|showing)[\s\S]{0,120}apartments?/gi, '')
      .toLowerCase();
    const combinedDesc = (cleanDesc + ' ' + String(titleText || '')).toLowerCase();

    if (/\b(?:apartment|unit complex|multi-family|high-rise|mid-rise)\b/i.test(combinedDesc)) {
      if (!/\b(?:single family|single-family|craftsman home|detached house)\b/i.test(combinedDesc)) {
        return 'APARTMENT';
      }
    }

    // Detached Single Family cues
    if (/\b(?:single family|single-family|detached single family|detached house|craftsman home)\b/i.test(fullText)) {
      return 'SINGLE_FAMILY';
    }

    const t = (homeType || '').toUpperCase().replace(/[^A-Z_]/g, '_');
    return TYPE_MAP[t] || t || 'SINGLE_FAMILY';
  }
  function buildTitle(beds, propType, city, street, rawTitle, state, zip, baths, sqft, yearBuilt) {
    const typeNames = {
      'SINGLE_FAMILY': 'Single-Family Home',
      'TOWNHOUSE': 'Townhome',
      'DUPLEX': 'Duplex',
      'APARTMENT': 'Apartment Unit'
    };
    const tName = typeNames[(propType || '').toUpperCase()] || 'Residence';
    const cityName = city || 'Property';
    return `${cityName} ${tName}`;
  }

  function cleanForSaleText(text) {
    if (!text) return null;
    let s = String(text);
    s = s.replace(/(?:(?<=[\n.!?])|\A)\s*[-*•]?[^\n.!?]*\b(?:for\s+sale|listed\s+for\s+sale|on\s+the\s+market|priced\s+to\s+sell|motivated\s+seller|mortgage|down\s*payment|fha|conventional\s+financing|va\s+loan|seller\s+financing|title\s+company|escrow|closing\s+costs?|earnest\s+money|open\s+house|investor\s+special|cash\s+flow|arv\b|opendoor\s+brokerage|make\s+an\s+offer)\b[^\n.!?]*[.!?]?/gi, ' ');
    s = s.replace(/(?:(?<=[\n.!?])|\A)\s*[-*•]?[^\n.!?]*\bsecurity\s+deposit\b[^\n.!?]*[.!?]?/gi, ' ');
    s = s.replace(/(?:(?<=[\n.!?])|\A)\s*[-*•]?[^\n.!?]*\b(?:available\s+(?:now|immediately|today|soon|for\s+rent|on\s+\w+|from\s+\w+)|move-?in\s+ready|ready\s+for\s+(?:immediate\s+)?move-?in|available\s+date)\b[^\n.!?]*[.!?]?/gi, ' ');
    s = s.replace(/,\s*\./g, '.').replace(/\band\s*\./gi, '.').replace(/[ \t]{2,}/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n');
    s = s.trim();
    return s || null;
  }

  function canonicalZillowUrl(url, zpid) {
    if (!zpid) return url;
    const m = url.match(/(https?:\/\/[^/]+\/homedetails\/[^/]+)\/\d+_zpid\/?/i);
    if (m) {
      const urlZpid = (url.match(/(\d+)_zpid/i) || [])[1];
      if (urlZpid && urlZpid !== zpid) {
        return m[1] + '/' + zpid + '_zpid/';
      }
    }
    return url;
  }

  // ── Canonical Utility Matrix & Minimal Cleanup Helpers ─────────
  const CP_STANDARD_UTILITY_KEYS = [
    'electric', 'gas', 'water', 'sewer', 'trash', 'recycling',
    'internet', 'cable', 'hoa', 'lawn_care', 'snow_removal',
    'pest_control', 'pool_maintenance',
  ];

  function stripFeaturePrefix(val, kind) {
    if (val == null) return null;
    const raw = String(val).trim();
    if (!raw) return null;
    const re = kind === 'heating'
      ? /^(?:heating\s*features?|heat(?:ing)?|hvac)\s*[:\-–]\s*/i
      : /^(?:cooling\s*features?|cool(?:ing)?|a\/?c|hvac)\s*[:\-–]\s*/i;
    const cleaned = raw.replace(re, '').trim();
    return cleaned || null;
  }

  function toUtilityList(v) {
    if (!v) return [];
    if (Array.isArray(v)) return v.map(x => String(x || '').trim()).filter(Boolean);
    if (typeof v === 'string') {
      const t = v.trim();
      if (!t || t === '[]') return [];
      if (t.startsWith('[')) {
        try {
          const parsed = JSON.parse(t);
          if (Array.isArray(parsed)) return parsed.map(x => String(x || '').trim()).filter(Boolean);
        } catch (_) {}
      }
      return t.split(',').map(s => s.trim()).filter(Boolean);
    }
    return [];
  }

  function matchUtilityTokensExt(text) {
    const low = String(text || '').toLowerCase();
    const hits = [];
    if (/\belectric|electricity\b/.test(low)) hits.push('electric');
    if (/\bgas|natural\s+gas|propane\b/.test(low)) hits.push('gas');
    if (/\bwater\b/.test(low) && !/\bwaterfront|water\s+heater|water\s+softener\b/.test(low)) hits.push('water');
    if (/\bsewer|septic\b/.test(low)) hits.push('sewer');
    if (/\btrash|garbage|refuse\b/.test(low)) hits.push('trash');
    if (/\brecycl/.test(low)) hits.push('recycling');
    if (/\binternet|wifi|fiber\b/.test(low)) hits.push('internet');
    if (/\bcable|satellite\b/.test(low)) hits.push('cable');
    if (/\bhoa|association\b/.test(low)) hits.push('hoa');
    if (/\blawn|landscap|yard\s+care\b/.test(low)) hits.push('lawn_care');
    if (/\bsnow\b/.test(low)) hits.push('snow_removal');
    if (/\bpest\b/.test(low)) hits.push('pest_control');
    if (/\bpool\s+maint/.test(low)) hits.push('pool_maintenance');
    return hits;
  }

  function buildCanonicalUtilityMatrix(payload) {
    const ud = (payload.utility_details && typeof payload.utility_details === 'object' && !Array.isArray(payload.utility_details))
      ? payload.utility_details
      : {};
    const existing = (ud.utility_matrix && typeof ud.utility_matrix === 'object' && !Array.isArray(ud.utility_matrix))
      ? ud.utility_matrix
      : null;

    const matrix = {};
    for (const k of CP_STANDARD_UTILITY_KEYS) {
      matrix[k] = { responsibility: 'n/a', notes: '' };
    }
    if (existing) {
      for (const k of Object.keys(existing)) {
        const entry = existing[k];
        if (!entry) continue;
        if (typeof entry === 'string') {
          const low = entry.toLowerCase().trim();
          matrix[k] = {
            responsibility: (low === 'tenant' || low === 'landlord' || low === 'shared') ? low : 'n/a',
            notes: '',
          };
        } else if (typeof entry === 'object' && !Array.isArray(entry)) {
          const low = String(entry.responsibility || '').toLowerCase().trim();
          matrix[k] = {
            responsibility: (low === 'tenant' || low === 'landlord' || low === 'shared') ? low : 'n/a',
            notes: typeof entry.notes === 'string' ? entry.notes.slice(0, 500) : '',
          };
        }
      }
      return matrix;
    }

    const includedList = [
      ...toUtilityList(ud.utilities_included_confirmed),
      ...toUtilityList(payload.utilities_included),
    ];
    for (const item of includedList) {
      if (/^(?:none|no|n\/a)$/i.test(item)) continue;
      const isTenant = /\b(?:tenant|renter|resident)\b/i.test(item) && !/\b(?:included|landlord|owner|paid)\b/i.test(item);
      for (const k of matchUtilityTokensExt(item)) {
        if (isTenant) {
          if (matrix[k].responsibility === 'n/a') matrix[k] = { responsibility: 'tenant', notes: item };
        } else {
          matrix[k] = { responsibility: 'landlord', notes: item };
        }
      }
    }

    for (const item of toUtilityList(ud.utilities)) {
      if (/^(?:none|no|n\/a)$/i.test(item)) continue;
      const isTenantPaid = /\b(?:tenant|renter|resident)\b/i.test(item);
      const isLandlordPaid = /\b(?:landlord|owner|included|paid)\b/i.test(item);
      for (const k of matchUtilityTokensExt(item)) {
        if (isLandlordPaid) {
          matrix[k] = { responsibility: 'landlord', notes: item };
        } else if (isTenantPaid && matrix[k].responsibility === 'n/a') {
          matrix[k] = { responsibility: 'tenant', notes: item };
        }
      }
    }

    const serviceHints = [
      ['electric', ud.electric],
      ['gas', ud.gas],
      ['water', ud.water_source],
      ['sewer', ud.sewer],
      ['trash', ud.trash],
      ['recycling', ud.recycling],
      ['internet', ud.internet_availability],
      ['cable', ud.cable],
    ];
    for (const [key, val] of serviceHints) {
      const list = toUtilityList(val).filter(s => !/^(?:none|no|n\/a)$/i.test(s));
      if (list.length > 0 && matrix[key].responsibility === 'n/a') {
        matrix[key] = { responsibility: 'tenant', notes: list.join(', ') };
      }
    }

    return matrix;
  }

  function scrubListingDescriptionMinimal(raw) {
    if (raw == null) return null;
    let text = String(raw).trim();
    if (!text) return null;
    // Preserve authentic prose — apply only minimal privacy/invariant scrubbing
    text = text.replace(/https?:\/\/(?:www\.)?(?:zillow|realtor|apartments|redfin|turbotenant|rentspree|appfolio|insidemaps)\.com[^\s)>]*/gi, '');
    text = text.replace(/(?:free\s+application(?:\s+fee)?|\$0(?:\.00)?\s+application(?:\s+fee)?|application\s+fee\s+(?:is\s+)?waived|no\s+application\s+fee)/gi, '$50 application fee');
    text = text.replace(/[^.!?\n]*\b10\/30\/2026\b[^.!?\n]*[.!?]?/gi, '');
    text = text.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    return text || null;
  }

  // ── Base payload ─────────────────────────────────────────────
  function basePayload(source, id, url, overrides) {
    const out = Object.assign({
      source, source_listing_id: id, source_url: url,
      title: null, address: null, unit_number: null, city: null, state: null, zip: null, lat: null, lng: null,
      monthly_rent: null, bedrooms: null, bathrooms: null, half_bathrooms: null, total_bathrooms: null,
      square_footage: null, year_built: null, lot_size_sqft: null, floors: null,
      garage_spaces: null, total_units: null, property_type: null, property_subtype: null,
      description: null, original_description: null, showing_instructions: null,
      neighborhood: null, county: null, location_context: null, pets_allowed: null,
      pet_types_allowed: null, pet_weight_limit: null, pet_details: null,
      available_date: null, listed_at: null, source_last_updated_at: null, source_status: null,
      minimum_lease_months: null, lease_terms: null,
      smoking_allowed: null, security_deposit: null, pet_deposit: null, admin_fee: null,
      parking_fee: null, application_fee: null, hoa_fee: null, hoa_fee_frequency: null,
      tax_annual_amount: null, last_months_rent: null,
      move_in_special: null, parking: null, ev_charging: null,
      amenities: null, appliances: null, flooring: null,
      utilities_included: null, heating_type: null, cooling_type: null, laundry_type: null,
      virtual_tour_url: null, has_basement: null, has_central_air: null,
      original_image_urls: '[]', photo_metadata: null, agent_name: null, broker_name: null,
      structural_details: null, utility_details: null, financial_details: null, location_details: null,
      floor_plans: null, videos: null, source_raw_payload: null,
      _import: 'browser-extension-v5.0-resilient'
    }, overrides);

    if (out.heating_type) out.heating_type = stripFeaturePrefix(out.heating_type, 'heating');
    if (out.cooling_type) out.cooling_type = stripFeaturePrefix(out.cooling_type, 'cooling');

    // Preserve original_description verbatim; run minimal privacy/invariant scrub on description only
    if (out.original_description == null && out.description != null) {
      out.original_description = String(out.description);
    }
    if (out.description != null) {
      out.description = scrubListingDescriptionMinimal(out.description);
    }

    // Emit canonical 13-key utility_details.utility_matrix across all 8 portals
    const baseUd = (out.utility_details && typeof out.utility_details === 'object' && !Array.isArray(out.utility_details))
      ? out.utility_details
      : {};
    const matrix = buildCanonicalUtilityMatrix(out);
    const hasAssigned = Object.keys(matrix).some(k => matrix[k].responsibility !== 'n/a');
    if (hasAssigned || Object.keys(baseUd).length > 0) {
      out.utility_details = Object.assign({}, baseUd, { utility_matrix: matrix });
    }

    return out;
  }

  // ── Zillow Floor-Plan & Unit-Option Fragment Merging (ported from v44) ──
  function parseZillowUnitOption(value, sourceOrder, sourceKind) {
    if (!value || typeof value !== 'object') return null;
    const rawUnitNumber = value.unitNumber ?? value.unit_number ?? value.apartmentNumber ??
      value.apartment_number ?? value.unitLabel ?? value.unit_label ?? value.unit ?? null;
    const unitNumber = rawUnitNumber && typeof rawUnitNumber === 'object'
      ? rawUnitNumber.unitNumber ?? rawUnitNumber.unit_number ??
        rawUnitNumber.number ?? rawUnitNumber.label ?? rawUnitNumber.name ?? rawUnitNumber.value ?? null
      : rawUnitNumber;
    const unitLabel = unitNumber == null ? null : String(unitNumber).trim().replace(/^unit\s+/i, '');
    const validUnitLabel = isValidZillowUnitLabel(unitLabel) ? unitLabel : null;
    const rawFloorPlan = value.floorPlanName ?? value.floor_plan_name ??
      value.floorplanName ?? value.floorPlan ?? value.floor_plan ?? value.layoutName ?? value.layout_name;
    const parsedFloorPlanName = rawFloorPlan && typeof rawFloorPlan === 'object'
      ? rawFloorPlan.name ?? rawFloorPlan.title ?? rawFloorPlan.label ?? null
      : rawFloorPlan;
    const floorPlanName = parsedFloorPlanName == null ||
        /^(?:unit|floor[\s_-]*plan|plan)$/i.test(String(parsedFloorPlanName).trim())
      ? null
      : String(parsedFloorPlanName).trim();
    const rawBeds = value.bedrooms ?? value.beds ?? value.bedroomCount ??
      value.bedroom_count ?? value.bedCount ?? value.bed_count;
    const bedValue = rawBeds && typeof rawBeds === 'object'
      ? rawBeds.min ?? rawBeds.minimum ?? rawBeds.value ?? rawBeds.count
      : rawBeds;
    const bedText = String(bedValue ?? '');
    const bedMatch = bedText.match(/(\d+(?:\.\d+)?)/);
    const bedrooms = /\bstudio\b/i.test(bedText) ? 0 : (bedMatch ? Number(bedMatch[1]) : null);
    const rawBaths = value.bathrooms ?? value.baths ?? value.bathroomCount ??
      value.bathroom_count ?? value.bathCount ?? value.bath_count;
    const bathValue = rawBaths && typeof rawBaths === 'object'
      ? rawBaths.min ?? rawBaths.minimum ?? rawBaths.value ?? rawBaths.count
      : rawBaths;
    const baths = parseBaths(bathValue, '');
    const rawSqft = value.squareFootage ?? value.square_footage ?? value.sqft ??
      value.squareFeet ?? value.square_feet ?? value.minSquareFootage ??
      value.min_square_footage ?? value.livingArea ?? value.area;
    const sqftValue = rawSqft && typeof rawSqft === 'object'
      ? rawSqft.min ?? rawSqft.minimum ?? rawSqft.value
      : rawSqft;
    const sqftMatch = String(sqftValue ?? '').replace(/,/g, '').match(/\d+/);
    const squareFootage = sqftMatch ? Number(sqftMatch[0]) : null;
    const priceValue = value.monthlyRent ?? value.monthly_rent ?? value.startingRent ??
      value.starting_rent ?? value.minRent ?? value.min_rent ?? value.rent ??
      value.priceRange ?? value.price_range ?? value.rentRange ?? value.rent_range ??
      value.price ?? null;
    const price = priceValue && typeof priceValue === 'object'
      ? priceValue.min ?? priceValue.minimum ?? priceValue.lowPrice ?? priceValue.low_price ??
        priceValue.amount ?? priceValue.value ?? priceValue.price ?? null
      : priceValue;
    const rentDisplay = price == null ? null : String(price).trim();
    const rentAmount = price == null ? null : parseRent(price);
    if (unitLabel != null && !validUnitLabel && !floorPlanName) return null;
    if (!validUnitLabel && !floorPlanName && bedrooms == null && baths.bathrooms == null && squareFootage == null) return null;

    return {
      source_kind: validUnitLabel ? 'available_unit' : 'floor_plan',
      unit_number: validUnitLabel || null,
      floor_plan_name: floorPlanName == null ? null : String(floorPlanName).trim(),
      bedrooms,
      bathrooms: baths.bathrooms,
      half_bathrooms: baths.half_bathrooms,
      square_footage: squareFootage,
      monthly_rent: validUnitLabel ? rentAmount : null,
      starting_rent: validUnitLabel ? null : rentAmount,
      rent_display: rentDisplay,
      source_order: sourceOrder,
    };
  }

  function getZillowRentBasis(doc) {
    const headers = doc && typeof doc.querySelectorAll === 'function'
      ? Array.from(doc.querySelectorAll('th, [role="columnheader"]'))
        .map(header => String(header.innerText || header.textContent || '').trim())
      : [];
    if (headers.length) {
      const hasTotalMonthlyPrice = headers.some(text => /\btotal\s+monthly\s+(?:leasing\s+)?price\b/i.test(text));
      const hasBaseRent = headers.some(text => /\bbase\s+rent\b/i.test(text));
      if (hasTotalMonthlyPrice !== hasBaseRent) {
        return hasTotalMonthlyPrice ? 'total_monthly_price' : 'base_rent';
      }
      return null;
    }

    return null;
  }

  function isValidZillowUnitLabel(value) {
    const label = String(value == null ? '' : value).trim().replace(/^#/, '');
    return /^(?:\d{1,6}[a-z]?|[a-z]{1,3}\d{1,5}|[a-z]|[a-z]{1,4}-\d{1,5}|\d{1,4}[a-z]?-\d{1,4})$/i.test(label);
  }

  function zillowUnitOptionKey(option) {
    if (option.source_kind === 'available_unit' && isValidZillowUnitLabel(option.unit_number)) {
      return 'unit:' + String(option.unit_number).toLowerCase();
    }
    return [
      'floor-plan',
      String(option.floor_plan_name || '').trim().toLowerCase(),
      option.bedrooms,
      option.bathrooms,
      option.square_footage,
      option.starting_rent,
    ].join('|');
  }

  function zillowUnitOptionCompleteness(option) {
    return [
      option.floor_plan_name,
      option.bedrooms,
      option.bathrooms,
      option.half_bathrooms,
      option.square_footage,
      option.monthly_rent,
      option.starting_rent,
    ].filter(value => value !== null && value !== undefined && value !== '').length;
  }

  function mergeZillowFloorPlanOptions(left, right) {
    if (!left || !right || left.source_kind !== 'floor_plan' || right.source_kind !== 'floor_plan') return null;
    const leftName = String(left.floor_plan_name || '').trim().toLowerCase();
    const rightName = String(right.floor_plan_name || '').trim().toLowerCase();
    if (leftName && rightName && leftName !== rightName) return null;
    const fields = ['bedrooms', 'bathrooms', 'half_bathrooms', 'square_footage', 'starting_rent'];
    if (fields.some(field => left[field] != null && right[field] != null && left[field] !== right[field])) return null;
    const sharedIdentity = (left.square_footage != null && left.square_footage === right.square_footage) ||
      (left.starting_rent != null && left.starting_rent === right.starting_rent);
    if (!leftName && !rightName && !sharedIdentity) return null;
    if ((!leftName || !rightName) &&
        (left.bedrooms == null || left.bedrooms !== right.bedrooms ||
          left.bathrooms == null || left.bathrooms !== right.bathrooms || !sharedIdentity)) return null;

    const merged = Object.assign({}, left);
    fields.forEach(field => {
      if (merged[field] == null) merged[field] = right[field];
    });
    merged.floor_plan_name = left.floor_plan_name || right.floor_plan_name || null;
    merged.rent_display = left.rent_display || right.rent_display || null;
    merged.source_order = Math.min(left.source_order ?? Number.MAX_SAFE_INTEGER, right.source_order ?? Number.MAX_SAFE_INTEGER);
    return merged;
  }

  function addZillowUnitOption(options, option) {
    if (!option) return;
    for (const [key, existing] of options.entries()) {
      const merged = mergeZillowFloorPlanOptions(existing, option);
      if (!merged) continue;
      options.delete(key);
      options.set(zillowUnitOptionKey(merged), merged);
      return;
    }
    const key = zillowUnitOptionKey(option);
    const existing = options.get(key);
    if (!existing || zillowUnitOptionCompleteness(option) > zillowUnitOptionCompleteness(existing)) {
      options.set(key, option);
    }
  }

  function mergeZillowFloorPlanFragments(source) {
    const options = source.slice();
    const groupKey = option => [option.bedrooms, option.bathrooms, option.half_bathrooms].join('|');
    const groups = new Map();
    options.forEach(option => {
      if (!option || option.source_kind !== 'floor_plan' || option.bedrooms == null || option.bathrooms == null) return;
      const key = groupKey(option);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(option);
    });

    const replacements = new Map();
    const removed = new Set();
    groups.forEach(group => {
      const namedPrice = group.filter(option =>
        option.floor_plan_name && option.starting_rent != null && option.square_footage == null
      ).sort((a, b) => a.source_order - b.source_order);
      const sizeOnly = group.filter(option =>
        !option.floor_plan_name && option.starting_rent == null && option.square_footage != null
      ).sort((a, b) => a.source_order - b.source_order);

      if (namedPrice.length && namedPrice.length === sizeOnly.length) {
        namedPrice.forEach((plan, index) => {
          const size = sizeOnly[index];
          replacements.set(plan, Object.assign({}, plan, {
            square_footage: size.square_footage,
            source_order: Math.min(plan.source_order, size.source_order),
          }));
          removed.add(size);
        });
      }

      const hasNamedPlans = group.some(option => option.floor_plan_name);
      if (hasNamedPlans) {
        group.forEach(option => {
          if (!option.floor_plan_name && option.square_footage == null && option.starting_rent == null) {
            removed.add(option);
          }
        });
      }
    });

    return options.filter(option => !removed.has(option)).map(option => replacements.get(option) || option);
  }

  function mergeZillowUnitOptions(...sources) {
    const byKey = new Map();
    sources.forEach(source => {
      (Array.isArray(source) ? source : []).forEach(option => {
        if (!option || typeof option !== 'object') return;
        addZillowUnitOption(byKey, option);
      });
    });
    return mergeZillowFloorPlanFragments(Array.from(byKey.values())).map((option, index) =>
      Object.assign({}, option, { source_order: index })
    );
  }

  function parseZillowUnitText(text, sourceOrder, sourceKind, unitNumber, floorPlanName) {
    const normalized = String(text || '').replace(/\s+/g, ' ').trim();
    if (!normalized) return null;
    const bedMatch = normalized.match(/\b(\d+(?:\.\d+)?)\s*(?:bd|beds?|bedrooms?)\b/i);
    const studio = /\bstudio\b/i.test(normalized);
    const bathMatch = normalized.match(/\b(\d+(?:\.\d+)?)\s*(?:ba|baths?|bathrooms?)\b/i);
    const sqftMatch = normalized.match(/\b([\d,]+)\s*(?:sqft|sq\s*ft|square\s*feet)\b/i);
    const prices = [...normalized.matchAll(/\$\s*([\d,]+(?:\.\d{1,2})?)(?:\s*\+)?/g)]
      .filter(match => !/\b(?:application|admin|deposit|fee|special|discount|concession)\b/i.test(
        normalized.slice(Math.max(0, match.index - 24), match.index)
      ));
    const priceMatch = prices.length ? prices[0] : null;
    const priceText = priceMatch ? priceMatch[0].replace(/\s+/g, '') : null;
    if ((!priceText && sourceKind !== 'floor_plan') ||
        (!unitNumber && !studio && !bedMatch && !bathMatch && !sqftMatch)) return null;

    return parseZillowUnitOption({
      unitNumber,
      floorPlanName,
      bedrooms: studio ? 0 : (bedMatch ? bedMatch[1] : null),
      bathrooms: bathMatch ? bathMatch[1] : null,
      squareFootage: sqftMatch ? sqftMatch[1] : null,
      monthlyRent: priceText,
    }, sourceOrder, sourceKind);
  }

  function extractZillowUnitOptions(prop, doc, pageData) {
    const options = new Map();
    const add = option => {
      addZillowUnitOption(options, option);
    };
    const optionCount = () => options.size;
    const sourceArrays = [
      ['units', 'available_unit'], ['availableUnits', 'available_unit'],
      ['available_units', 'available_unit'], ['unitsAvailable', 'available_unit'],
      ['unitDetails', 'available_unit'], ['unit_details', 'available_unit'],
      ['floorPlans', 'floor_plan'], ['floorplans', 'floor_plan'],
      ['floor_plans', 'floor_plan'], ['floorPlanList', 'floor_plan'],
      ['floorPlanData', 'floor_plan'], ['unitTypes', 'floor_plan'], ['unit_types', 'floor_plan'],
    ];
    sourceArrays.forEach(([key, kind]) => {
      if (!Array.isArray(prop && prop[key])) return;
      prop[key].forEach(item => add(parseZillowUnitOption(item, optionCount(), kind)));
    });

    const visited = new Set();
    let visitedCount = 0;
    const walkUnitArrays = (node, parentKey, depth) => {
      if (typeof node === 'string' && /(?:gdpClientCache|unit|floor[\s_-]*plan|layout)/i.test(parentKey)) {
        try {
          walkUnitArrays(JSON.parse(node), parentKey, depth + 1);
        } catch (_) {}
        return;
      }
      if (!node || typeof node !== 'object' || visited.has(node) || depth > 10 || visitedCount >= 10000) return;
      visited.add(node);
      visitedCount++;
      if (Array.isArray(node)) {
        if (/(?:unit|floor[\s_-]*plan|layout|inventory|rent[\s_-]*option)/i.test(parentKey)) {
          const kind = /floor|plan|layout/i.test(parentKey) ? 'floor_plan' : 'available_unit';
          node.forEach(item => add(parseZillowUnitOption(item, optionCount(), kind)));
        }
        node.forEach(item => {
          if (item && typeof item === 'object') walkUnitArrays(item, parentKey, depth + 1);
        });
        return;
      }
      Object.keys(node).forEach(key => {
        const child = node[key];
        if (child && (typeof child === 'object' ||
          (typeof child === 'string' && /(?:gdpClientCache|unit|floor[\s_-]*plan|layout)/i.test(key)))) {
          walkUnitArrays(child, key, depth + 1);
        }
      });
    };
    walkUnitArrays(prop, '', 0);
    if (pageData && pageData !== prop) walkUnitArrays(pageData, '', 0);

    const rowTexts = [];
    if (doc && typeof doc.querySelectorAll === 'function') {
      const rows = doc.querySelectorAll([
        'tr', '[role="row"]', '[data-testid*="unit"]', '[data-test*="unit"]',
        '[data-testid*="floorplan"]', '[data-testid*="floor-plan"]',
        '[data-test*="floorplan"]', '[data-test*="floor-plan"]',
        '[class*="floorplan"]', '[class*="floorPlan"]', '[class*="floor-plan"]',
        '[role="listitem"]', 'article', 'li', 'div',
      ].join(', '));
      Array.from(rows).slice(0, 1000).forEach(row => {
        const text = String(row.innerText || row.textContent || '').trim();
        if (!text || text.length > 2000) return;
        const className = row.className && typeof row.className === 'string' ? row.className : '';
        const descriptor = [
          row.getAttribute && row.getAttribute('data-testid'),
          row.getAttribute && row.getAttribute('data-test'),
          row.getAttribute && row.getAttribute('aria-label'),
          className,
          row.getAttribute && row.getAttribute('data-unit-number'),
          row.getAttribute && row.getAttribute('data-unit'),
          row.getAttribute && row.getAttribute('data-floor-plan-name'),
        ].filter(Boolean).join(' ');
        let unitNumber = null;
        if (row.getAttribute) {
          unitNumber = row.getAttribute('data-unit-number') || row.getAttribute('data-unit') ||
            row.getAttribute('data-apartment-number');
        }
        const explicitUnit = text.match(/\bunit\s+#?([a-z0-9-]+)\b/i);
        if (!unitNumber && explicitUnit && isValidZillowUnitLabel(explicitUnit[1])) unitNumber = explicitUnit[1];
        if (!isValidZillowUnitLabel(unitNumber)) unitNumber = null;
        if (!unitNumber && row.querySelectorAll) {
          const cells = row.querySelectorAll('td, [role="cell"]');
          const firstCell = cells && cells.length ? String(cells[0].innerText || cells[0].textContent || '').trim() : '';
          if (isValidZillowUnitLabel(firstCell)) unitNumber = firstCell;
        }
        const hasPlanFacts = /(?:\bstudio\b|\b\d+(?:\.\d+)?\s*(?:bd|beds?|bedrooms?)\b)/i.test(text) &&
          (/\b\d+(?:\.\d+)?\s*(?:ba|baths?|bathrooms?)\b/i.test(text) ||
            /\b[\d,]+\s*(?:sqft|sq\s*ft|square\s*feet)\b/i.test(text));
        if (unitNumber || /floor[\s_-]*plan|floorplan|layout/i.test(descriptor) ||
            (hasPlanFacts && !/\bunit\s+#?[a-z0-9-]+\b/i.test(text))) {
          rowTexts.push({
            text,
            unitNumber,
            descriptor,
            floorPlanName: row.getAttribute && row.getAttribute('data-floor-plan-name'),
          });
        }
      });
    }
    const bodyText = doc && doc.body && typeof doc.body.innerText === 'string' ? doc.body.innerText : '';
    const lines = bodyText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const hasUnitLabel = line => {
      const match = String(line || '').match(/\bunit\s+#?([a-z0-9-]+)\b/i);
      return Boolean(match && isValidZillowUnitLabel(match[1]));
    };
    for (let index = 0; index < lines.length; index++) {
      if (!hasUnitLabel(lines[index])) continue;
      let end = index + 1;
      while (end < lines.length && end < index + 8 && !hasUnitLabel(lines[end])) end++;
      rowTexts.push({ text: lines.slice(index, end).join(' '), unitNumber: null, descriptor: 'body-unit-row' });
    }

    rowTexts.forEach(row => {
      const explicitUnit = row.text.match(/\bunit\s+#?([a-z0-9-]+)\b/i);
      const unitNumber = isValidZillowUnitLabel(row.unitNumber)
        ? row.unitNumber
        : (explicitUnit && isValidZillowUnitLabel(explicitUnit[1]) ? explicitUnit[1] : null);
      if (unitNumber) {
        add(parseZillowUnitText(row.text, optionCount(), 'available_unit', unitNumber, null));
      } else {
        const lines = row.text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const firstLine = lines.find(line =>
          line && !/^(?:studio|\d+(?:\.\d+)?\s*(?:bd|beds?|ba|baths?|bedrooms?|bathrooms?)|[\d,]+\s*(?:sqft|sq\s*ft|square\s*feet)|starting\s+(?:at|from)|from\s+\$|see\s+(?:all|availability)|available\s+units?)\b/i.test(line) &&
          !/\$\s*[\d,]+/.test(line)
        );
        const hintedName = row.floorPlanName && String(row.floorPlanName)
          .replace(/^(?:floor[\s_-]*plan|plan)[\s:_-]*/i, '').trim();
        const candidateName = hintedName && !/floor[\s_-]*plan|^unit$/i.test(hintedName)
          ? hintedName
          : firstLine;
        const floorPlanName = candidateName && /^[a-z][a-z0-9 ._-]{0,24}$/i.test(candidateName) &&
          !/^(?:unit|floor plan|plan|availability|pricing)$/i.test(candidateName)
          ? candidateName
          : null;
        add(parseZillowUnitText(row.text, optionCount(), 'floor_plan', null, floorPlanName));
      }
    });
    return mergeZillowFloorPlanFragments(Array.from(options.values())).map((option, index) =>
      Object.assign({}, option, { source_order: index })
    );
  }

  function hasUsefulZillowCommunityData(payload) {
    return Boolean(payload && (
      payload.community_starting_rent != null ||
      (Array.isArray(payload.unit_options) && payload.unit_options.length > 0)
    ));
  }

  // ── Zillow Primary NextData Extractor ─────────────────────────
  function extractZillowNextData(doc, url) {
    const nd = getNextData(doc);
    if (!nd) return null;

    let prop = null;
    const cachePaths = [
      ['props', 'pageProps', 'componentProps', 'gdpClientCache'],
      ['props', 'pageProps', 'initialData', 'gdpClientCache'],
      ['props', 'pageProps', 'gdpClientCache'],
      ['props', 'pageProps', 'initialReduxState', 'gdpClientCache'],
    ];
    for (const path of cachePaths) {
      if (prop) break;
      try {
        let node = nd;
        for (const key of path) { node = node[key]; if (!node) break; }
        if (!node) continue;
        const cache = typeof node === 'string' ? JSON.parse(node) : node;
        if (!cache || typeof cache !== 'object') continue;
        for (const k of Object.keys(cache)) {
          const v = cache[k];
          if (!v || typeof v !== 'object') continue;
          if (v.property && v.property.zpid) { prop = v.property; break; }
          if (v.data && v.data.property && v.data.property.zpid) { prop = v.data.property; break; }
          if (v.zpid !== undefined && (v.bedrooms !== undefined || v.price !== undefined || v.address !== undefined)) { prop = v; break; }
        }
      } catch (_) {}
    }
    if (!prop) {
      try {
        const cp = nd.props && nd.props.pageProps && nd.props.pageProps.componentProps;
        if (cp && cp.homeDetails && cp.homeDetails.zpid) prop = cp.homeDetails;
      } catch (_) {}
    }
    if (!prop) return null;

    const rf   = prop.resoFacts || {};
    const addr = prop.address   || {};
    const zpid = String(prop.zpid || '');
    const street = addr.streetAddress || prop.streetAddress || '';
    const unitNumber = addr.unitNumber || prop.unitNumber || rf.unitNumber || parseUnit(street) || null;
    const city   = addr.city    || prop.city    || '';
    const state  = addr.state   || prop.state   || '';
    const zip    = addr.zipcode || prop.zipcode || '';
    const beds   = prop.bedrooms != null ? prop.bedrooms : (prop.beds != null ? prop.beds : null);
    const rawDesc = (prop.description || '') + ' ' + (rf.description || '');
    const { bathrooms: bathVal, half_bathrooms: bathH } = resolveResoBaths(
      prop,
      rf,
      prop.bathrooms != null ? prop.bathrooms : (prop.baths != null ? prop.baths : null),
      rawDesc
    );
    const lat    = prop.latitude  || (prop.latLong && prop.latLong.latitude)  || null;
    const lng    = prop.longitude || (prop.latLong && prop.latLong.longitude) || null;
    const sqft   = prop.livingArea || prop.area || prop.livingAreaValue || rf.livingArea || null;
    let yr       = prop.yearBuilt || rf.yearBuilt || rf.yearBuiltEffective || null;
    const hood   = prop.neighborhoodName || prop.neighborhood || rf.subdivision || rf.subdivisionName || (prop.parentRegion && prop.parentRegion.name) || (prop.adTargets && prop.adTargets.neighborhood) || addr.neighborhood || null;
    const county = prop.county || addr.county || null;
    const vtour  = prop.virtualTourUrl || prop.threeDimensionalTourUrl || prop.tour3d || prop.view3dUrl || (rf && (rf.virtualTourUrl || rf.threeDimensionalTourUrl)) || (prop.view3dHomeId ? 'https://www.zillow.com/view-3d-home/' + prop.view3dHomeId : null) || null;
    const propType = detectPropType(prop.homeType, rawDesc, prop.title || '', street);
    const propSubType = rf.propertySubType || prop.homeSubType || rf.structureType || null;

    const ctxParts = [];
    if (prop.walkScore    != null) ctxParts.push('Walk score: '    + prop.walkScore);
    if (prop.transitScore != null) ctxParts.push('Transit score: ' + prop.transitScore);
    if (prop.bikeScore    != null) ctxParts.push('Bike score: '    + prop.bikeScore);

    const schoolObjects = [];
    const schoolList = [];
    if (Array.isArray(prop.schools) && prop.schools.length) {
      prop.schools.forEach(s => {
        if (s && s.name) {
          schoolObjects.push({
            name: s.name,
            rating: s.rating != null ? s.rating : null,
            grades: s.grades || null,
            level: s.level || null,
            distance: s.distance != null ? s.distance : null,
            type: s.type || null
          });
          schoolList.push(s.name + (s.level ? ' (' + s.level + ')' : ''));
        }
      });
    }
    if (rf.elementarySchool) schoolList.push('Elementary: ' + rf.elementarySchool);
    if (rf.middleOrJuniorSchool) schoolList.push('Middle: ' + rf.middleOrJuniorSchool);
    if (rf.highSchool) schoolList.push('High: ' + rf.highSchool);
    if (Array.isArray(rf.schools)) {
      rf.schools.forEach(s => {
        if (s && s.name) {
          if (!schoolObjects.some(o => o.name === s.name)) {
            schoolObjects.push({ name: s.name, level: s.level || null, grades: s.grades || null, rating: s.rating ?? null });
          }
          schoolList.push(s.name + (s.level ? ' (' + s.level + ')' : ''));
        }
      });
    }
    if (schoolList.length) ctxParts.push('Schools: ' + schoolList.slice(0, 3).join(', '));

    const amenityMap = {};
    const addA = (v) => {
      if (v && typeof v === 'string') {
        const t = v.trim();
        if (!t) return;
        // Rule 1 & Rule 14: Never ingest smoking policies or lease durations as amenity badges
        if (/smoke|smoking|tobacco/i.test(t)) return;
        if (/\b(?:\d+[\s-]*month|lease\s*term|month\s*to\s*month)\b/i.test(t)) return;
        amenityMap[t] = true;
      }
    };
    for (const t of (prop.tags || [])) addA(t);
    for (const f of [...(rf.communityFeatures || []), ...(rf.interiorFeatures || []), ...(rf.exteriorFeatures || []), ...(rf.poolFeatures || [])]) addA(f);

    let pets = prop.isPetFriendly != null ? prop.isPetFriendly : (rf.petsAllowed != null ? rf.petsAllowed : null);
    const petTypes = [];
    if (rf.catsAllowed) petTypes.push('cats');
    if (rf.dogsAllowed) petTypes.push('dogs');

    let parking = null;
    if (rf.parkingFeatures && rf.parkingFeatures.length) parking = rf.parkingFeatures.join(', ');
    else if (prop.parkingType) parking = String(prop.parkingType).replace(/_/g, ' ');

    let hasBasement = null;
    if (typeof rf.basement === 'boolean') hasBasement = rf.basement;
    else if (typeof rf.basement === 'string' && rf.basement.trim()) {
      hasBasement = !/^(?:none|no(?:\s+basement)?|false|n\/a)$/i.test(rf.basement.trim());
    }
    let hasCentralAir = rf.hasCooling === false ? false : null;
    if (Array.isArray(rf.cooling) && rf.cooling.length) {
      hasCentralAir = rf.cooling.some(c => String(c).toLowerCase().includes('central'));
    }
    let heatingType = rf.heating && rf.heating.length ? rf.heating.join(', ') : null;
    let coolingType = rf.cooling && rf.cooling.length ? rf.cooling.join(', ') : null;
    let appliances = rf.appliances ? [...rf.appliances] : [];
    let laundryType = rf.laundryFeatures && rf.laundryFeatures.length ? rf.laundryFeatures.join(', ') : null;
    let lotSizeSqft = null;
    let flooring = null;
    if (rf.flooring && Array.isArray(rf.flooring)) flooring = JSON.stringify(rf.flooring);
    else if (rf.flooring) flooring = JSON.stringify([String(rf.flooring)]);

    // --- Deep traversal of resoFacts.features categories ---
    if (Array.isArray(rf.features)) {
      rf.features.forEach(group => {
        const cat = (group.categoryName || group.name || '').toLowerCase();
        const items = group.features || group.items || [];
        if (Array.isArray(items)) {
          items.forEach(item => {
            const str = typeof item === 'string' ? item : item?.name;
            if (!str) return;
            if (cat.includes('appliance')) {
              if (!appliances.includes(str)) appliances.push(str);
            } else if (cat.includes('parking') && !parking) {
              parking = str;
            } else if (cat.includes('flooring')) {
              try {
                const cur = flooring ? JSON.parse(flooring) : [];
                if (!cur.includes(str)) cur.push(str);
                flooring = JSON.stringify(cur);
              } catch (_) {}
            } else if (cat.includes('laundry') && !laundryType) {
              laundryType = str;
            } else if (cat.includes('cooling') && !coolingType) {
              coolingType = str;
              if (str.toLowerCase().includes('central')) hasCentralAir = true;
            } else if (cat.includes('heating') && !heatingType) {
              heatingType = str;
            } else {
              addA(str);
            }
          });
        }
      });
    }

    // --- Enhanced attribute extraction from attrMap.facts and amenityCategories ---
    const factMap = {};
    if (prop.attrMap && prop.attrMap.facts && Array.isArray(prop.attrMap.facts)) {
      prop.attrMap.facts.forEach(f => {
        if (f.name && f.value) factMap[f.name.toLowerCase()] = String(f.value);
      });
    } else if (prop.attrMap && typeof prop.attrMap === 'object') {
      Object.keys(prop.attrMap).forEach(k => {
        factMap[k.toLowerCase()] = String(prop.attrMap[k]);
      });
    }

    if (factMap['year built']) yr = parseInt(factMap['year built'], 10) || yr;
    if (!yr && rawDesc) {
      const yrM = rawDesc.match(/\b(?:built|constructed)\s+(?:in\s+)?(18\d{2}|19\d{2}|20[0-2]\d)\b/i);
      if (yrM) yr = parseInt(yrM[1], 10);
    }
    if (factMap['heating']) heatingType = factMap['heating'];
    if (factMap['cooling']) {
      coolingType = factMap['cooling'];
      hasCentralAir = coolingType.toLowerCase().includes('central');
    }
    if (factMap['parking']) parking = factMap['parking'];
    if (factMap['lot size']) lotSizeSqft = extractLotSqft({ lotSize: factMap['lot size'] }, factMap) || lotSizeSqft;
    if (lotSizeSqft == null) lotSizeSqft = extractLotSqft(prop, factMap);
    if (factMap['basement']) {
      hasBasement = !/^(?:none|no(?:\s+basement)?|false|n\/a)$/i.test(factMap['basement'].trim());
    }
    if (factMap['appliances']) {
      const splitApps = factMap['appliances'].split(',').map(s => s.trim());
      splitApps.forEach(sa => { if (!appliances.includes(sa)) appliances.push(sa); });
    }
    if (factMap['laundry']) laundryType = factMap['laundry'];
    if (factMap['flooring']) {
      const splitFloors = factMap['flooring'].split(',').map(s => s.trim());
      flooring = JSON.stringify(splitFloors);
    }

    if (prop.amenityCategories && Array.isArray(prop.amenityCategories)) {
      prop.amenityCategories.forEach(cat => {
        if (cat.amenities && Array.isArray(cat.amenities)) {
          cat.amenities.forEach(a => addA(a));
          if (cat.category && cat.category.toLowerCase().includes('pet')) {
            cat.amenities.forEach(a => {
              if (/cat/i.test(a)) { petTypes.push('cats'); pets = true; }
              if (/dog/i.test(a)) { petTypes.push('dogs'); pets = true; }
            });
          }
        }
      });
    }
    // -----------------------------------------------------------------------------

    // --- In-Extractor Narrative Fallback Harvesting (Eliminates Feature Blindness) ---
    let garageSpaces = safeI(prop.garageParkingCapacity || prop.garageSpaces || rf.garageParkingCapacity || rf.garageSpaces);
    const harvested = extractFeaturesFromNarrative(rawDesc);
    if ((!appliances || appliances.length === 0) && harvested.appliances) {
      appliances = harvested.appliances;
    }
    if (!parking && harvested.parking) {
      parking = harvested.parking;
    }
    if (garageSpaces == null && harvested.garage_spaces) {
      garageSpaces = harvested.garage_spaces;
    }
    if (!laundryType && harvested.laundry_type) {
      laundryType = harvested.laundry_type;
    }
    if ((!flooring || flooring === '[]' || flooring.length === 0) && harvested.flooring) {
      flooring = JSON.stringify(harvested.flooring);
    }
    if (!coolingType && harvested.cooling_type) {
      coolingType = harvested.cooling_type;
      if (harvested.has_central_air) hasCentralAir = true;
    }
    if (!heatingType && harvested.heating_type) {
      heatingType = harvested.heating_type;
    }
    if (harvested.has_basement) hasBasement = true;
    if (harvested.amenities) {
      harvested.amenities.forEach(a => addA(a));
    }

    let utilitiesInc = Array.isArray(rf.utilitiesIncluded) && rf.utilitiesIncluded.length
      ? [...rf.utilitiesIncluded]
      : (Array.isArray(rf.utilities) ? [...rf.utilities] : []);
    if ((!utilitiesInc || !utilitiesInc.length) && factMap['utilities']) {
      utilitiesInc = factMap['utilities'].split(',').map(s => s.trim());
    }

    const evCharging = rf.electricVehicleChargingStations || rf.evCharger ||
      ((rf.parkingFeatures || []).some(f => /\bev\b|electric vehicle|charging/i.test(String(f))) ? 'EV Charging Available' : null);

    const leaseRaw = rf.leaseTerm || rf.leaseTerms || rf.minimumLease || null;
    const minLease = parseLeaseMonths(leaseRaw);
    const leaseTermsJson = leaseRaw
      ? JSON.stringify(Array.isArray(leaseRaw) ? leaseRaw : [String(leaseRaw)])
      : null;

    const ba = (prop.buildingAttributes && typeof prop.buildingAttributes === 'object') ? prop.buildingAttributes : {};
    // Note: ba.applicationFee intentionally ignored — Choice enforces $50 platform invariant
    if (Array.isArray(ba.customAmenities)) {
      ba.customAmenities.forEach(item => {
        String(item || '').split(/[?\n]+/).map(s => s.trim()).filter(Boolean).forEach(s => addA(s));
      });
    } else if (typeof ba.customAmenities === 'string') {
      ba.customAmenities.split(/[?\n]+/).map(s => s.trim()).filter(Boolean).forEach(s => addA(s));
    }
    if (Array.isArray(ba.appliances)) {
      ba.appliances.forEach(a => { const s = String(a || '').trim(); if (s && !appliances.includes(s)) appliances.push(s); });
    }
    const specialOffersList = Array.isArray(prop.specialOffers)
      ? prop.specialOffers.map(o => typeof o === 'string' ? o : (o && (o.description || o.title || o.text))).filter(Boolean)
      : (typeof prop.specialOffers === 'string' && prop.specialOffers.trim() ? [prop.specialOffers.trim()] : []);
    const moveInSpecialStr = (rf.concessions ? String(rf.concessions) : (specialOffersList.length ? specialOffersList.join('; ') : '')).slice(0, 200) || null;

    // Extract atAGlanceFacts one-time fee delta when Deposit & fees differs from One-time fees
    const glanceFacts = Array.isArray(rf.atAGlanceFacts) ? rf.atAGlanceFacts : (Array.isArray(prop.atAGlanceFacts) ? prop.atAGlanceFacts : []);
    let glanceOneTimeTotal = null;
    let glanceDepositAndFees = null;
    for (const gf of glanceFacts) {
      if (!gf || !gf.factLabel) continue;
      const lbl = String(gf.factLabel).toLowerCase();
      if (/one[- ]?time\s+fees?/.test(lbl)) glanceOneTimeTotal = parseDollarNumExt(gf.factValue);
      else if (/deposit\s*&?\s*fees?/.test(lbl)) glanceDepositAndFees = parseDollarNumExt(gf.factValue);
    }
    const atAGlanceFeeDelta = (glanceOneTimeTotal != null && glanceDepositAndFees != null && glanceOneTimeTotal > glanceDepositAndFees)
      ? Math.round((glanceOneTimeTotal - glanceDepositAndFees) * 100) / 100
      : null;

    const hoaFee = safeI(prop.monthlyHoaFee || prop.hoaFee || rf.hoaFee || (prop.hoa && prop.hoa.fee));
    const hoaFeeFreq = sanitizeHoaFeeFrequencyExt(
      rf.hoaFeeFrequency || prop.hoaFeeFrequency || (prop.hoa && prop.hoa.feeFrequency) || (prop.monthlyHoaFee ? 'Monthly' : null)
    );
    const taxAnnual = safeI(prop.taxAnnualAmount || rf.taxAnnualAmount);
    const rentNum = parseRent(prop.price || prop.unformattedPrice);
    const sqftNum = sqft ? parseInt(String(sqft), 10) : null;

    const cleanedExtInt = cleanMisclassifiedExteriorExt(rf.exteriorFeatures, rf.interiorFeatures);

    const structuralDetails = {
      architectural_style: rf.architecturalStyle || prop.architecturalStyle || null,
      construction_materials: rf.constructionMaterials || null,
      foundation_details: rf.foundationDetails || null,
      roof: rf.roofType || rf.roof || null,
      exterior_features: cleanedExtInt.exterior,
      interior_features: cleanedExtInt.interior,
      window_features: rf.windowFeatures || null,
      fencing: rf.fencing || null,
      patio_and_porch_features: rf.patioAndPorchFeatures || null,
      fireplace_features: rf.fireplaceFeatures || null,
      pool_features: rf.poolFeatures || null,
      spa_features: rf.spaFeatures || null,
      levels: rf.levels || prop.stories || rf.stories || null,
      entry_level: rf.entryLevel || null,
      accessibility_features: rf.accessibilityFeatures || null,
      parking_features: rf.parkingFeatures || null,
      other_structures: rf.otherStructures || null,
      lot_features: rf.lotFeatures || null,
      security_features: rf.securityFeatures || null,
      ev_charging: evCharging,
      attic: rf.attic ?? prop.attic ?? null,
      basement_yn: rf.basementYN ?? hasBasement,
      year_built_effective: safeI(rf.yearBuiltEffective || prop.yearBuiltEffective),
      has_building_attributes: Object.keys(ba).length > 0 ? true : null
    };

    const utilityDetails = {
      utilities_included_confirmed: Array.isArray(rf.utilitiesIncluded) ? rf.utilitiesIncluded : null,
      utilities: rf.utilities || ba.utilitiesIncluded || null,
      electric: rf.electric || null,
      gas: rf.gas || null,
      water_source: rf.waterSource || null,
      sewer: rf.sewer || null,
      green_energy: rf.greenEnergyEfficient || rf.greenBuildingVerificationType || null,
      internet_availability: rf.internetService || rf.internet || null,
      heating_systems: rf.heating || ba.heating || null,
      cooling_systems: rf.cooling || ba.cooling || null,
      appliances: rf.appliances || appliances || null,
      laundry_features: rf.laundryFeatures || ba.laundryFeatures || null
    };

    const financialDetails = {
      price_per_sqft: rf.pricePerSquareFoot || prop.pricePerSquareFoot || (rentNum && sqftNum ? Number((rentNum / sqftNum).toFixed(2)) : null),
      zestimate: prop.zestimate || null,
      rent_zestimate: prop.rentZestimate || null,
      security_deposit: safeI(rf.securityDeposit),
      application_fee: safeI(rf.applicationFeeAmount || rf.applicationFee),
      admin_fee: safeI(rf.adminFee),
      pet_deposit: safeI(rf.petFee || rf.petDepositFee || rf.petDeposit),
      parking_fee: safeI(rf.parkingFee),
      last_months_rent: safeI(rf.lastMonthRent),
      hoa_fee: hoaFee,
      hoa_fee_frequency: hoaFeeFreq,
      tax_annual_amount: taxAnnual,
      tax_assessed_value: prop.taxAssessedValue || rf.taxAssessedValue || null,
      concessions: moveInSpecialStr,
      special_offers: specialOffersList.length ? specialOffersList : null,
      deposits_and_fees: rf.depositsAndFees || null,
      at_a_glance_fee_delta: atAGlanceFeeDelta,
      price_history: Array.isArray(prop.priceHistory) ? prop.priceHistory.slice(0, 25) : null,
      tax_history: Array.isArray(prop.taxHistory) ? prop.taxHistory.slice(0, 15) : null
    };

    const locationDetails = {
      county: county || null,
      neighborhood: hood || null,
      subdivision: rf.subdivision || null,
      school_district: rf.highSchoolDistrict || rf.elementarySchoolDistrict || rf.middleOrJuniorSchoolDistrict || null,
      elementary_school: rf.elementarySchool || null,
      middle_school: rf.middleOrJuniorSchool || null,
      high_school: rf.highSchool || null,
      schools: schoolObjects.length ? schoolObjects : null,
      walk_score: prop.walkScore ?? null,
      transit_score: prop.transitScore ?? null,
      bike_score: prop.bikeScore ?? null,
      nearby_cities: Array.isArray(prop.nearbyCities) ? prop.nearbyCities.slice(0, 8) : null,
      nearby_neighborhoods: Array.isArray(prop.nearbyNeighborhoods) ? prop.nearbyNeighborhoods.slice(0, 8) : null,
      zoning: rf.zoning || null
    };

    const rawFloorPlans = prop.floorPlans || prop.buildingFloorPlans || rf.floorPlans || [];
    const structuredFloorPlans = Array.isArray(rawFloorPlans) && rawFloorPlans.length
      ? rawFloorPlans.slice(0, 20).map(fp => ({
          name: fp.name || fp.planName || fp.title || 'Floor Plan',
          url: fp.url || fp.imageUrl || fp.pdfUrl || null,
          bedrooms: fp.bedrooms ?? fp.beds ?? null,
          bathrooms: fp.bathrooms ?? fp.baths ?? null,
          sqft: fp.sqft || fp.squareFeet || fp.livingArea || null,
          price: fp.price || fp.minPrice || null
        }))
      : [];
    const extractedUnitOpts = (() => {
      try {
        return extractZillowUnitOptions(prop, doc, nd);
      } catch (_) {
        return [];
      }
    })();
    const urlByKey = new Map();
    structuredFloorPlans.forEach(fp => {
      if (!fp.url) return;
      const k = String(fp.name || "").trim().toLowerCase() + "|" + (fp.bedrooms ?? "") + "|" + (fp.bathrooms ?? "");
      if (!urlByKey.has(k)) urlByKey.set(k, fp.url);
    });
    const mergedUnitPlans = extractedUnitOpts.length
      ? mergeZillowUnitOptions(
          structuredFloorPlans.map((fp, idx) => parseZillowUnitOption({
            floorPlanName: fp.name === "Floor Plan" ? null : fp.name,
            bedrooms: fp.bedrooms,
            bathrooms: fp.bathrooms,
            squareFootage: fp.sqft,
            monthlyRent: fp.price,
          }, idx, "floor_plan")).filter(Boolean),
          extractedUnitOpts
        ).slice(0, 30).map(opt => {
          const name = opt.floor_plan_name || (opt.unit_number ? ("Unit " + opt.unit_number) : "Floor Plan");
          const k = String(name || "").trim().toLowerCase() + "|" + (opt.bedrooms ?? "") + "|" + (opt.bathrooms ?? "");
          return {
            name,
            url: urlByKey.get(k) || null,
            bedrooms: opt.bedrooms ?? null,
            bathrooms: opt.bathrooms ?? null,
            sqft: opt.square_footage ?? null,
            price: opt.monthly_rent ?? opt.starting_rent ?? opt.rent_display ?? null
          };
        })
      : [];
    const floorPlans = mergedUnitPlans.length
      ? mergedUnitPlans
      : (structuredFloorPlans.length ? structuredFloorPlans : null);

    const videosList = [];
    if (Array.isArray(prop.videos)) {
      prop.videos.forEach(v => {
        const u = typeof v === 'string' ? v : (v && (v.url || v.videoUrl));
        if (u) videosList.push({ url: u, title: (v && v.title) || 'Property Video', type: 'video' });
      });
    }
    if (prop.videoUrl && typeof prop.videoUrl === 'string') {
      videosList.push({ url: prop.videoUrl, title: 'Video Walkthrough', type: 'video' });
    }
    if (vtour) {
      videosList.push({ url: vtour, title: '3D / Virtual Tour', type: 'virtual_tour' });
    }

    const photoMeta = collectPhotoMetadata(prop);

    const zTitle = (prop.title && String(prop.title).trim()) ||
      (street ? (city ? street + ', ' + city + ', ' + state + (zip ? ' ' + zip : '') : street).trim() : null) ||
      buildTitle(beds, propType, city, street, null, state, zip);

    return basePayload('zillow', zpid, canonicalZillowUrl(url, zpid), {
      title: zTitle,
      address: street, unit_number: unitNumber, city, state, zip, lat, lng,
      monthly_rent: rentNum,
      bedrooms: beds, bathrooms: bathVal, half_bathrooms: bathH, total_bathrooms: bathVal,
      square_footage: sqftNum,
      year_built: yr ? parseInt(String(yr), 10) : null,
      lot_size_sqft: lotSizeSqft,
      floors: safeI(prop.stories || rf.stories),
      garage_spaces: garageSpaces,
      total_units: safeI(prop.unitCount || prop.numberOfUnitsTotal),
      property_type: propType,
      property_subtype: propSubType,
      description: prop.description || rf.description || null,
      original_description: prop.description || rf.description || null,
      showing_instructions: rf.showingInstructions || prop.showingInstructions || null,
      neighborhood: hood, county,
      location_context: ctxParts.length ? ctxParts.join('; ') : null,
      pets_allowed: pets,
      pet_types_allowed: JSON.stringify([...new Set(petTypes)]),
      pet_weight_limit: safeI(rf.petWeightLimit),
      pet_details: rf.petRestrictions || rf.petsComments || null,
      available_date: parseDate(rf.dateAvailable || rf.availableFrom || prop.dateAvailable || rf.availabilityDate),
      listed_at: parseDate(prop.datePosted || rf.listingDate || rf.onMarketDate || prop.datePostedString),
      source_last_updated_at: prop.dateSold || prop.lastSoldDate || prop.updatedAt || rf.listingLastUpdatedDate || null,
      source_status: prop.homeStatus || rf.listingStatus || prop.listingStatus || null,
      minimum_lease_months: minLease,
      lease_terms: leaseTermsJson,
      smoking_allowed: rf.smokingAllowed != null ? !!rf.smokingAllowed : null,
      security_deposit: safeI(rf.securityDeposit),
      pet_deposit: safeI(rf.petFee || rf.petDepositFee || rf.petDeposit),
      admin_fee: safeI(rf.adminFee),
      parking_fee: safeI(rf.parkingFee),
      application_fee: safeI(rf.applicationFeeAmount || rf.applicationFee),
      hoa_fee: hoaFee,
      hoa_fee_frequency: hoaFeeFreq,
      tax_annual_amount: taxAnnual,
      last_months_rent: safeI(rf.lastMonthRent),
      move_in_special: moveInSpecialStr,
      parking,
      ev_charging: evCharging,
      amenities: JSON.stringify(Object.keys(amenityMap)),
      appliances: JSON.stringify(appliances),
      flooring,
      utilities_included: JSON.stringify(utilitiesInc),
      heating_type: heatingType,
      cooling_type: coolingType,
      laundry_type: laundryType,
      virtual_tour_url: vtour,
      has_basement: hasBasement,
      has_central_air: hasCentralAir,
      original_image_urls: JSON.stringify(collectPhotos(prop)),
      photo_metadata: photoMeta.length ? photoMeta : null,
      agent_name: (prop.attributionInfo && prop.attributionInfo.agentName)  || null,
      broker_name: (prop.attributionInfo && prop.attributionInfo.brokerName) || null,
      structural_details: structuralDetails,
      utility_details: utilityDetails,
      financial_details: financialDetails,
      location_details: locationDetails,
      floor_plans: floorPlans,
      videos: videosList.length ? videosList : null,
      is_dual_listed: Boolean(prop.isDualListed || (prop.isForSale === true && prop.isForRent === true)),
      missing_detail_stage: Boolean(!(prop.description || rf.description) && Object.keys(rf).length === 0 && Object.keys(ba).length === 0),
      source_raw_payload: buildCompactRawPayload(prop, url),
    });
  }

  // ── JSON-LD Fallback Extractor (All Sites) ─────────────────────
  function extractFromJsonLd(doc, url, sourceName) {
    const items = getJsonLdData(doc);
    if (!items.length) return null;
    const prop = items.find(i => {
      if (!i || typeof i !== 'object') return false;
      const t = String(i['@type'] || '');
      // Exclude generic Place, WebPage, LocalBusiness unless it has an explicit street address with street number
      if (/Place|WebPage|LocalBusiness|BreadcrumbList|Organization|SearchAction/i.test(t)) {
        const addr = i.address;
        const hasStreet = addr && (typeof addr === 'string' ? addr.length > 5 && /\d/.test(addr) : (addr.streetAddress && /\d/.test(addr.streetAddress)));
        if (!hasStreet && !i.offers) return false;
      }
      return /Residence|Apartment|House|SingleFamilyResidence|RealEstateListing|Accommodation/i.test(t) || i.offers || (i.address && (typeof i.address === 'object' ? !!i.address.streetAddress : /\d/.test(i.address)));
    });
    if (!prop) return null;

    const addr = prop.address || {};
    let street = typeof addr === 'string' ? addr : (addr.streetAddress || '');
    let city = addr.addressLocality || '';
    let state = addr.addressRegion || '';
    let zip = addr.postalCode || '';

    // If street contains full address, split it
    if (street && (!city || !state)) {
      const parts = street.split(',').map(s => s.trim());
      if (parts.length >= 3) {
        street = parts[0];
        city = parts[1];
        const stateZip = parts[2].split(/\s+/);
        state = stateZip[0] || state;
        zip = stateZip[1] || zip;
      }
    }

    const geo = prop.geo || {};
    const lat = geo.latitude ? parseFloat(String(geo.latitude)) : null;
    const lng = geo.longitude ? parseFloat(String(geo.longitude)) : null;

    let rent = null;
    if (prop.offers) {
      const off = Array.isArray(prop.offers) ? prop.offers[0] : prop.offers;
      const p = off.price || off.lowPrice || (off.priceSpecification && off.priceSpecification.price);
      if (p) rent = parseRent(p, null);
    }

    const beds = prop.numberOfBedrooms || prop.numberOfRooms || null;
    const baths = prop.numberOfBathroomsTotal || prop.numberOfFullBathrooms || null;
    const desc = prop.description || null;
    const photos = [];
    if (Array.isArray(prop.image)) {
      prop.image.forEach(img => {
        const u = typeof img === 'string' ? img : (img && (img.url || img.contentUrl));
        if (u && typeof u === 'string') photos.push(u);
      });
    } else if (prop.image) {
      const u = typeof prop.image === 'string' ? prop.image : prop.image.url;
      if (u) photos.push(u);
    }

    const zpidMatch = (url.match(/(\d+)_zpid/i) || [])[1];
    const sourceId = zpidMatch || String(prop.identifier || prop.sku || prop['@id'] || Date.now());

    return basePayload(sourceName, sourceId, url, {
      title: prop.name || (street ? buildTitle(beds, 'APARTMENT', city, street) : null),
      address: street || prop.name || null,
      city: city || null,
      state: state || null,
      zip: zip || null,
      lat, lng,
      monthly_rent: rent,
      bedrooms: beds ? Number(beds) : null,
      bathrooms: baths ? parseBaths(baths, desc).bathrooms : null,
      half_bathrooms: baths && (Number(baths) % 1 !== 0) ? 1 : null,
      property_type: /SingleFamilyResidence|House|Residence/i.test(String(prop['@type'] || ''))
        ? 'SINGLE_FAMILY'
        : normalizeType(prop['@type'] || 'APARTMENT'),
      description: desc,
      original_description: desc,
      original_image_urls: JSON.stringify(dedupZillowPhotos(photos).slice(0, 50)),
    });
  }

  // ── Zillow Comprehensive DOM Fallback Extractor ───────────────
  // Reads directly from rendered HTML elements for client-side navigated SPAs
  function extractZillowFromDom(doc, url) {
    if (!doc || typeof doc.querySelector !== 'function') return null;

    // 1. Address detection
    let address = null;
    let city = null;
    let state = null;
    let zip = null;

    const h1El = doc.querySelector([
      'h1[data-test-id="bdp-building-title"]',
      '[data-testid="home-details-chip-container"] h1',
      '[data-testid="bdp-property-header"] h1',
      '.summary-container h1',
      'h1[class*="Text-c11n"]',
      'header h1',
      'h1'
    ].join(', '));

    if (h1El && h1El.textContent) {
      const h1Text = h1El.textContent.trim();
      const parts = h1Text.split(',').map(s => s.trim());
      if (parts.length >= 3) {
        address = parts[0];
        city = parts[1];
        const sz = parts[2].split(/\s+/);
        state = sz[0] || '';
        zip = sz[1] || '';
      } else if (parts.length === 2) {
        address = parts[0];
        city = parts[1];
      } else {
        address = h1Text;
      }
    }

    if (!address) {
      // Try meta og:title or document.title
      const metaTitle = doc.querySelector('meta[property="og:title"]');
      const rawTitle = (metaTitle && metaTitle.getAttribute('content')) || doc.title || '';
      const m = rawTitle.match(/^([^,|]+),\s*([^,|]+),\s*([A-Z]{2})\s*(\d{5})?/i);
      if (m) {
        address = m[1].trim();
        city = m[2].trim();
        state = m[3].trim();
        zip = m[4] ? m[4].trim() : null;
      }
    }

    // 2. Price detection
    let price = null;
    const priceEl = doc.querySelector([
      'span[data-testid="price"]',
      '[data-testid="price"] span',
      'span[data-test="price"]',
      '.summary-container [data-testid="price"]',
      'span[class*="Price-c11n"]',
      '[data-test="bdp-price-range"]',
      'span[data-testid="price-summary"]'
    ].join(', '));
    if (priceEl && priceEl.textContent) {
      price = parseInt(priceEl.textContent.replace(/[^0-9]/g, ''), 10) || null;
    }

    // 3. Beds, Baths, Sqft detection
    let beds = null;
    let baths = null;
    let sqft = null;

    const summaryText = doc.body ? doc.body.innerText : '';
    const bedMatch = summaryText.match(/(\d+)\s*(?:bd|bed|bedroom)/i);
    if (bedMatch) beds = parseInt(bedMatch[1], 10);

    const bathMatch = summaryText.match(/(\d+(?:\.\d+)?)\s*(?:ba|bath|bathroom)/i);
    if (bathMatch) baths = parseFloat(bathMatch[1]);

    const sqftMatch = summaryText.match(/([\d,]+)\s*(?:sqft|sq\s*ft|square\s*feet)/i);
    if (sqftMatch) sqft = parseInt(sqftMatch[1].replace(/,/g, ''), 10);

    let yr = null;
    let heatingType = null;
    let coolingType = null;
    let parking = null;
    let lotSizeSqft = null;
    let pets = null;
    let petTypes = [];

    const yearMatch = summaryText.match(/Year built:?\s*(\d{4})/i);
    if (yearMatch) yr = parseInt(yearMatch[1], 10);

    const heatingMatch = summaryText.match(/Heating:?\s*([^\n•|]+?)(?=\s+(?:Cooling|Parking|Lot size|Year built|Pets|Pet policy|Laundry|Basement|HOA):|$|\n)/i);
    if (heatingMatch && !heatingMatch[1].toLowerCase().includes('no data')) heatingType = heatingMatch[1].trim();

    const coolingMatch = summaryText.match(/Cooling:?\s*([^\n•|]+?)(?=\s+(?:Heating|Parking|Lot size|Year built|Pets|Pet policy|Laundry|Basement|HOA):|$|\n)/i);
    if (coolingMatch && !coolingMatch[1].toLowerCase().includes('no data')) coolingType = coolingMatch[1].trim();

    const parkingMatch = summaryText.match(/Parking:?\s*([^\n•|]+?)(?=\s+(?:Heating|Cooling|Lot size|Year built|Pets|Pet policy|Laundry|Basement|HOA):|$|\n)/i);
    if (parkingMatch && !parkingMatch[1].toLowerCase().includes('no data')) parking = parkingMatch[1].trim();

    const lotMatch = summaryText.match(/Lot size:?\s*([\d.,]+)\s*(acres?|ac\.?|sqft|sq\s*ft)/i);
    if (lotMatch) {
      const lv = parseFloat(lotMatch[1].replace(/,/g, ''));
      if (!isNaN(lv) && lv > 0) {
        lotSizeSqft = /acre|\bac/i.test(lotMatch[2]) ? Math.round(lv * 43560) : Math.round(lv);
      }
    }

    const petsTextMatch = summaryText.match(/(?:Pets|Pet policy):?\s*([^\n•|]+?)(?=\s+(?:Heating|Cooling|Parking|Lot size|Year built|Laundry|Basement|HOA):|$|\n)/i);
    if (petsTextMatch) {
      const pText = petsTextMatch[1].toLowerCase();
      if (pText.includes('allowed') || pText.includes('ok') || pText.includes('yes') || pText.includes('cat') || pText.includes('dog')) {
        pets = true;
        if (pText.includes('cat')) petTypes.push('cats');
        if (pText.includes('dog')) petTypes.push('dogs');
      }
    }

    // 4. Photos from rendered DOM
    const photos = [];
    const imgEls = doc.querySelectorAll('img[src*="zillowstatic.com"], picture source[srcset*="zillowstatic.com"]');
    imgEls.forEach(el => {
      let src = el.src || el.getAttribute('srcset') || el.getAttribute('data-src') || '';
      if (src) {
        // Pick high res source
        if (src.includes(',')) {
          const split = src.split(',');
          src = split[split.length - 1].trim().split(' ')[0];
        }
        // Upgrade thumbnail to high-res
        src = src.replace(/_[a-z0-9]+\.jpg$/i, '-uncropped_scaled_within_1536_1152.jpg');
        photos.push(src);
      }
    });

    // 5. Description (full text, no 2000-char cap)
    let description = null;
    const descEl = doc.querySelector('[data-testid="description"], [class*="DescriptionWrapper"], .summary-container p');
    if (descEl && descEl.textContent) {
      description = descEl.textContent.trim();
    }

    const zpidMatch = (url.match(/(\d+)_zpid/i) || url.match(/\/b\/([^/]+)/i) || [])[1];
    const sourceId = zpidMatch || String(Date.now());

    if (!address && !price) return null;

    const rawDomDesc = (description || '') + ' ' + summaryText;
    const harvestedDom = extractFeaturesFromNarrative(rawDomDesc);
    const { bathrooms: domBaths, half_bathrooms: domHalf } = parseBaths(baths, rawDomDesc);
    const domPropType = detectPropType(null, rawDomDesc, (h1El && h1El.textContent) || address || '', address || '');
    const domTitle = (h1El && h1El.textContent.trim()) || buildTitle(beds, domPropType, city, address, null, state, zip);
    const domUnit = parseUnit(address);

    return basePayload('zillow', sourceId, url, {
      title: domTitle,
      address: address || 'Zillow Property',
      unit_number: domUnit,
      city: city || null,
      state: state || null,
      zip: zip || null,
      monthly_rent: price,
      bedrooms: beds,
      bathrooms: domBaths,
      half_bathrooms: domHalf,
      total_bathrooms: domBaths,
      square_footage: sqft,
      year_built: yr,
      heating_type: heatingType || harvestedDom.heating_type || null,
      cooling_type: coolingType || harvestedDom.cooling_type || null,
      parking: parking || harvestedDom.parking || null,
      garage_spaces: harvestedDom.garage_spaces || null,
      lot_size_sqft: lotSizeSqft,
      pets_allowed: pets,
      pet_types_allowed: petTypes.length ? JSON.stringify(petTypes) : null,
      property_type: domPropType,
      appliances: harvestedDom.appliances ? JSON.stringify(harvestedDom.appliances) : null,
      flooring: harvestedDom.flooring ? JSON.stringify(harvestedDom.flooring) : null,
      laundry_type: harvestedDom.laundry_type || null,
      amenities: harvestedDom.amenities ? JSON.stringify(harvestedDom.amenities) : null,
      has_basement: harvestedDom.has_basement ?? null,
      has_central_air: harvestedDom.has_central_air ?? null,
      description,
      original_description: description || null,
      original_image_urls: JSON.stringify(dedupZillowPhotos(photos).slice(0, 50)),
      _import: 'zillow-dom-deep-scanner'
    });
  }

  function mergeNonEmpty() {
    const out = {};
    for (let i = 0; i < arguments.length; i++) {
      const src = arguments[i];
      if (!src || typeof src !== 'object') continue;
      for (const key of Object.keys(src)) {
        const val = src[key];
        if (!(key in out)) out[key] = null;
        if (val === null || val === undefined) continue;
        if (typeof val === 'string') {
          const t = val.trim();
          if (!t || t === '[]' || t === '{}') {
            if (out[key] === null) out[key] = val;
            continue;
          }
        }
        if (Array.isArray(val) && val.length === 0) {
          if (out[key] === null) out[key] = val;
          continue;
        }
        out[key] = val;
      }
    }
    return out;
  }

  // ── Zillow Dispatcher (Tiers 1, 2, 3) ─────────────────────────
  function extractZillow(doc, url) {
    // Tier 1: NextData / gdpClientCache
    let res = extractZillowNextData(doc, url);
    const resPhotos = res ? (JSON.parse(res.original_image_urls || '[]')) : [];
    if (res && res.address && res.monthly_rent && res.bedrooms != null && resPhotos.length >= 4) return res;

    // Tier 2: Live DOM Scraper (accurate for client-side rendered listings)
    const dom = extractZillowFromDom(doc, url);
    const domPhotos = dom ? (JSON.parse(dom.original_image_urls || '[]')) : [];

    // Tier 3: JSON-LD (filtered)
    const ld = extractFromJsonLd(doc, url, 'zillow');
    const ldPhotos = ld ? (JSON.parse(ld.original_image_urls || '[]')) : [];

    // Merge best available attributes without letting null/empty defaults overwrite populated data
    let merged = mergeNonEmpty(ld, dom, res);
    if (!merged.address && !merged.monthly_rent) return null;

    // Ensure best photo collection is kept
    const bestPhotos = [resPhotos, domPhotos, ldPhotos].sort((a, b) => b.length - a.length)[0] || [];
    if (bestPhotos.length > 0) {
      merged.original_image_urls = JSON.stringify(bestPhotos.slice(0, 50));
    }

    // Ensure street address isn't just city
    if (merged.address === merged.city && dom && dom.address && dom.address !== dom.city) {
      merged.address = dom.address;
    }

    return merged;
  }

  // ── Realtor.com ──────────────────────────────────────────────
  function extractRealtor(doc, url) {
    const nd = getNextData(doc);
    let prop = null;
    if (nd) {
      const paths = [
        ['props', 'pageProps', 'initialReduxState', 'propertyDetails'],
        ['props', 'pageProps', 'initialReduxState', 'searchResults', 'homeDetails'],
        ['props', 'pageProps', 'initialReduxState', 'listing'],
        ['props', 'pageProps', 'property'],
      ];
      for (const p of paths) {
        const v = walk(nd, p);
        if (v && (v.property_id || v.address || v.rdc_web_url)) { prop = v; break; }
      }
    }

    if (!prop) {
      const ld = extractFromJsonLd(doc, url, 'realtor');
      if (ld) return ld;
      return null;
    }

    const addr = prop.address || {};
    const street = addr.line || addr.streetAddress || prop.line || '';
    const city   = addr.city || prop.city || '';
    const state  = addr.state_code || addr.state || prop.state || '';
    const zip    = addr.postal_code || addr.zipcode || prop.zipcode || '';
    const beds   = prop.beds != null ? prop.beds : (prop.bedrooms != null ? prop.bedrooms : null);
    const rawDesc = String(prop.description || prop.text || '');
    const { bathrooms: bathVal, half_bathrooms: bathH } = parseBaths(
      prop.baths != null ? prop.baths : (prop.bathrooms != null ? prop.bathrooms : null),
      rawDesc
    );
    const lat    = prop.lat || addr.lat || null;
    const lng    = prop.lng || addr.lng || null;
    const sqft   = prop.sqft || prop.square_feet || null;
    const yr     = prop.year_built || null;
    const propType = detectPropType(prop.prop_type || prop.property_type || prop.home_type, rawDesc, prop.title || '');

    const photos = collectPhotoUrls(prop, ['photos']);
    if (prop.primary_photo) {
      const u = typeof prop.primary_photo === 'string' ? prop.primary_photo : prop.primary_photo.href;
      if (u && !photos.includes(u)) photos.unshift(u);
    }

    const rTitle = (prop.title && String(prop.title).trim()) || buildTitle(beds, propType, city, street, null, state, zip);

    return basePayload('realtor', String(prop.property_id || prop.rdc_web_url || ''), url, {
      title: rTitle,
      address: street, city, state, zip, lat, lng,
      monthly_rent: parseRent(prop.price || prop.list_price, null),
      bedrooms: beds, bathrooms: bathVal, half_bathrooms: bathH,
      square_footage: sqft ? parseInt(String(sqft), 10) : null,
      year_built: yr ? parseInt(String(yr), 10) : null,
      property_type: propType,
      description: prop.description || prop.text || null,
      original_description: prop.description || prop.text || null,
      neighborhood: prop.neighborhood_name || null,
      county: prop.county || null,
      available_date: parseDate(prop.available_date || prop.date_available),
      virtual_tour_url: prop.virtual_tour_url || prop.tour3d_url || (Array.isArray(prop.virtual_tours) && prop.virtual_tours[0] && (prop.virtual_tours[0].href || prop.virtual_tours[0].url)) || null,
      original_image_urls: JSON.stringify(photos.slice(0, 50)),
    });
  }

  // ── Apartments.com ───────────────────────────────────────────
  function extractApartments(doc, url) {
    const nd = getNextData(doc);
    let prop = null;
    if (nd) {
      const paths = [
        ['props', 'pageProps', 'listing'],
        ['props', 'pageProps', 'initialState', 'listing'],
        ['props', 'pageProps', 'property'],
        ['props', 'pageProps', 'apartment'],
      ];
      for (const p of paths) {
        const v = walk(nd, p);
        if (v && (v.id || v.address || v.name)) { prop = v; break; }
      }
    }

    if (!prop) {
      const ld = extractFromJsonLd(doc, url, 'apartments');
      if (ld) return ld;
      return null;
    }

    const addr = prop.address || {};
    const street = addr.street || addr.line || '';
    const city   = addr.city || '';
    const state  = addr.state || addr.stateCode || '';
    const zip    = addr.zip || addr.postalCode || '';
    const beds   = prop.bedrooms != null ? prop.bedrooms : null;
    const rawDesc = String(prop.description || '');
    const { bathrooms: bathVal, half_bathrooms: bathH } = parseBaths(prop.bathrooms, rawDesc);
    const lat    = prop.latitude || (prop.geo && prop.geo.lat) || null;
    const lng    = prop.longitude || (prop.geo && prop.geo.lng) || null;
    const sqft   = prop.squareFeet || prop.sqft || null;
    const yr     = prop.yearBuilt || null;

    const photos = collectPhotoUrls(prop, ['photos', 'images']);
    const aptTitle = (prop.name && String(prop.name).trim()) || (prop.title && String(prop.title).trim()) || buildTitle(beds, 'APARTMENT', city, street, null, state, zip);

    return basePayload('apartments', String(prop.id || ''), url, {
      title: aptTitle,
      address: street, city, state, zip, lat, lng,
      monthly_rent: parseRent(prop.price || prop.minPrice, null),
      bedrooms: beds, bathrooms: bathVal, half_bathrooms: bathH,
      square_footage: sqft ? parseInt(String(sqft), 10) : null,
      year_built: yr ? parseInt(String(yr), 10) : null,
      property_type: 'APARTMENT',
      description: prop.description || null,
      original_description: prop.description || null,
      neighborhood: prop.neighborhood || null,
      pets_allowed: prop.petsAllowed != null ? !!prop.petsAllowed : null,
      available_date: parseDate(prop.availableDate || prop.availabilityDate),
      virtual_tour_url: prop.virtualTourUrl || prop.matterportUrl || prop.tour3d || (Array.isArray(prop.videos) && prop.videos[0] && (prop.videos[0].url || prop.videos[0].src)) || null,
      original_image_urls: JSON.stringify(photos.slice(0, 50)),
    });
  }

  // ── Redfin ───────────────────────────────────────────────────
  function extractRedfin(doc, url) {
    const nd = getNextData(doc);
    let prop = null;
    if (nd) {
      const paths = [
        ['props', 'pageProps', 'initialReduxState', 'searchResults', 'homeDetails'],
        ['props', 'pageProps', 'initialReduxState', 'propertyData'],
        ['props', 'pageProps', 'initialReduxState', 'homeDetails'],
        ['props', 'pageProps', 'property'],
      ];
      for (const p of paths) {
        const v = walk(nd, p);
        if (v && (v.propertyId || v.address || v.id)) { prop = v; break; }
      }
    }

    if (!prop) {
      const ld = extractFromJsonLd(doc, url, 'redfin');
      if (ld) return ld;
      return null;
    }

    const addr = prop.address || {};
    const street = addr.streetAddress || addr.line || '';
    const city   = addr.city || '';
    const state  = addr.state || addr.stateCode || '';
    const zip    = addr.zip || addr.postalCode || '';
    const beds   = prop.beds != null ? prop.beds : null;
    const rawDesc = String(prop.description || '');
    const { bathrooms: bathVal, half_bathrooms: bathH } = parseBaths(prop.baths, rawDesc);
    const lat    = prop.latitude || (prop.location && prop.location.latitude) || null;
    const lng    = prop.longitude || (prop.location && prop.location.longitude) || null;
    const sqft   = prop.sqft || prop.livingArea || null;
    const yr     = prop.yearBuilt || null;
    const propType = detectPropType(prop.propertyType || prop.homeType, rawDesc, prop.title || '');

    const photos = collectPhotoUrls(prop, ['photos', 'images', 'media']);
    const rfTitle = (prop.title && String(prop.title).trim()) || buildTitle(beds, propType, city, street, null, state, zip);

    return basePayload('redfin', String(prop.propertyId || prop.id || ''), url, {
      title: rfTitle,
      address: street, city, state, zip, lat, lng,
      monthly_rent: parseRent(prop.price || prop.rent, null),
      bedrooms: beds, bathrooms: bathVal, half_bathrooms: bathH,
      square_footage: sqft ? parseInt(String(sqft), 10) : null,
      year_built: yr ? parseInt(String(yr), 10) : null,
      property_type: propType,
      description: prop.description || null,
      original_description: prop.description || null,
      neighborhood: prop.neighborhood || null,
      available_date: parseDate(prop.availableDate || prop.dateAvailable),
      virtual_tour_url: prop.virtualTourUrl || prop.matterportUrl || prop.tour3d || null,
      original_image_urls: JSON.stringify(photos.slice(0, 50)),
    });
  }

  // ── Opendoor Helpers ─────────────────────────────────────────
  function parseOpendoorUrlSlug(url) {
    if (!url || typeof url !== 'string') return null;
    const m = url.match(/\/properties\/([^\/]+)\/aid_([a-f0-9-]+)/i) ||
              url.match(/\/properties\/([^\/]+)\/([a-z0-9_-]+)/i) ||
              url.match(/\/properties\/([^\/]+)/i) ||
              url.match(/\/homes\/([^\/]+)/i);
    if (!m) return null;
    const slug = m[1];
    const aid = m[2] || (url.match(/aid_([a-f0-9-]+)/i) || [])[1] || 'od_' + Date.now();

    const geoMatch = slug.match(/^(.*?)-([A-Z]{2})-(\d{5})$/i);
    if (geoMatch) {
      const rawStreetCity = geoMatch[1].replace(/-/g, ' ');
      const state = geoMatch[2].toUpperCase();
      const zip = geoMatch[3];

      const streetSuffixMatch = rawStreetCity.match(/^(.*?\b(?:Dr|Drive|St|Street|Rd|Road|Ave|Avenue|Ct|Court|Blvd|Boulevard|Ln|Lane|Way|Pl|Place|Cir|Circle|Ter|Terrace|Trl|Trail|Pkwy|Parkway|Loop|Cove|Cv|Run|Trace|Crossing|Walk|Pass|Path)\b)(.*)$/i);
      if (streetSuffixMatch) {
        return {
          street: streetSuffixMatch[1].trim(),
          city: streetSuffixMatch[2].trim(),
          state,
          zip,
          aid
        };
      }
      return { street: rawStreetCity, city: '', state, zip, aid };
    }
    return { street: slug.replace(/-/g, ' '), city: '', state: '', zip: '', aid };
  }

  function extractPhotosFromHtmlScripts(doc) {
    const urls = [];
    const seen = new Set();
    if (!doc || typeof doc.querySelectorAll !== 'function') return urls;
    try {
      const scripts = doc.querySelectorAll('script');
      scripts.forEach(s => {
        const text = s.textContent || '';
        if (!text || (!text.includes('cloudinary') && !text.includes('opendoor') && !text.includes('rentprogress') && !text.includes('photos') && !text.includes('images') && !text.includes('.jpg') && !text.includes('.webp'))) return;
        const re = /https?:\/\/[^"'\s\\]+?\.(?:jpg|jpeg|webp|png)(?:\?[^"'\s\\]*)?/gi;
        let match;
        while ((match = re.exec(text)) !== null) {
          let u = match[0].replace(/\\u002F/gi, '/').replace(/\\/g, '');
          if (/logo|icon|avatar|favicon|badge|app-store|google-play|map/i.test(u)) continue;
          if (u.includes('opendoor') || u.includes('cloudinary') || u.includes('rentprogress') || u.includes('fastly') || u.includes('amazonaws') || u.includes('s3') || u.includes('image')) {
            const clean = u.replace(/\?.*$/, '');
            if (!seen.has(clean)) {
              urls.push(u);
              seen.add(clean);
            }
          }
        }
      });
    } catch (_) {}
    return urls;
  }

  // ── Opendoor ─────────────────────────────────────────────────
  function extractOpendoor(doc, url) {
    const slugInfo = parseOpendoorUrlSlug(url);
    const idFromUrl = (slugInfo && slugInfo.aid) || (url.match(/aid_([a-f0-9-]+)/i) || url.match(/\/properties\/[^\/]+\/([a-z0-9_-]+)/i) || url.match(/\/homes\/[^\/]+\/[^\/]+\/([a-z0-9_-]+)/i) || url.match(/\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/i) || [])[1] || 'od_' + Date.now();

    const nd = getNextData(doc);
    let prop = null;
    if (nd) {
      const paths = [
        ['props', 'pageProps', 'home'],
        ['props', 'pageProps', 'listing'],
        ['props', 'pageProps', 'property'],
        ['props', 'pageProps', 'initialData', 'home'],
        ['props', 'pageProps', 'initialState', 'home'],
        ['props', 'pageProps', 'initialState', 'property'],
      ];
      for (const p of paths) {
        const v = walk(nd, p);
        if (v && (v.id || v.address || v.streetAddress || v.price || v.listPrice)) { prop = v; break; }
      }

      // Check React Query dehydrated state
      if (!prop && nd.props && nd.props.pageProps && nd.props.pageProps.dehydratedState) {
        const queries = nd.props.pageProps.dehydratedState.queries || [];
        for (const q of queries) {
          const d = q && q.state && q.state.data;
          if (d && (d.home || d.property || d.listing)) {
            prop = d.home || d.property || d.listing;
            break;
          }
          if (d && (d.streetAddress || d.address) && (d.price || d.beds || d.bedrooms)) {
            prop = d;
            break;
          }
        }
      }
    }

    // Tier 2: DOM
    const dom = extractOpendoorDom(doc, url);

    if (!prop) {
      const ld = extractFromJsonLd(doc, url, 'opendoor');
      if (ld && ld.address && (ld.monthly_rent || ld.bedrooms != null)) {
        return Object.assign({ source_listing_id: idFromUrl }, dom || {}, ld);
      }
      return dom;
    }

    const addr = prop.address || {};
    let street = addr.streetAddress || addr.line || prop.streetAddress || prop.addressString || (dom ? dom.address : '') || (slugInfo ? slugInfo.street : '');
    let city   = addr.city || prop.city || (dom ? dom.city : '') || (slugInfo ? slugInfo.city : '');
    let state  = addr.state || addr.stateCode || prop.state || (dom ? dom.state : '') || (slugInfo ? slugInfo.state : '');
    let zip    = addr.zip || addr.postalCode || addr.zipcode || prop.zip || (dom ? dom.zip : '') || (slugInfo ? slugInfo.zip : '');
    const beds   = prop.beds != null ? prop.beds : (prop.bedrooms != null ? prop.bedrooms : (dom ? dom.bedrooms : null));
    const rawDesc = String(prop.description || prop.publicRemarks || prop.overview || (dom ? dom.original_description : '') || '');
    const rawBaths = prop.baths != null ? prop.baths : (prop.bathrooms != null ? prop.bathrooms : (dom ? dom.bathrooms : null));
    const { bathrooms: bathVal, half_bathrooms: bathH } = parseBaths(rawBaths, rawDesc);
    const lat    = prop.latitude || (addr.lat) || (prop.geo && prop.geo.latitude) || (dom ? dom.lat : null);
    const lng    = prop.longitude || (addr.lng) || (prop.geo && prop.geo.longitude) || (dom ? dom.lng : null);
    const sqft   = prop.sqft || prop.squareFeet || prop.livingArea || (dom ? dom.square_footage : null);
    const yr     = prop.yearBuilt || prop.year_built || (dom ? dom.year_built : null);
    const propType = detectPropType(prop.propertyType || prop.homeType || prop.type, rawDesc, prop.title || (dom ? dom.title : ''));

    const photos = [];
    const seen = new Set();
    const addPhoto = (u) => {
      if (u && typeof u === 'string' && u.startsWith('http')) {
        const clean = u.replace(/\?.*$/, '');
        if (!seen.has(clean)) {
          photos.push(u);
          seen.add(clean);
          seen.add(u);
        }
      }
    };

    if (Array.isArray(prop.photos)) {
      prop.photos.forEach(p => addPhoto(typeof p === 'string' ? p : (p.url || p.large || p.href || p.src || p.largeImageUrl)));
    }
    if (Array.isArray(prop.images)) {
      prop.images.forEach(p => addPhoto(typeof p === 'string' ? p : (p.url || p.large || p.href || p.src || p.largeImageUrl)));
    }
    if (Array.isArray(prop.media)) {
      prop.media.forEach(p => addPhoto(typeof p === 'string' ? p : (p.url || p.photoUrl || p.largeImageUrl)));
    }
    if (Array.isArray(prop.gallery)) {
      prop.gallery.forEach(p => addPhoto(typeof p === 'string' ? p : (p.url || p.largeImageUrl || p.src)));
    }
    if (prop.heroImage) addPhoto(prop.heroImage);
    if (prop.primaryPhoto) addPhoto(typeof prop.primaryPhoto === 'string' ? prop.primaryPhoto : (prop.primaryPhoto.url || prop.primaryPhoto.href));

    // Prefer listing-owned hydrated and gallery photos. A full-document
    // script scan can include recommendation assets and make every listing
    // appear to have the artificial 50-photo cap.
    if (dom && dom.original_image_urls) {
      try {
        const domUrls = JSON.parse(dom.original_image_urls);
        if (Array.isArray(domUrls)) domUrls.forEach(addPhoto);
      } catch (_) {}
    }
    if (photos.length === 0) {
      extractPhotosFromHtmlScripts(doc).forEach(addPhoto);
    }

    const rent = parseRent(prop.price || prop.listPrice || prop.estimatedRent || prop.rent, null) || (dom ? dom.monthly_rent : null);
    const sourceId = String(prop.id || prop.listingId || prop.homeId || idFromUrl);

    const odTitle = (prop.title && String(prop.title).trim()) || buildTitle(beds, propType, city, street, null, state, zip);

    return basePayload('opendoor', sourceId, url, {
      title: odTitle,
      address: street, city, state, zip, lat, lng,
      monthly_rent: rent,
      bedrooms: beds, bathrooms: bathVal, half_bathrooms: bathH,
      square_footage: sqft ? parseInt(String(sqft), 10) : null,
      year_built: yr ? parseInt(String(yr), 10) : null,
      property_type: propType,
      description: cleanForSaleText(rawDesc) || null,
      original_description: rawDesc || null,
      pets_allowed: true,
      application_fee: 50,
      security_deposit: rent,
      minimum_lease_months: null,
      neighborhood: prop.neighborhood || (dom ? dom.neighborhood : null),
      hoa_fee: prop.hoaFee != null ? safeI(prop.hoaFee) : (dom ? dom.hoa_fee : null),
      garage_spaces: prop.garageSpaces != null ? safeI(prop.garageSpaces) : (dom ? dom.garage_spaces : null),
      available_date: parseDate(prop.availableDate || prop.listDate || (dom ? dom.available_date : null)),
      virtual_tour_url: prop.virtualTourUrl || prop.tour3d || (dom ? dom.virtual_tour_url : null) || null,
      original_image_urls: JSON.stringify(photos.slice(0, 50)),
    });
  }

  function extractOpendoorDom(doc, url) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    const slugInfo = parseOpendoorUrlSlug(url);
    const idFromUrl = (slugInfo && slugInfo.aid) || (url.match(/aid_([a-f0-9-]+)/i) || url.match(/\/properties\/[^\/]+\/([a-z0-9_-]+)/i) || url.match(/\/homes\/[^\/]+\/[^\/]+\/([a-z0-9_-]+)/i) || url.match(/\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/i) || [])[1] || 'od_' + Date.now();

    // 1. Address
    const titleEl = doc.querySelector('h1, [data-testid="pdp-address"], .pdp-address, [class*="PropertyAddress"]');
    let street = titleEl ? titleEl.textContent.trim() : '';

    // City State Zip usually sits in the line / element below or in subtitle
    let city = '', state = '', zip = '';
    const subTitleEl = doc.querySelector('h1 + div, h1 + p, [data-testid="pdp-city-state"], .pdp-city-state-zip, [class*="CityStateZip"]');
    const fullSubtitle = subTitleEl ? subTitleEl.textContent.trim() : '';
    const mSub = fullSubtitle.match(/^([^,]+),\s*([A-Z]{2})\s*(\d{5})?/i);
    if (mSub) {
      city  = mSub[1].trim();
      state = mSub[2].trim().toUpperCase();
      zip   = mSub[3] ? mSub[3].trim() : '';
    } else {
      // Try from document.title or meta
      const metaTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || doc.title || '';
      const mMeta = metaTitle.match(/(\d+[^,]+),\s*([^,]+),\s*([A-Z]{2})\s*(\d{5})?/i);
      if (mMeta) {
        if (!street) street = mMeta[1].trim();
        city  = mMeta[2].trim();
        state = mMeta[3].trim().toUpperCase();
        zip   = mMeta[4] ? mMeta[4].trim() : '';
      }
    }

    // If street contains city, state, zip formatted
    if (street && (!city || !state)) {
      const mFull = street.match(/^([^,]+),\s*([^,]+),\s*([A-Z]{2})\s*(\d{5})?/i);
      if (mFull) {
        street = mFull[1].trim();
        city   = mFull[2].trim();
        state  = mFull[3].trim().toUpperCase();
        zip    = mFull[4] ? mFull[4].trim() : zip;
      }
    }

    // URL slug fallback if DOM address was incomplete
    if (slugInfo) {
      if (!street && slugInfo.street) street = slugInfo.street;
      if (!city && slugInfo.city) city = slugInfo.city;
      if (!state && slugInfo.state) state = slugInfo.state;
      if (!zip && slugInfo.zip) zip = slugInfo.zip;
    }

    // 2. Price
    let rent = null;
    const priceEl = doc.querySelector('[data-testid="pdp-price"], .pdp-price, .price, [class*="Price"], [class*="price"]');
    if (priceEl) {
      rent = parseRent(priceEl.textContent, null);
    }
    if (!rent) {
      const bodyText = doc.body ? (doc.body.innerText || doc.body.textContent || '') : '';
      const pm = bodyText.match(/\$([\d,]{4,})/);
      if (pm) rent = parseInt(pm[1].replace(/,/g, ''), 10);
    }

    // 3. Beds, Baths, Sqft
    let beds = null, baths = null, sqft = null;
    const bodyText = doc.body ? (doc.body.innerText || doc.body.textContent || '') : '';
    const bedMatch = bodyText.match(/(\d+)\s*(?:bds|beds|bd|bed)\b/i);
    if (bedMatch) beds = parseInt(bedMatch[1], 10);

    const bathMatch = bodyText.match(/([\d.]+)\s*(?:ba|baths|bath)\b/i);
    if (bathMatch) baths = parseFloat(bathMatch[1]);

    const sqftMatch = bodyText.match(/([\d,]+)\s*(?:sqft|sq\s*ft|square\s*feet)\b/i);
    if (sqftMatch) sqft = parseInt(sqftMatch[1].replace(/,/g, ''), 10);

    // 4. Description
    const descEl = doc.querySelector('[data-testid="pdp-description"], .pdp-description, #listing-description, [class*="Description"]');
    const rawDesc = descEl ? descEl.textContent.trim() : '';
    const { bathrooms: bathVal, half_bathrooms: bathH } = parseBaths(baths, rawDesc);

    // 5. Photos - Comprehensive Multi-Selector & Script Extraction
    const photos = [];
    const seen = new Set();
    const addPhoto = (u) => {
      if (u && typeof u === 'string' && u.startsWith('http')) {
        let clean = u;
        if (clean.includes('opendoor.com') || clean.includes('cloudinary')) {
          clean = clean.replace(/\?.*$/, '');
        }
        if (!seen.has(clean)) {
          photos.push(clean);
          seen.add(clean);
        }
      }
    };

    const mediaEls = doc.querySelectorAll('img, picture source, [data-testid*="carousel"] img, [data-testid*="gallery"] img, [data-testid*="photo"] img, [data-testid*="media"] img, button[aria-label*="photo"] img, [class*="gallery"] img, [class*="carousel"] img');
    mediaEls.forEach(el => {
      const src = el.src || el.getAttribute('data-src') || el.getAttribute('srcset') || el.getAttribute('data-srcset');
      if (src) {
        if (src.includes(',')) {
          const parts = src.split(',');
          const last = parts[parts.length - 1].trim().split(' ')[0];
          addPhoto(last);
        } else {
          addPhoto(src.split(' ')[0]);
        }
      }
    });

    const bgEls = doc.querySelectorAll('[style*="background-image"], [style*="background:url"]');
    bgEls.forEach(el => {
      const style = el.getAttribute('style') || '';
      const bgM = style.match(/url\(['"]?(https?:\/\/[^'")]+)['"]?\)/i);
      if (bgM) addPhoto(bgM[1]);
    });

    // Only use page-wide script URLs when the rendered gallery has not
    // exposed any images yet. This prevents unrelated assets from inflating
    // the displayed count to 50.
    if (photos.length === 0) {
      extractPhotosFromHtmlScripts(doc).forEach(addPhoto);
    }

    const validPhotos = photos.filter(u => {
      return !/logo|icon|avatar|favicon|badge|app-store|google-play|map/i.test(u);
    });

    const propType = detectPropType(null, rawDesc, street);

    return basePayload('opendoor', idFromUrl, url, {
      title: buildTitle(beds, propType, city, street),
      address: street || 'Opendoor Property',
      city: city || null,
      state: state || null,
      zip: zip || null,
      monthly_rent: rent,
      bedrooms: beds,
      bathrooms: bathVal,
      half_bathrooms: bathH,
      square_footage: sqft,
      property_type: propType,
      description: cleanForSaleText(rawDesc) || null,
      original_description: rawDesc || null,
      pets_allowed: true,
      application_fee: 50,
      security_deposit: rent,
      minimum_lease_months: null,
      original_image_urls: JSON.stringify(validPhotos.slice(0, 50)),
      _import: 'opendoor-dom-deep-scanner'
    });
  }

  // ── Progress Residential ─────────────────────────────────────
  function extractProgressResidential(doc, url) {
    const idFromUrl = (url.match(/\/([a-z0-9_-]+)\/?(?:[?#].*)?$/i) || [])[1] || 'pr_' + Date.now();

    // 1. Check JSON-LD
    const ld = extractFromJsonLd(doc, url, 'progress_residential');

    // 2. Check window state or next/hydrated script
    const nd = getNextData(doc);
    let prop = null;
    if (nd) {
      const paths = [
        ['props', 'pageProps', 'property'],
        ['props', 'pageProps', 'home'],
        ['props', 'pageProps', 'listingData'],
        ['props', 'pageProps', 'initialState', 'property'],
      ];
      for (const p of paths) {
        const v = walk(nd, p);
        if (v && (v.id || v.streetAddress || v.address || v.marketRent)) { prop = v; break; }
      }
    }

    if (prop) {
      const street = prop.streetAddress || prop.address || prop.line1 || '';
      const city   = prop.city || '';
      const state  = prop.state || prop.stateCode || '';
      const zip    = prop.zip || prop.postalCode || '';
      const beds   = prop.bedrooms != null ? prop.bedrooms : (prop.beds != null ? prop.beds : null);
      const rawDesc = String(prop.description || prop.overview || '');
      const rawBaths = prop.bathrooms != null ? prop.bathrooms : (prop.baths != null ? prop.baths : null);
      const { bathrooms: bathVal, half_bathrooms: bathH } = parseBaths(rawBaths, rawDesc);
      const sqft   = prop.squareFeet || prop.sqft || prop.livingArea || null;
      const yr     = prop.yearBuilt || null;
      const rent   = parseRent(prop.marketRent || prop.rent || prop.price, null);

      const photos = [];
      const seen = new Set();
      const addPhoto = (u) => {
        if (u && typeof u === 'string' && u.startsWith('http') && !seen.has(u)) {
          photos.push(u);
          seen.add(u);
        }
      };
      if (Array.isArray(prop.images || prop.photos || prop.media)) {
        (prop.images || prop.photos || prop.media).forEach(m => {
          addPhoto(typeof m === 'string' ? m : (m.url || m.largeImageUrl || m.href || m.src));
        });
      }
      // AEM state can contain listing facts before its image array is
      // hydrated. Supplement it with the rendered gallery.
      const dom = extractProgressResidentialDom(doc, url);
      if (dom && dom.original_image_urls) {
        try {
          const domPhotos = JSON.parse(dom.original_image_urls);
          if (Array.isArray(domPhotos)) domPhotos.forEach(addPhoto);
        } catch (_) {}
      }

      const prTitle = (prop.title && String(prop.title).trim()) || buildTitle(beds, 'SINGLE_FAMILY', city, street, null, state, zip);

      return basePayload('progress_residential', String(prop.id || prop.propertyId || idFromUrl), url, {
        title: prTitle,
        address: street, city, state, zip,
        monthly_rent: rent,
        bedrooms: beds, bathrooms: bathVal, half_bathrooms: bathH,
        square_footage: sqft ? parseInt(String(sqft), 10) : null,
        year_built: yr ? parseInt(String(yr), 10) : null,
        property_type: 'SINGLE_FAMILY',
        description: prop.description || prop.overview || null,
        original_description: prop.description || prop.overview || null,
        pets_allowed: true,
        available_date: parseDate(prop.availableDate || prop.readyDate),
        virtual_tour_url: prop.virtualTourUrl || prop.matterportUrl || (dom ? dom.virtual_tour_url : null) || null,
        original_image_urls: JSON.stringify(photos.slice(0, 50)),
      });
    }

    // 3. DOM Fallback for Progress Residential
    const dom = extractProgressResidentialDom(doc, url);
    if (ld && ld.address) {
      // The AEM detail page exposes the complete gallery and exact half-bath
      // count in rendered HTML, while JSON-LD usually has the rent and geo.
      // Merge both instead of returning the first partial representation.
      const ldPhotos = (() => {
        try { return JSON.parse(ld.original_image_urls || '[]'); } catch (_) { return []; }
      })();
      const domPhotos = (() => {
        try { return JSON.parse((dom && dom.original_image_urls) || '[]'); } catch (_) { return []; }
      })();
      return basePayload('progress_residential', String(
        (doc && doc.querySelector && doc.querySelector('[data-property-node-path]') &&
          doc.querySelector('[data-property-node-path]').getAttribute('data-property-node-path')) ||
        ld.source_listing_id || idFromUrl
      ), url, Object.assign({}, ld, dom || {}, {
        source: 'progress_residential',
        source_listing_id: String(
          (doc && doc.querySelector && doc.querySelector('[data-property-node-path]') &&
            doc.querySelector('[data-property-node-path]').getAttribute('data-property-node-path')) ||
          ld.source_listing_id || idFromUrl
        ),
        source_url: url,
        monthly_rent: (ld.monthly_rent != null ? ld.monthly_rent : (dom && dom.monthly_rent)),
        lat: ld.lat != null ? ld.lat : (dom && dom.lat),
        lng: ld.lng != null ? ld.lng : (dom && dom.lng),
        original_image_urls: JSON.stringify([...new Set(domPhotos.concat(ldPhotos))].slice(0, 50)),
      }));
    }
    return dom;
  }

  function extractProgressResidentialDom(doc, url) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    const idFromUrl = (url.match(/\/([a-z0-9_-]+)\/?(?:[?#].*)?$/i) || [])[1] || 'pr_' + Date.now();

    const headingEl = doc.querySelector('.property-details-page-container h1, .property-details-page h1, .property-details-header h1, h1.property-title, .pdp-address, .property-info .address h1, h1');
    const fullHeading = headingEl ? headingEl.textContent.replace(/\s+/g, ' ').trim() : '';
    const m = fullHeading.match(/^([^,]+),\s*([^,]+),\s*([A-Z]{2})\s*(\d{5}(?:-\d{4})?)?/i);
    const street = m ? m[1].trim() : fullHeading;
    const city   = m ? m[2].trim() : '';
    const state  = m ? m[3].trim().toUpperCase() : '';
    const zip    = m && m[4] ? m[4].trim() : '';

    const rentEl = doc.querySelector('.property-price, .market-rent, .price-display, [data-testid="rent-price"], .estimated-cost, [class*="rent"], [class*="price"], img[alt*="/Mo"], img[alt*="/mo"]');
    const rent = rentEl
      ? parseRent(rentEl.textContent || rentEl.getAttribute('alt') || '', null)
      : null;

    let beds = null, baths = null, sqft = null;
    const pageText = doc.body && doc.body.innerText ? doc.body.innerText.replace(/\s+/g, ' ') : '';
    const pageBeds = pageText.match(/(\d+)\s*(?:bed|beds|bedroom|bedrooms)\b/i);
    const pageBaths = pageText.match(/(\d+(?:\.\d+)?)\s*(?:bath|baths|bathroom|bathrooms)\b/i);
    const pageSqft = pageText.match(/([\d,]+)\s*(?:sq\.?\s*ft|square\s*feet)\b/i);
    if (pageBeds) beds = parseInt(pageBeds[1], 10);
    if (pageBaths) baths = parseFloat(pageBaths[1]);
    if (pageSqft) sqft = parseInt(pageSqft[1].replace(/,/g, ''), 10);
    const specItems = doc.querySelectorAll('.spec-item, .property-amenity, .badge-detail, .property-meta-item, .key-features-and-services-icons__list-item, li');
    specItems.forEach(item => {
      const t = item.textContent.toLowerCase();
      if (t.includes('bed') && !beds) beds = safeI(t);
      if (t.includes('bath') && !baths) {
        const bm = t.match(/([\d.]+)\s*ba/i);
        if (bm) baths = parseFloat(bm[1]);
      }
      if (t.includes('sq') || t.includes('sqft')) sqft = safeI(t);
    });

    const descEl = doc.querySelector('.property-description, .property-overview, #description, .container-dynamic-info-desc-property, .dynamic-info-desc-property');
    const rawDesc = descEl ? descEl.textContent.replace(/\s+/g, ' ').trim() : '';
    const { bathrooms: bathVal, half_bathrooms: bathH } = parseBaths(baths, rawDesc);

    const photos = [];
    const imgs = doc.querySelectorAll('.property-details-page-container img, .gallery-slider img, .property-photos img, .swiper-slide img, img[data-image-ordinal], img[src*="photos.rentprogress.com"], img[src*="rentprogress"], img.testimonial-image, picture source[srcset]');
    imgs.forEach(img => {
      const raw = img.src || img.getAttribute('data-src') || img.getAttribute('data-lazy') ||
        img.getAttribute('srcset') || '';
      const candidates = raw.split(',').map(s => s.trim().split(/\s+/)[0]);
      candidates.forEach(src => {
        if (/^https?:\/\/photos\.rentprogress\.com\//i.test(src) && !photos.includes(src)) photos.push(src);
      });
    });

    const prDomTitle = buildTitle(beds, 'SINGLE_FAMILY', city, street, fullHeading, state, zip);

    return basePayload('progress_residential', idFromUrl, url, {
      title: prDomTitle,
      address: street, city, state, zip,
      monthly_rent: rent,
      bedrooms: beds, bathrooms: bathVal, half_bathrooms: bathH,
      square_footage: sqft,
      property_type: 'SINGLE_FAMILY',
      description: rawDesc || null,
      original_description: rawDesc || null,
      pets_allowed: true,
      original_image_urls: JSON.stringify(photos.slice(0, 50)),
    });
  }

  // ── Invitation Homes ──────────────────────────────────────────
  // Invitation Homes is a Svelte application. Listing pages expose JSON-LD
  // inconsistently, so use it when present and supplement it with the
  // server-rendered address/spec/photo elements.
  function extractInvitationHomes(doc, url) {
    const routeMatch = url.match(/\/(?:property|homes-for-rent|houses-for-rent)\/([^?#]+)/i);
    const routeParts = routeMatch && routeMatch[1]
      ? routeMatch[1].split('/').filter(Boolean)
      : [];
    const idFromUrl = routeParts.length ? routeParts[routeParts.length - 1] :
      (url.match(/\/([^/?#]+)\/?$/i) || [])[1] || 'invh_' + Date.now();
    const ld = extractFromJsonLd(doc, url, 'invitation_homes');
    if (!doc || typeof doc.querySelector !== 'function') return ld;

    const textOf = (selector) => {
      const el = doc.querySelector(selector);
      return el && el.textContent ? el.textContent.replace(/\s+/g, ' ').trim() : '';
    };
    const meta = (selector) => {
      const el = doc.querySelector(selector);
      return el && el.getAttribute ? (el.getAttribute('content') || '').trim() : '';
    };
    const titleText = textOf('h1, [data-testid*="address"], [data-testid*="property-title"]') ||
      meta('meta[property="og:title"]') || doc.title || '';
    const addressMatch = titleText.match(/^([^,]+),\s*([^,]+),\s*([A-Z]{2})\s*(\d{5}(?:-\d{4})?)?/i);
    const street = addressMatch ? addressMatch[1].trim() : titleText;
    const city = addressMatch ? addressMatch[2].trim() : '';
    const state = addressMatch ? addressMatch[3].toUpperCase() : '';
    const zip = addressMatch && addressMatch[4] ? addressMatch[4] : '';
    const bodyText = doc.body && doc.body.innerText ? doc.body.innerText.replace(/\s+/g, ' ') : '';
    const rentMatch = bodyText.match(/\$[\s]*([\d,]+(?:\.\d{1,2})?)(?:\s*\/\s*(?:mo|month)|\s*per\s+month)?/i);
    const bedsMatch = bodyText.match(/(\d+)\s*(?:bed|beds|bedroom|bedrooms)\b/i);
    const bathsMatch = bodyText.match(/(\d+(?:\.\d+)?)\s*(?:bath|baths|bathroom|bathrooms)\b/i);
    const sqftMatch = bodyText.match(/([\d,]+)\s*(?:sq\.?\s*ft|square\s*feet)\b/i);
    const description = textOf('[data-testid*="description"], [class*="description"], [class*="Description"]') ||
      meta('meta[name="description"]') || null;
    const photos = [];
    const addPhoto = (raw) => {
      String(raw || '').split(',').map(s => s.trim().split(/\s+/)[0]).forEach(src => {
        if (/^https?:\/\//i.test(src) && !/logo|icon|favicon|avatar|map/i.test(src) && !photos.includes(src)) photos.push(src);
      });
    };
    doc.querySelectorAll('img, picture source').forEach(el => {
      addPhoto(el.src || el.getAttribute('src') || el.getAttribute('data-src') || el.getAttribute('srcset'));
    });
    const ldPhotos = (() => {
      try { return JSON.parse((ld && ld.original_image_urls) || '[]'); } catch (_) { return []; }
    })();
    const rawDesc = description || (ld && ld.description) || '';
    const propType = detectPropType(null, rawDesc, titleText);
    return basePayload('invitation_homes', String(
      (ld && ld.source_listing_id) || idFromUrl
    ), url, Object.assign({}, ld || {}, {
      source: 'invitation_homes',
      source_listing_id: String((ld && ld.source_listing_id) || idFromUrl),
      source_url: url,
      title: (ld && ld.title) || buildTitle(bedsMatch && Number(bedsMatch[1]), propType, city, street),
      address: (ld && ld.address) || street || null,
      city: (ld && ld.city) || city || null,
      state: (ld && ld.state) || state || null,
      zip: (ld && ld.zip) || zip || null,
      monthly_rent: ld && ld.monthly_rent != null ? ld.monthly_rent : (rentMatch ? parseRent(rentMatch[1], null) : null),
      bedrooms: ld && ld.bedrooms != null ? ld.bedrooms : (bedsMatch ? Number(bedsMatch[1]) : null),
      bathrooms: ld && ld.bathrooms != null ? ld.bathrooms : (bathsMatch ? parseBaths(Number(bathsMatch[1]), rawDesc).bathrooms : null),
      half_bathrooms: ld && ld.half_bathrooms != null ? ld.half_bathrooms : (bathsMatch && Number(bathsMatch[1]) % 1 !== 0 ? 1 : null),
      square_footage: ld && ld.square_footage != null ? ld.square_footage : (sqftMatch ? parseInt(sqftMatch[1].replace(/,/g, ''), 10) : null),
      property_type: (ld && ld.property_type) || propType,
      description: (ld && ld.description) || description,
      original_image_urls: JSON.stringify([...new Set(photos.concat(ldPhotos))].slice(0, 50)),
      pets_allowed: ld && ld.pets_allowed != null ? ld.pets_allowed : /pet friendly|pets allowed|dogs? allowed|cats? allowed/i.test(bodyText) ? true : null,
    }));
  }

  // ── CJ Real Estate ───────────────────────────────────────────
  function extractCJRealEstate(doc, url) {
    const idFromUrl = (url.match(/\/detail\/([a-z0-9_-]+)/i) || url.match(/\/listings\/([a-z0-9_-]+)/i) || url.match(/\/([a-z0-9_-]+)$/i) || [])[1] || 'cj_' + Date.now();

    // Check JSON-LD
    const ld = extractFromJsonLd(doc, url, 'cj_real_estate');
    if (ld && ld.address && ld.monthly_rent) return ld;

    if (!doc || typeof doc.querySelector !== 'function') return ld || null;

    // CJ Real Estate uses AppFolio/Propertyware layout or custom WordPress listing template
    const titleEl = doc.querySelector('.listing-title, .property-title, h1, .rental-title');
    const fullTitle = titleEl ? titleEl.textContent.trim() : '';
    const m = fullTitle.match(/^([^,]+),\s*([^,]+),\s*([A-Z]{2})\s*(\d{5})?/i);
    const street = m ? m[1].trim() : (doc.querySelector('.property-address, .address')?.textContent.trim() || fullTitle);
    const city   = m ? m[2].trim() : (doc.querySelector('.property-city, .city')?.textContent.trim() || '');
    const state  = m ? m[3].trim().toUpperCase() : (doc.querySelector('.property-state, .state')?.textContent.trim() || '');
    const zip    = m && m[4] ? m[4].trim() : (doc.querySelector('.property-zip, .zip')?.textContent.trim() || '');

    const rentEl = doc.querySelector('.listing-price, .rental-price, .rent-amount, .price');
    const rent = rentEl ? parseRent(rentEl.textContent, null) : null;

    let beds = null, baths = null, sqft = null;
    const details = doc.querySelectorAll('.detail-item, .property-specs li, .meta-item, .amenity-item, tr');
    details.forEach(el => {
      const text = el.textContent.toLowerCase();
      if (text.includes('bed') && !beds) beds = safeI(text);
      if (text.includes('bath') && !baths) {
        const bm = text.match(/([\d.]+)\s*ba/i) || text.match(/([\d.]+)\s*bath/i);
        if (bm) baths = parseFloat(bm[1]);
      }
      if ((text.includes('sq') || text.includes('square')) && !sqft) sqft = safeI(text);
    });

    const descEl = doc.querySelector('.listing-desc, .property-description, .rental-description, .description-body');
    const rawDesc = descEl ? descEl.textContent.trim() : '';
    const { bathrooms: bathVal, half_bathrooms: bathH } = parseBaths(baths, rawDesc);
    const propType = detectPropType(null, rawDesc, fullTitle);

    const photos = [];
    const imgs = doc.querySelectorAll('.property-gallery img, .listing-gallery img, .slider img, img[src*="appfolio"], img[src*="s3.amazonaws.com"], img[src*="cjproperties"]');
    imgs.forEach(img => {
      const src = img.src || img.getAttribute('data-src') || img.getAttribute('data-large');
      if (src && src.startsWith('http') && !photos.includes(src)) photos.push(src);
    });

    const cjTitle = (doc && doc.querySelector && doc.querySelector('.listing-title, .property-title, h1, .rental-title')?.textContent?.trim()) || buildTitle(beds, propType, city, street, fullTitle, state, zip);

    return basePayload('cj_real_estate', idFromUrl, url, {
      title: cjTitle,
      address: street, city, state, zip,
      monthly_rent: rent,
      bedrooms: beds, bathrooms: bathVal, half_bathrooms: bathH,
      square_footage: sqft,
      property_type: propType,
      description: rawDesc || null,
      original_description: rawDesc || null,
      pets_allowed: true,
      original_image_urls: JSON.stringify(photos.slice(0, 50)),
    });
  }

  // ── Zillow Search-Grid, Zero-Tab HTML Hydration & Policy Helpers ───
  function isZillowBotBlockedHtml(html) {
    if (!html || typeof html !== 'string') return false;
    const head = html.slice(0, 60000).toLowerCase();
    if (head.includes('__next_data__')) return false;
    return (
      head.includes('px-captcha') ||
      head.includes('perimeterx') ||
      head.includes('access to this page has been denied') ||
      head.includes('verify you are human') ||
      head.includes('are you a robot') ||
      head.includes('please verify you are a human')
    );
  }

  function parseNextDataFromHtml(html) {
    if (!html || typeof html !== 'string') return null;
    const match = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
    if (!match || !match[1]) return null;
    try {
      return JSON.parse(match[1]);
    } catch (_) {
      return null;
    }
  }

  function resolveZillowUrl(rawUrl, baseUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    try {
      const base = (baseUrl && /^https?:\/\//i.test(baseUrl)) ? baseUrl : 'https://www.zillow.com/';
      const u = new URL(trimmed, base);
      if (!/zillow\.com$/i.test(u.hostname) && !/\.zillow\.com$/i.test(u.hostname)) {
        return u.toString();
      }
      // Strip transient search state hash/tracking while keeping canonical path
      u.hash = '';
      if (u.pathname.includes('/homedetails/') || /_zpid\/?$/i.test(u.pathname)) {
        u.search = '';
      }
      return u.toString();
    } catch (_) {
      if (trimmed.startsWith('/')) return 'https://www.zillow.com' + trimmed;
      return trimmed;
    }
  }

  function normalizeZillowSearchItem(item, baseUrl) {
    if (!item || typeof item !== 'object') return null;
    const unwrapped = (item.property && typeof item.property === 'object' && !Array.isArray(item.property))
      ? Object.assign({}, item.property, item)
      : (item.home && typeof item.home === 'object' && !Array.isArray(item.home))
        ? Object.assign({}, item.home, item)
        : item;
    const hdp = (unwrapped.hdpData && unwrapped.hdpData.homeInfo) ? unwrapped.hdpData.homeInfo : {};
    const addrObj = (unwrapped.address && typeof unwrapped.address === 'object') ? unwrapped.address : {};
    const rawZpid = unwrapped.zpid || hdp.zpid || unwrapped.id || null;
    const candidateHref = unwrapped.detailUrl || unwrapped.hdpUrl || unwrapped.url || unwrapped.permalink ||
      (rawZpid && /^\d+$/.test(String(rawZpid)) ? `/homedetails/${rawZpid}_zpid/` : null);
    const urlStr = resolveZillowUrl(candidateHref, baseUrl);
    const zpidMatch = urlStr ? urlStr.match(/(\d+)_zpid/i) : null;
    const zpid = (rawZpid && /^\d+$/.test(String(rawZpid))) ? String(rawZpid) : (zpidMatch ? zpidMatch[1] : null);
    if (!zpid && !urlStr) return null;

    let street = hdp.streetAddress || unwrapped.addressStreet || unwrapped.streetAddress || addrObj.streetAddress || null;
    let city = hdp.city || unwrapped.addressCity || unwrapped.city || addrObj.city || null;
    let state = hdp.state || unwrapped.addressState || unwrapped.state || addrObj.state || null;
    let zip = hdp.zipcode || unwrapped.addressZipcode || unwrapped.zipcode || addrObj.zipcode || null;

    const strAddress = typeof unwrapped.address === 'string' ? unwrapped.address : null;
    if (!street && strAddress) {
      const parts = strAddress.split(',').map(s => s.trim());
      if (parts.length >= 3) {
        street = parts[0];
        city = city || parts[1];
        const sz = parts[2].split(/\s+/);
        state = state || sz[0] || null;
        zip = zip || sz[1] || null;
      } else {
        street = strAddress;
      }
    }

    const latLong = unwrapped.latLong || {};
    const lat = hdp.latitude ?? latLong.latitude ?? unwrapped.latitude ?? null;
    const lng = hdp.longitude ?? latLong.longitude ?? unwrapped.longitude ?? null;

    const rawPrice = hdp.price ?? unwrapped.unformattedPrice ?? unwrapped.price ?? null;
    const rent = parseRent(rawPrice, unwrapped.price);

    const beds = hdp.bedrooms ?? unwrapped.bedrooms ?? unwrapped.beds ?? null;
    const bathsRaw = hdp.bathrooms ?? unwrapped.bathrooms ?? unwrapped.baths ?? null;
    const { bathrooms: bathVal, half_bathrooms: bathH } = resolveResoBaths(
      hdp,
      hdp.resoFacts || unwrapped.resoFacts || null,
      bathsRaw,
      null
    );
    const sqft = hdp.livingArea ?? unwrapped.livingArea ?? unwrapped.area ?? null;

    const rawPhotos = [];
    for (const pArr of [unwrapped.carouselPhotos, unwrapped.miniCardPhotos, unwrapped.responsivePhotos]) {
      if (Array.isArray(pArr)) {
        pArr.forEach(p => {
          const u = typeof p === 'string'
            ? p
            : (p && (bestJpeg(p.mixedSources) || p.url || p.src));
          if (u && typeof u === 'string' && u.startsWith('http')) rawPhotos.push(u);
        });
      }
    }
    for (const singleU of [unwrapped.hiResImageLink, unwrapped.desktopWebHdpImageLink, unwrapped.imgSrc, unwrapped.mediumImageLink, unwrapped.imageUrl]) {
      if (singleU && typeof singleU === 'string' && singleU.startsWith('http')) {
        rawPhotos.push(singleU);
      }
    }

    const statusType = String(
      hdp.homeStatus || unwrapped.homeStatus || unwrapped.statusType || unwrapped.marketingStatusSimplifiedCd || unwrapped.listingStatus || ''
    ).trim() || null;
    const propType = detectPropType(
      hdp.homeType || unwrapped.homeType || null,
      unwrapped.statusText || '',
      strAddress || '',
      street || ''
    );

    return {
      zpid: zpid || null,
      detailUrl: urlStr,
      statusType,
      statusText: unwrapped.statusText || unwrapped.homeStatus || null,
      address: street,
      city,
      state,
      zip,
      lat: lat != null ? Number(lat) : null,
      lng: lng != null ? Number(lng) : null,
      monthly_rent: rent,
      bedrooms: beds != null ? Number(beds) : null,
      bathrooms: bathVal,
      half_bathrooms: bathH,
      square_footage: sqft != null ? safeI(sqft) : null,
      property_type: propType,
      broker_name: unwrapped.brokerName || hdp.brokerName || (unwrapped.attributionInfo && unwrapped.attributionInfo.brokerName) || null,
      agent_name: unwrapped.agentName || hdp.agentName || (unwrapped.attributionInfo && unwrapped.attributionInfo.agentName) || null,
      carousel_photos: dedupZillowPhotos(rawPhotos).slice(0, 50),
      hdp_home_info: Object.keys(hdp).length ? hdp : null,
    };
  }

  function parseZillowFavoritesCount(source, doc) {
    let bestCount = null;
    const recordCount = (n) => {
      const val = Number(n);
      if (Number.isFinite(val) && val >= 0 && val <= 10000) {
        if (bestCount == null || val > bestCount) bestCount = Math.floor(val);
      }
    };

    const nd = (source && typeof source === 'object' && typeof source.getElementById !== 'function')
      ? source
      : getNextData(doc || source);

    if (nd && typeof nd === 'object') {
      const seen = new WeakSet();
      const visit = (node, depth, underFavKey) => {
        if (!node || typeof node !== 'object' || depth > 7 || seen.has(node)) return;
        seen.add(node);
        if (Array.isArray(node)) {
          for (let i = 0; i < Math.min(node.length, 40); i++) {
            visit(node[i], depth + 1, underFavKey);
          }
          return;
        }
        for (const key of Object.keys(node)) {
          const val = node[key];
          const isFavKey = underFavKey || /saved|favorite|shortlist|wishlist|list/i.test(key);
          if (typeof val === 'number' && isFavKey && /^(total|totalCount|savedHomesCount|favoritesCount|count|totalResultCount|numSavedHomes)$/i.test(key)) {
            recordCount(val);
          } else if (typeof val === 'number' && /^(savedHomesCount|favoritesCount|numSavedHomes)$/i.test(key)) {
            recordCount(val);
          } else if (val && typeof val === 'object') {
            visit(val, depth + 1, isFavKey);
          }
        }
      };
      visit(nd, 0, false);
    }

    if (doc && typeof doc.querySelectorAll === 'function') {
      const countSelectors = [
        '[data-testid*="saved-homes-count"]',
        '[data-test*="saved-homes-count"]',
        '[data-testid*="favorites-count"]',
        '[data-testid*="saved-count"]',
        'h1, h2, [role="tablist"] button, [role="tab"]'
      ].join(', ');
      const els = doc.querySelectorAll(countSelectors);
      els.forEach((el) => {
        const txt = (el && el.textContent ? el.textContent : '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length > 120) return;
        const m1 = txt.match(/(\d[\d,]*)\s*(?:saved\s*homes?|favorites?|saved\s*properties|saved\s*listings?)\b/i);
        if (m1) recordCount(parseInt(m1[1].replace(/,/g, ''), 10));
        const m2 = txt.match(/(?:saved\s*homes?|favorites?|homes)\s*\(\s*(\d[\d,]*)\s*\)/i);
        if (m2) recordCount(parseInt(m2[1].replace(/,/g, ''), 10));
        const m3 = txt.match(/of\s+(\d[\d,]*)\s*(?:saved|favorites?|homes?|results?)/i);
        if (m3) recordCount(parseInt(m3[1].replace(/,/g, ''), 10));
      });
      if (bestCount == null && doc.body && doc.body.textContent) {
        const bodySample = doc.body.textContent.slice(0, 6000).replace(/\s+/g, ' ');
        const mBody = bodySample.match(/\b(\d{1,4})\s+(?:saved\s+homes?|favorites?|properties\s+saved)\b/i) ||
                      bodySample.match(/\bShowing\s+\d+\s*[–-]\s*\d+\s+of\s+(\d{1,4})\b/i);
        if (mBody) recordCount(parseInt(mBody[1].replace(/,/g, ''), 10));
      }
    }
    return bestCount;
  }

  function extractZillowFavoritesData(source, baseUrl, doc) {
    let nd = null;
    if (typeof source === 'string') {
      nd = source.trim().startsWith('{') ? getNextData(source) : parseNextDataFromHtml(source);
    } else if (source && typeof source.getElementById === 'function') {
      nd = getNextData(source);
    } else if (source && typeof source === 'object') {
      nd = source;
    }

    const byZpid = {};
    const list = [];
    const totalPagesCandidates = [];
    const mergeNorm = (norm) => {
      if (!norm || !norm.zpid) return;
      if (!byZpid[norm.zpid]) {
        byZpid[norm.zpid] = norm;
        list.push(norm);
      } else {
        const existing = byZpid[norm.zpid];
        if ((!existing.carousel_photos || existing.carousel_photos.length === 0) && norm.carousel_photos.length > 0) {
          existing.carousel_photos = norm.carousel_photos;
        }
        if (!existing.address && norm.address) existing.address = norm.address;
        if (!existing.city && norm.city) existing.city = norm.city;
        if (!existing.state && norm.state) existing.state = norm.state;
        if (!existing.zip && norm.zip) existing.zip = norm.zip;
        if (existing.monthly_rent == null && norm.monthly_rent != null) existing.monthly_rent = norm.monthly_rent;
        if (existing.bedrooms == null && norm.bedrooms != null) existing.bedrooms = norm.bedrooms;
        if (existing.bathrooms == null && norm.bathrooms != null) existing.bathrooms = norm.bathrooms;
        if (existing.square_footage == null && norm.square_footage != null) existing.square_footage = norm.square_footage;
        if (!existing.statusType && norm.statusType) existing.statusType = norm.statusType;
        if (existing.lat == null && norm.lat != null) existing.lat = norm.lat;
        if (existing.lng == null && norm.lng != null) existing.lng = norm.lng;
        if (!existing.detailUrl && norm.detailUrl) existing.detailUrl = norm.detailUrl;
      }
    };

    if (nd && typeof nd === 'object') {
      const seen = new WeakSet();
      const visit = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 9 || seen.has(node)) return;
        seen.add(node);

        if (Array.isArray(node)) {
          for (const item of node) {
            if (item && typeof item === 'object') {
              const maybeZpid = item.zpid || (item.property && item.property.zpid) || (item.home && item.home.zpid) || (item.hdpData && item.hdpData.homeInfo && item.hdpData.homeInfo.zpid);
              const maybeUrl = item.detailUrl || item.hdpUrl || (item.property && (item.property.hdpUrl || item.property.detailUrl));
              if (maybeZpid || (typeof maybeUrl === 'string' && /_zpid/i.test(maybeUrl))) {
                mergeNorm(normalizeZillowSearchItem(item, baseUrl));
              }
              visit(item, depth + 1);
            }
          }
          return;
        }

        if (typeof node.totalPages === 'number' && node.totalPages > 1 && node.totalPages <= 100) {
          totalPagesCandidates.push(Math.floor(node.totalPages));
        }

        const directZpid = node.zpid && /^\d+$/.test(String(node.zpid)) ? String(node.zpid) : null;
        if (directZpid && (node.streetAddress || node.address || node.hdpUrl || node.detailUrl || node.price != null || node.unformattedPrice != null)) {
          mergeNorm(normalizeZillowSearchItem(node, baseUrl));
        }

        for (const k of Object.keys(node)) {
          const val = node[k];
          if (k === 'gdpClientCache' && typeof val === 'string') {
            try { visit(JSON.parse(val), depth + 1); } catch (_) {}
          } else if (val && typeof val === 'object') {
            visit(val, depth + 1);
          }
        }
      };
      visit(nd, 0);
    }

    const totalCount = parseZillowFavoritesCount(nd, doc || (source && typeof source.querySelectorAll === 'function' ? source : null));
    const totalPages = totalPagesCandidates.length ? Math.max(...totalPagesCandidates) : (totalCount && list.length > 0 && totalCount > list.length ? Math.ceil(totalCount / Math.max(list.length, 10)) : 1);
    return {
      byZpid,
      list,
      totalCount: totalCount != null ? Math.max(totalCount, list.length) : list.length,
      totalPages: Math.min(Math.max(totalPages, 1), 50)
    };
  }

  function extractZillowSearchCache(source, baseUrl) {
    let nd = null;
    if (typeof source === 'string') {
      nd = source.trim().startsWith('{') ? getNextData(source) : parseNextDataFromHtml(source);
    } else {
      nd = getNextData(source);
    }
    const byZpid = {};
    const list = [];
    if (!nd || typeof nd !== 'object') return { byZpid, list };

    const sps = walk(nd, ['props', 'pageProps', 'searchPageState']) ||
                walk(nd, ['props', 'pageProps', 'initialReduxState', 'searchPageState']) ||
                null;
    const buckets = [
      walk(sps, ['cat1', 'searchResults', 'listResults']),
      walk(sps, ['cat1', 'searchResults', 'mapResults']),
      walk(sps, ['cat1', 'searchResults', 'relaxResults']),
      walk(sps, ['cat2', 'searchResults', 'listResults']),
      walk(sps, ['cat2', 'searchResults', 'mapResults']),
      walk(nd, ['props', 'pageProps', 'searchResults', 'listResults']),
      walk(nd, ['props', 'pageProps', 'initialData', 'searchResults', 'listResults']),
    ];

    for (const arr of buckets) {
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        const norm = normalizeZillowSearchItem(item, baseUrl);
        if (!norm || !norm.zpid) continue;
        if (!byZpid[norm.zpid]) {
          byZpid[norm.zpid] = norm;
          list.push(norm);
        } else {
          // Merge missing carousel photos or coordinates from sibling bucket (e.g., listResults + mapResults)
          const existing = byZpid[norm.zpid];
          if ((!existing.carousel_photos || existing.carousel_photos.length === 0) && norm.carousel_photos.length > 0) {
            existing.carousel_photos = norm.carousel_photos;
          }
          if (existing.lat == null && norm.lat != null) existing.lat = norm.lat;
          if (existing.lng == null && norm.lng != null) existing.lng = norm.lng;
          if (!existing.detailUrl && norm.detailUrl) existing.detailUrl = norm.detailUrl;
        }
      }
    }

    // Merge Favorites / Saved Homes objects from NextData if present
    const favData = extractZillowFavoritesData(nd, baseUrl, null);
    for (const favItem of favData.list) {
      if (!byZpid[favItem.zpid]) {
        byZpid[favItem.zpid] = favItem;
        list.push(favItem);
      }
    }
    return { byZpid, list };
  }

  function countDistinctZpidsInElement(el) {
    if (!el || typeof el.querySelectorAll !== 'function') return 0;
    const links = el.querySelectorAll('a[href*="_zpid"], [data-zpid]');
    const zpids = new Set();
    links.forEach((node) => {
      const dz = node.getAttribute && node.getAttribute('data-zpid');
      if (dz && /^\d+$/.test(dz)) zpids.add(dz);
      const href = node.getAttribute && (node.getAttribute('href') || '');
      const m = href && href.match(/(\d+)_zpid/i);
      if (m) zpids.add(m[1]);
    });
    return zpids.size;
  }

  function findBoundedCardContainer(linkEl) {
    if (!linkEl) return null;
    if (typeof linkEl.closest === 'function') {
      const explicit = linkEl.closest(
        'article[data-test="property-card"], article[data-testid="property-card"], div[data-testid="property-card"], ' +
        'li[data-test="property-card"], [data-testid*="saved-home"], [data-test*="saved-home"], ' +
        '[class*="SavedHomeCard"], [class*="saved-home-card"], [id^="zpid_"]'
      );
      if (explicit && countDistinctZpidsInElement(explicit) <= 1) return explicit;
    }

    // Walk up up to 6 ancestors looking for a single-listing card wrapper
    let best = null;
    let cur = linkEl.parentElement;
    for (let depth = 0; cur && depth < 6; depth++) {
      const tag = String(cur.tagName || '').toUpperCase();
      if (tag === 'BODY' || tag === 'HTML' || tag === 'MAIN') break;
      const distinct = countDistinctZpidsInElement(cur);
      if (distinct > 1) break;
      const hasCardSignals = Boolean(
        (cur.querySelector && (cur.querySelector('img') || cur.querySelector('address'))) ||
        /\$\s*\d/.test(cur.textContent || '')
      );
      if (hasCardSignals || tag === 'ARTICLE' || tag === 'LI') {
        best = cur;
      }
      cur = cur.parentElement;
    }
    return best;
  }

  function buildCardRefFromElement(rootEl, zpid, resolvedUrl, cache) {
    const cached = (cache.byZpid && cache.byZpid[zpid]) || null;
    const addrEl = rootEl.querySelector ? rootEl.querySelector('address, [data-test="property-card-addr"], [data-testid="property-card-addr"], [class*="Address"]') : null;
    const priceEl = rootEl.querySelector ? rootEl.querySelector('[data-test="property-card-price"], [data-testid="property-card-price"], span[class*="Price"], [class*="price"]') : null;
    const detailsEl = rootEl.querySelector ? rootEl.querySelector('ul[class*="StyledPropertyCardHomeDetailsList"], [data-testid="property-card-details"], ul') : null;
    const statusEl = rootEl.querySelector ? rootEl.querySelector('[data-test="property-card-status"], [data-testid="property-card-status"], [class*="StatusText"], [class*="Badge"], [class*="status"]') : null;

    const cardText = rootEl.textContent || '';
    const rawAddressText = (addrEl && addrEl.textContent ? addrEl.textContent.trim() : '') || '';
    let domStreet = null, domCity = null, domState = null, domZip = null;
    if (rawAddressText) {
      const parts = rawAddressText.split(',').map(s => s.trim());
      if (parts.length >= 3) {
        domStreet = parts[0];
        domCity = parts[1];
        const sz = parts[2].split(/\s+/);
        domState = sz[0] || null;
        domZip = sz[1] || null;
      } else {
        domStreet = rawAddressText;
      }
    }

    const rawPriceText = priceEl && priceEl.textContent ? priceEl.textContent.trim() : '';
    const domRent = parseRent(rawPriceText, cardText);
    const detText = (detailsEl && detailsEl.textContent) || cardText;
    const bMatch = detText.match(/(\d+)\s*(?:bd|bed|bds|Studio)/i);
    const baMatch = detText.match(/(\d+(?:\.\d+)?)\s*(?:ba|bath)/i);
    const sqMatch = detText.match(/([\d,]+)\s*(?:sqft|sq\s*ft)/i);
    const domStatusText = (statusEl && statusEl.textContent ? statusEl.textContent.trim() : '') ||
      (/\b(for\s+sale|recently\s+sold|off\s+market|pending|contingent)\b/i.test(cardText)
        ? (cardText.match(/\b(for\s+sale|recently\s+sold|off\s+market|pending|contingent)\b/i)[1])
        : '');

    const domPhotos = [];
    if (rootEl.querySelectorAll) {
      rootEl.querySelectorAll('img[src^="http"]').forEach((img) => {
        const src = img.getAttribute('src') || img.src;
        if (src && !/map|staticmap|avatar|icon|logo/i.test(src)) domPhotos.push(src);
      });
    }

    return {
      zpid,
      detailUrl: resolvedUrl || (cached && cached.detailUrl) || `https://www.zillow.com/homedetails/${zpid}_zpid/`,
      address: (cached && cached.address) || domStreet || null,
      city: (cached && cached.city) || domCity || null,
      state: (cached && cached.state) || domState || null,
      zip: (cached && cached.zip) || domZip || null,
      monthly_rent: (cached && cached.monthly_rent != null) ? cached.monthly_rent : domRent,
      bedrooms: (cached && cached.bedrooms != null) ? cached.bedrooms : (bMatch ? parseInt(bMatch[1], 10) : null),
      bathrooms: (cached && cached.bathrooms != null) ? cached.bathrooms : (baMatch ? parseFloat(baMatch[1]) : null),
      square_footage: (cached && cached.square_footage != null) ? cached.square_footage : (sqMatch ? parseInt(sqMatch[1].replace(/,/g, ''), 10) : null),
      property_type: (cached && cached.property_type) || detectPropType(null, domStatusText + ' ' + rawAddressText, rawAddressText, domStreet || ''),
      statusType: (cached && cached.statusType) || null,
      statusText: domStatusText || (cached && cached.statusText) || null,
      lat: cached ? cached.lat : null,
      lng: cached ? cached.lng : null,
      broker_name: cached ? cached.broker_name : null,
      agent_name: cached ? cached.agent_name : null,
      carousel_photos: (cached && cached.carousel_photos && cached.carousel_photos.length) ? cached.carousel_photos : dedupZillowPhotos(domPhotos).slice(0, 10),
      cardEl: rootEl,
    };
  }

  function extractZillowCardRefs(doc, pageUrl, searchCache) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    const cache = (searchCache && searchCache.byZpid)
      ? searchCache
      : extractZillowSearchCache(doc, pageUrl);
    const candidates = doc.querySelectorAll([
      'article[data-test="property-card"]',
      'article[data-testid="property-card"]',
      'div[data-testid="property-card"]',
      'li[data-test="property-card"]',
      '[data-testid="property-card-content"]',
      '[data-testid*="saved-home"]',
      '[data-test*="saved-home"]',
      '[class*="SavedHomeCard"]',
      '[class*="saved-home-card"]',
      '[class*="MobileListCard"]',
      '[data-zpid]',
      '[id^="zpid_"]'
    ].join(', '));

    const seenElements = new Set();
    const seenZpids = new Set();
    const cards = [];

    for (const el of candidates) {
      if (!el || seenElements.has(el)) continue;
      // Avoid nested duplicate matches inside the same card
      const outer = typeof el.closest === 'function'
        ? el.closest('article[data-test="property-card"], article[data-testid="property-card"], div[data-testid="property-card"], li[data-test="property-card"], [data-testid*="saved-home"], [data-test*="saved-home"], [class*="SavedHomeCard"], [id^="zpid_"]')
        : null;
      const rootEl = outer || el;
      if (seenElements.has(rootEl)) continue;
      seenElements.add(rootEl);

      // Find detail link inside card
      const linkEl = rootEl.querySelector
        ? rootEl.querySelector('a[data-test="property-card-link"], a[data-testid="property-card-link"], a[href*="_zpid"], a[href*="/homedetails/"], a[href*="/b/"]')
        : null;
      const href = linkEl ? (linkEl.getAttribute('href') || linkEl.href || '') : '';
      const resolvedUrl = resolveZillowUrl(href, pageUrl);

      let zpid = (rootEl.getAttribute && rootEl.getAttribute('data-zpid')) || null;
      if (!zpid && rootEl.id && /^zpid_(\d+)/i.test(rootEl.id)) {
        zpid = rootEl.id.match(/^zpid_(\d+)/i)[1];
      }
      if (!zpid && resolvedUrl) {
        const zm = resolvedUrl.match(/(\d+)_zpid/i);
        if (zm) zpid = zm[1];
      }
      if (!zpid || !/^\d+$/.test(String(zpid))) continue;
      zpid = String(zpid);
      if (seenZpids.has(zpid)) continue;
      seenZpids.add(zpid);

      cards.push(buildCardRefFromElement(rootEl, zpid, resolvedUrl, cache));
    }

    // Pass 2: Favorites / Saved Homes & alternative Zillow cards that omit data-testid="property-card"
    const fallbackLinks = doc.querySelectorAll('a[href*="_zpid"], a[href*="/homedetails/"]');
    for (const linkEl of fallbackLinks) {
      if (linkEl.closest && (linkEl.closest('#cp-widget-container') || linkEl.closest('#cp-search-hud'))) continue;
      const href = (linkEl.getAttribute && linkEl.getAttribute('href')) || linkEl.href || '';
      const resolvedUrl = resolveZillowUrl(href, pageUrl);
      const zm = resolvedUrl ? resolvedUrl.match(/(\d+)_zpid/i) : null;
      if (!zm) continue;
      const zpid = zm[1];
      if (seenZpids.has(zpid)) continue;
      const rootEl = findBoundedCardContainer(linkEl);
      if (!rootEl || seenElements.has(rootEl)) continue;
      seenElements.add(rootEl);
      seenZpids.add(zpid);
      cards.push(buildCardRefFromElement(rootEl, zpid, resolvedUrl, cache));
    }

    return cards;
  }

  function normalizeZillowGraphqlProperty(propObj, detailUrl) {
    if (!propObj || typeof propObj !== 'object') return null;
    const prop = propObj.property || (propObj.data && propObj.data.property) || propObj;
    if (!prop || !prop.zpid) return null;
    const syntheticNextData = {
      props: {
        pageProps: {
          componentProps: {
            gdpClientCache: {
              hydrated: { property: prop }
            }
          }
        }
      }
    };
    const extracted = extractZillowNextData(syntheticNextData, detailUrl || `https://www.zillow.com/homedetails/${prop.zpid}_zpid/`);
    return extracted;
  }

  function parseJsonLdStringsFromHtml(html) {
    if (!html || typeof html !== 'string') return [];
    const items = [];
    const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      try {
        const raw = JSON.parse(m[1]);
        if (Array.isArray(raw)) items.push(...raw);
        else if (raw && raw['@graph'] && Array.isArray(raw['@graph'])) items.push(...raw['@graph']);
        else if (raw) items.push(raw);
      } catch (_) {}
    }
    return items;
  }

  function extractZillowFromHtml(html, detailUrl) {
    if (!html || typeof html !== 'string') return null;

    // Path 1: Fast __NEXT_DATA__ string parse (full fidelity, zero DOM needed)
    const nd = parseNextDataFromHtml(html);
    if (nd) {
      const nextExtracted = extractZillowNextData(nd, detailUrl);
      if (nextExtracted) {
        const photos = JSON.parse(nextExtracted.original_image_urls || '[]');
        if (nextExtracted.address && (nextExtracted.description || photos.length >= 2)) {
          return nextExtracted;
        }
        // Keep partial HDP result to merge with DOMParser/JSON-LD fallback below
        if (typeof DOMParser !== 'undefined') {
          try {
            const parsedDoc = new DOMParser().parseFromString(html, 'text/html');
            const fullRes = extractZillow(parsedDoc, detailUrl);
            if (fullRes) return mergeNonEmpty(nextExtracted, fullRes);
          } catch (_) {}
        }
        return nextExtracted;
      }
    }

    // Path 2: Browser DOMParser fallback (handles hydrated HTML + JSON-LD + DOM)
    if (typeof DOMParser !== 'undefined') {
      try {
        const parsedDoc = new DOMParser().parseFromString(html, 'text/html');
        const domRes = extractZillow(parsedDoc, detailUrl);
        if (domRes) return domRes;
      } catch (_) {}
    }

    // Path 3: Pure-string JSON-LD fallback (works in Node/headless workers without DOMParser)
    const ldItems = parseJsonLdStringsFromHtml(html);
    if (ldItems.length > 0) {
      const fakeDoc = {
        querySelectorAll: () => ldItems.map(item => ({ textContent: JSON.stringify(item) }))
      };
      const ldRes = extractFromJsonLd(fakeDoc, detailUrl, 'zillow');
      if (ldRes) return ldRes;
    }

    if (isZillowBotBlockedHtml(html)) {
      return { _blocked: true, _error: 'Zillow challenge page returned' };
    }
    return null;
  }

  function hydrateZillowCardPayload(hdpPayload, searchEntry, cardSnapshot, detailUrl) {
    const zpid = String(
      (hdpPayload && hdpPayload.source_listing_id) ||
      (searchEntry && searchEntry.zpid) ||
      (cardSnapshot && cardSnapshot.zpid) ||
      ((String(detailUrl || '').match(/(\d+)_zpid/i) || [])[1]) ||
      ''
    );
    const canonicalUrl = canonicalZillowUrl(
      (hdpPayload && hdpPayload.source_url) || (searchEntry && searchEntry.detailUrl) || (cardSnapshot && cardSnapshot.detailUrl) || detailUrl || '',
      zpid
    );

    const fallbackPhotos = dedupZillowPhotos([
      ...((searchEntry && searchEntry.carousel_photos) || []),
      ...((cardSnapshot && cardSnapshot.carousel_photos) || [])
    ]).slice(0, 50);

    const fallbackBase = basePayload('zillow', zpid, canonicalUrl, {
      address: (cardSnapshot && cardSnapshot.address) || (searchEntry && searchEntry.address) || null,
      city: (cardSnapshot && cardSnapshot.city) || (searchEntry && searchEntry.city) || null,
      state: (cardSnapshot && cardSnapshot.state) || (searchEntry && searchEntry.state) || null,
      zip: (cardSnapshot && cardSnapshot.zip) || (searchEntry && searchEntry.zip) || null,
      lat: (searchEntry && searchEntry.lat) ?? (cardSnapshot && cardSnapshot.lat) ?? null,
      lng: (searchEntry && searchEntry.lng) ?? (cardSnapshot && cardSnapshot.lng) ?? null,
      monthly_rent: (cardSnapshot && cardSnapshot.monthly_rent) ?? (searchEntry && searchEntry.monthly_rent) ?? null,
      bedrooms: (cardSnapshot && cardSnapshot.bedrooms) ?? (searchEntry && searchEntry.bedrooms) ?? null,
      bathrooms: (cardSnapshot && cardSnapshot.bathrooms) ?? (searchEntry && searchEntry.bathrooms) ?? null,
      half_bathrooms: (searchEntry && searchEntry.half_bathrooms) ?? null,
      total_bathrooms: (cardSnapshot && cardSnapshot.bathrooms) ?? (searchEntry && searchEntry.bathrooms) ?? null,
      square_footage: (cardSnapshot && cardSnapshot.square_footage) ?? (searchEntry && searchEntry.square_footage) ?? null,
      property_type: (searchEntry && searchEntry.property_type) || (cardSnapshot && cardSnapshot.property_type) || 'APARTMENT',
      source_status: (searchEntry && searchEntry.statusType) || (cardSnapshot && cardSnapshot.statusType) || (cardSnapshot && cardSnapshot.statusText) || null,
      broker_name: (searchEntry && searchEntry.broker_name) || (cardSnapshot && cardSnapshot.broker_name) || null,
      agent_name: (searchEntry && searchEntry.agent_name) || (cardSnapshot && cardSnapshot.agent_name) || null,
      original_image_urls: JSON.stringify(fallbackPhotos),
    });

    if (!hdpPayload || hdpPayload._blocked) {
      if (fallbackBase.address && fallbackBase.city && fallbackBase.state) {
        fallbackBase.title = `${fallbackBase.address}, ${fallbackBase.city}, ${fallbackBase.state}${fallbackBase.zip ? ' ' + fallbackBase.zip : ''}`;
      }
      return fallbackBase;
    }

    const merged = mergeNonEmpty(fallbackBase, hdpPayload);
    // Preserve HDP photo order if HDP had photos, otherwise use fallback carousel photos
    let hdpPhotos = [];
    try { hdpPhotos = JSON.parse(hdpPayload.original_image_urls || '[]'); } catch (_) {}
    if (Array.isArray(hdpPhotos) && hdpPhotos.length > 0) {
      merged.original_image_urls = JSON.stringify(dedupZillowPhotos(hdpPhotos).slice(0, 50));
    } else {
      merged.original_image_urls = JSON.stringify(fallbackPhotos);
    }

    // Recompute half_bathrooms & fractional bathroom precision safely if merged,
    // giving precedence to RESO bathroomsFull + bathroomsHalf from HDP raw payload.
    const mergedRaw = merged.source_raw_payload && typeof merged.source_raw_payload === 'object'
      ? merged.source_raw_payload
      : null;
    if (mergedRaw || merged.bathrooms != null) {
      const parsedB = mergedRaw
        ? resolveResoBaths(mergedRaw, mergedRaw.resoFacts, merged.bathrooms, merged.description || '')
        : parseBaths(merged.bathrooms, merged.description || '');
      if (parsedB.bathrooms != null) {
        merged.bathrooms = parsedB.bathrooms;
        merged.half_bathrooms = parsedB.half_bathrooms != null ? parsedB.half_bathrooms : (merged.half_bathrooms ?? null);
        merged.total_bathrooms = parsedB.bathrooms;
      }
    }

    // Standardized short title per platform rule if missing
    if (!merged.title && merged.address) {
      merged.title = merged.city && merged.state
        ? `${merged.address}, ${merged.city}, ${merged.state}${merged.zip ? ' ' + merged.zip : ''}`
        : merged.address;
    }

    merged.source_url = canonicalUrl;
    merged.source_listing_id = zpid || merged.source_listing_id;
    return merged;
  }

  function normalizeClientMatchText(v) {
    return String(v || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function extractZillowProfileSlugClient(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    const m = s.match(/zillow\.com\/profile\/([^/?#]+)/i);
    if (m && m[1]) {
      try { return decodeURIComponent(m[1]).trim().toLowerCase(); } catch (_) { return m[1].trim().toLowerCase(); }
    }
    if (/^[a-z0-9._-]{2,120}$/i.test(s) && s.includes('-')) return s.toLowerCase();
    return null;
  }

  function matchProhibitedProfileClient(listing, profiles) {
    if (!listing || !Array.isArray(profiles) || profiles.length === 0) {
      return { matched: false };
    }
    const raw = (listing.source_raw_payload && typeof listing.source_raw_payload === 'object') ? listing.source_raw_payload : {};
    const ai = (raw.attributionInfo && typeof raw.attributionInfo === 'object') ? raw.attributionInfo : {};
    const candidates = [];
    const push = (field, val) => {
      if (val == null) return;
      const s = String(val).trim();
      if (s) candidates.push({ field, value: s });
    };
    push('agent_name', listing.agent_name);
    push('broker_name', listing.broker_name);
    push('source_url', listing.source_url);
    push('attributionInfo.agentName', ai.agentName);
    push('attributionInfo.brokerName', ai.brokerName);
    push('attributionInfo.listingAttribution', ai.listingAttribution);
    push('attributionInfo.trueStatusProvider', ai.trueStatusProvider);
    push('attributionInfo.profileUrl', ai.profileUrl);
    push('raw.agentName', raw.agentName);
    push('raw.brokerName', raw.brokerName);
    push('description', listing.description);

    for (const prof of profiles) {
      if (!prof) continue;
      const mode = String(prof.match_mode || 'token_phrase').toLowerCase();
      const terms = [prof.canonical_name, ...(Array.isArray(prof.aliases) ? prof.aliases : [])]
        .map(t => String(t || '').trim())
        .filter(Boolean);
      const slugs = (Array.isArray(prof.zillow_profile_urls) ? prof.zillow_profile_urls : [])
        .map(u => extractZillowProfileSlugClient(u))
        .filter(Boolean);

      for (const c of candidates) {
        const cSlug = extractZillowProfileSlugClient(c.value);
        if (cSlug && slugs.includes(cSlug)) {
          return {
            matched: true,
            canonical_name: prof.canonical_name,
            matched_term: cSlug,
            matched_field: c.field,
            matched_by: 'zillow_profile_url',
          };
        }

        const normCand = normalizeClientMatchText(c.value);
        if (!normCand) continue;

        for (const term of terms) {
          const normTerm = normalizeClientMatchText(term);
          if (!normTerm || normTerm.length < 3) continue;
          if (mode === 'normalized_exact') {
            if (normCand === normTerm) {
              return {
                matched: true,
                canonical_name: prof.canonical_name,
                matched_term: term,
                matched_field: c.field,
                matched_by: 'name_or_alias',
              };
            }
          } else {
            const paddedCand = ` ${normCand} `;
            const paddedTerm = ` ${normTerm} `;
            if (paddedCand.includes(paddedTerm)) {
              return {
                matched: true,
                canonical_name: prof.canonical_name,
                matched_term: term,
                matched_field: c.field,
                matched_by: 'name_or_alias',
              };
            }
          }
        }
      }
    }
    return { matched: false };
  }

  function evaluateZillowEligibility(payload, prohibitedProfiles) {
    const raw = (payload && payload.source_raw_payload && typeof payload.source_raw_payload === 'object')
      ? payload.source_raw_payload
      : {};
    const srcStatus = String(
      (payload && (payload.source_status || payload.statusType || payload.statusText)) ||
      raw.homeStatus ||
      ''
    ).trim();
    const upperStatus = srcStatus.toUpperCase();

    const strictClosedPattern = /\b(SOLD|RECENTLY_SOLD|PENDING|CONTINGENT|FORECLOSURE|AUCTION|OFF_MARKET|PRE_FORECLOSURE|RECENTLY\s+SOLD)\b/i;
    const forSalePattern = /\b(FOR_SALE|FOR\s+SALE|HOUSE\s+FOR\s+SALE|HOME\s+FOR\s+SALE|CONDO\s+FOR\s+SALE)\b/i;
    const isExplicitRental = /\b(FOR_RENT|FOR\s+RENT|RENTAL)\b/i.test(upperStatus) || raw.isForRent === true;
    const hasSaleSignal = forSalePattern.test(srcStatus) || raw.isForSale === true;
    const hasRentSignal = Boolean(
      isExplicitRental ||
      payload?.is_dual_listed === true ||
      raw.isDualListed === true ||
      (payload?.monthly_rent && Number(payload.monthly_rent) > 0 && Number(payload.monthly_rent) < 25000) ||
      (raw.rentZestimate && Number(raw.rentZestimate) > 0)
    );
    const isStrictlyClosed = !isExplicitRental && strictClosedPattern.test(srcStatus);
    const isDualListed = Boolean(
      !isStrictlyClosed &&
      ((hasSaleSignal && hasRentSignal) || payload?.is_dual_listed === true || raw.isDualListed === true)
    );
    // Do NOT skip dual-listed FOR_SALE properties — stage with dual_listed_verify_rent for publish-time live rent check
    const isNonRental = isStrictlyClosed || (hasSaleSignal && !isDualListed && !isExplicitRental);

    const prohibitedMatch = matchProhibitedProfileClient(payload, prohibitedProfiles || []);

    let photos = [];
    try {
      const rawImgs = payload && payload.original_image_urls;
      const parsed = typeof rawImgs === 'string' ? JSON.parse(rawImgs) : rawImgs;
      if (Array.isArray(parsed)) {
        photos = parsed.map(x => typeof x === 'string' ? x : (x && x.url)).filter(u => typeof u === 'string' && u.startsWith('http'));
      }
    } catch (_) {}

    const warnings = [];
    if (isDualListed) warnings.push('Dual-listed (verify live For-Rent price at publish)');
    if (photos.length === 0) warnings.push('No photos found');
    else if (photos.length < 4) warnings.push(`Only ${photos.length} photo${photos.length === 1 ? '' : 's'}`);
    if (!payload || !payload.description) warnings.push('Missing description');
    if (payload && (!payload.monthly_rent || Number(payload.monthly_rent) <= 0)) warnings.push('Missing monthly rent');

    let blockedReason = null;
    if (isNonRental) {
      blockedReason = `Non-rental listing (${srcStatus || 'For Sale'})`;
    } else if (prohibitedMatch.matched) {
      blockedReason = `Prohibited profile: ${prohibitedMatch.canonical_name || prohibitedMatch.matched_term}`;
    }

    const rentalEligibilityStatus = isDualListed
      ? 'dual_listed_verify_rent'
      : isNonRental
        ? (isStrictlyClosed ? 'off_market' : 'sale_only')
        : 'rental_only';

    return {
      eligible: !blockedReason,
      blockedReason,
      isNonRental,
      isDualListed,
      rentalEligibilityStatus,
      statusCode: srcStatus || null,
      prohibitedMatch,
      photoCount: photos.length,
      lowPhotoCount: photos.length < 4,
      warnings,
    };
  }

  function isZillowFavoritesPage(url, doc) {
    if (!url || !/zillow\.com/i.test(url)) return false;
    if (/\/homedetails\/|(\d+)_zpid/i.test(url)) return false;
    if (/zillow\.com\/myzillow\/(?:favorites|saved-?homes|lists|saved)\b/i.test(url)) {
      return true;
    }
    if (/zillow\.com\/(?:favorites|saved-?homes)\b/i.test(url)) {
      return true;
    }
    if (doc && typeof doc.querySelector === 'function') {
      if (doc.querySelector('[data-testid*="saved-home"], [data-test*="saved-home"], [data-testid*="favorites"], [class*="SavedHomeCard"], [class*="saved-homes"]')) {
        return true;
      }
    }
    return false;
  }

  function isZillowSearchUrl(url, doc) {
    if (!url || !/zillow\.com/i.test(url)) return false;
    if (/\/homedetails\/|(\d+)_zpid/i.test(url)) return false;
    if (isZillowFavoritesPage(url, doc)) return true;
    if (/zillow\.com\/(homes|for_rent|rentals|houses|apartments|condos|townhomes|myzillow\/savedhomes|search)\b/i.test(url)) {
      return true;
    }
    if (/zillow\.com\/[^/?#]+(?:-[a-z]{2}(?:-\d{5})?)?\/(?:rentals|apartments|houses|homes|for_rent)\b/i.test(url)) {
      return true;
    }
    if (doc && typeof doc.querySelector === 'function') {
      if (doc.querySelector('#search-page-list-container, [data-testid="search-page-list-container"], article[data-test="property-card"], article[data-testid="property-card"], div[data-testid="property-card"]')) {
        return true;
      }
    }
    return false;
  }

  // ── Registry + Multi-pattern URL Detection ────────────────────
  const EXTRACTORS = [
    {
      id: 'zillow',
      match: /zillow\.com\/(homedetails|homes|b|community|apartments)\/.*_zpid/i,
      fn: extractZillow
    },
    {
      id: 'zillow',
      match: /zillow\.com\/.*_zpid(\/|\?|$)/i,
      fn: extractZillow
    },
    {
      id: 'zillow',
      match: /zillow\.com\/(homedetails|b|community)\//i,
      fn: extractZillow
    },
    {
      id: 'zillow',
      match: /zillow\.com\/apartments\/[^/]+\/[^/]+\/[a-z0-9]+/i,
      fn: extractZillow
    },
    {
      id: 'realtor',
      match: /realtor\.com\/realestateandhomes-detail/i,
      fn: extractRealtor
    },
    {
      id: 'apartments',
      match: /apartments\.com\/[^/]+\/[^/]+/i,
      fn: extractApartments
    },
    {
      id: 'redfin',
      match: /redfin\.com\/[^/]+\/[^/]+\/[^/]+\/[^/]+/i,
      fn: extractRedfin
    },
    {
      id: 'opendoor',
      match: /opendoor\.com\/(homes|properties|listings)\/[^/]+/i,
      fn: extractOpendoor
    },
    {
      id: 'opendoor',
      match: /opendoor\.com\/[^/]+\/[^/]+/i,
      fn: extractOpendoor
    },
    {
      id: 'progress_residential',
      match: /rentprogress\.com\/(houses-for-rent|homes|properties|rental-homes)\/[^/]+/i,
      fn: extractProgressResidential
    },
    {
      id: 'progress_residential',
      match: /rentprogress\.com\/[^/]+\/[^/]+/i,
      fn: extractProgressResidential
    },
    {
      id: 'cj_real_estate',
      match: /cjproperties\.org\/(listings|rentals|properties|homes)\/[^/]+/i,
      fn: extractCJRealEstate
    },
    {
      id: 'cj_real_estate',
      match: /(cjrealestate\.com|cjproperties\.org|appfolio\.com)\/[^/]+/i,
      fn: extractCJRealEstate
    },
    {
      id: 'invitation_homes',
      match: /invitationhomes\.com\/(?:property|homes-for-rent|houses-for-rent)\/[^/?#]+/i,
      fn: extractInvitationHomes
    },
  ];

  function detect(url) {
    if (!url) return null;
    for (const e of EXTRACTORS) {
      if (e.match.test(url)) return e;
    }
    // General fallback for Zillow domain if detail modal or zpid is present
    if (/zillow\.com/i.test(url)) {
      if (url.includes('_zpid') || url.includes('/b/') || url.includes('/homedetails/')) {
        return { id: 'zillow', match: /zillow\.com/i, fn: extractZillow };
      }
    }
    if (/opendoor\.com/i.test(url)) {
      return { id: 'opendoor', match: /opendoor\.com/i, fn: extractOpendoor };
    }
    if (/rentprogress\.com/i.test(url)) {
      return { id: 'progress_residential', match: /rentprogress\.com/i, fn: extractProgressResidential };
    }
    if (/cjproperties\.org|cjrealestate\.com|appfolio\.com/i.test(url)) {
      return { id: 'cj_real_estate', match: /cjproperties|cjrealestate|appfolio/i, fn: extractCJRealEstate };
    }
    if (/invitationhomes\.com\/(?:property|homes-for-rent|houses-for-rent)\/[^/?#]+/i.test(url)) {
      return { id: 'invitation_homes', match: /invitationhomes/i, fn: extractInvitationHomes };
    }
    return null;
  }

  function extract(url, doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d) return null;
    const e = detect(url);
    if (!e) {
      // Fallback: Check if Zillow detail modal is in DOM
      if (/zillow\.com/i.test(url) && d.querySelector && d.querySelector('[data-test="detail-modal"], [data-testid="search-detail-panel"], #search-detail-root, .layout-detail, [data-testid="hdp-top-bar"]')) {
        return extractZillow(d, url);
      }
      return null;
    }
    try {
      const res = e.fn(d, url);
      if (res && res.address) return res;
      // Secondary fallback to JSON-LD
      const ldRes = extractFromJsonLd(d, url, e.id);
      return ldRes || res;
    } catch (_) {
      try {
        return extractFromJsonLd(d, url, e.id);
      } catch (_) {
        return null;
      }
    }
  }

  const api = {
    detect,
    extract,
    extractZillow,
    extractZillowNextData,
    extractZillowFromDom,
    extractZillowSearchCache,
    extractZillowFavoritesData,
    parseZillowFavoritesCount,
    extractZillowCardRefs,
    extractZillowFromHtml,
    parseNextDataFromHtml,
    normalizeZillowGraphqlProperty,
    hydrateZillowCardPayload,
    matchProhibitedProfileClient,
    evaluateZillowEligibility,
    isZillowFavoritesPage,
    isZillowSearchUrl,
    isZillowBotBlockedHtml,
    extractRealtor,
    extractApartments,
    extractRedfin,
    extractOpendoor,
    extractOpendoorDom,
    extractProgressResidential,
    extractProgressResidentialDom,
    extractCJRealEstate,
    extractInvitationHomes,
    extractFromJsonLd,
    extractZillowUnitOptions,
    mergeZillowFloorPlanFragments,
    mergeZillowUnitOptions,
    EXTRACTORS
  };

  global.CP_Extractors = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
