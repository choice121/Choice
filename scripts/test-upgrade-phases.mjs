import assert from 'node:assert/strict';
import {
  sanitizeHoaFeeFrequency,
  cleanMisclassifiedExteriorFeatures,
  extractMaintenanceProfile,
  sanitizeMaintenanceProfileForClient,
} from '../supabase/functions/_shared/maintenance-profile.ts';
import {
  CLIENT_SAFE_PROPERTY_SELECT,
  projectClientSafeProperty,
  detectLeakedInternalStrings,
} from '../supabase/functions/_shared/batch-publishing.ts';
import {
  toGeoCell,
  recalculatePlaceDistances,
  normalizeApifyGooglePlaces,
  mergeApifyAndGeoapifyPlaces,
  deduplicateNearbyPlaces,
  normalizeNearbyPlaces,
} from '../supabase/functions/_shared/location-intelligence.ts';
import {
  applyMaintenanceScheduleFallback,
  buildLeaseRenderContext,
} from '../supabase/functions/_shared/lease-context.ts';
import {
  normalizeAndValidatePricingConfig,
  calculatePropertyRent,
} from '../supabase/functions/_shared/pricing-engine.ts';
import {
  extractFeaturesFromNarrative,
  extractMoveInSpecialFromNarrative,
} from '../supabase/functions/_shared/pipeline-record.ts';

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`PASS: ${name}`);
    });
}

await test('HOA frequency sanitizer rejects Apify dollar corruption ($1,773)', () => {
  assert.equal(sanitizeHoaFeeFrequency('$1,773'), null);
  assert.equal(sanitizeHoaFeeFrequency('$450/mo'), null);
  assert.equal(sanitizeHoaFeeFrequency('1200'), null);
  assert.equal(sanitizeHoaFeeFrequency('Monthly'), 'monthly');
  assert.equal(sanitizeHoaFeeFrequency('Annually'), 'annually');
  assert.equal(sanitizeHoaFeeFrequency('Quarterly'), 'quarterly');
});

await test('Exterior vs interior cleaner routes Double Sink Vanity / Island Kitchen / Fresh Paint cleanly', () => {
  const res = cleanMisclassifiedExteriorFeatures(
    ['Brick', 'Double Sink Vanity', 'Island Kitchen', 'Fresh Paint', 'Covered Patio'],
    ['Walk-in Closet'],
  );
  assert.deepEqual(res.exterior, ['Brick', 'Covered Patio']);
  assert.ok(res.interior.includes('Double Sink Vanity'));
  assert.ok(res.interior.includes('Island Kitchen'));
  assert.ok(res.interior.includes('Fresh Paint'));
  assert.ok(res.interior.includes('Walk-in Closet'));
  assert.equal(res.moved.length, 3);
});

await test('extractMaintenanceProfile extracts HVAC, water heater, lawn, RBP, and lossless raw sentences', () => {
  const { profile, facts_raw } = extractMaintenanceProfile({
    heating_type: 'Forced air gas furnace',
    cooling_type: 'Central air',
    appliances: ['Refrigerator', 'Washer / Dryer hookups only'],
    original_description:
      'Beautiful 3 bed home with central air and gas furnace. Features a tankless gas water heater, smoke detectors, and smart thermostat. ' +
      'Mandatory Resident Benefits Package ($39/month) includes HVAC air filter delivery monthly and pest control. ' +
      'Tenant is responsible for lawn care and mowing. Application Fee: $50.',
    utility_details: { water_source: 'Public', sewer: 'Public Sewer' },
    structural_details: { roof: 'Architectural Shingle', lot_features: ['Underground Sprinkler System'] },
  });

  assert.equal(profile.systems.hvac_heating?.value, 'Forced air gas furnace');
  assert.equal(profile.systems.hvac_filter_responsibility?.party, 'program');
  assert.equal(profile.systems.hvac_filter_responsibility?.frequency, 'monthly');
  assert.match(profile.systems.water_heater?.value || '', /tankless/i);
  assert.equal(profile.upkeep_responsibilities.lawn_care?.party, 'tenant');
  assert.equal(profile.recurring_programs.resident_benefits_package_fee, 39);
  assert.ok(profile.recurring_programs.rbp_includes.includes('HVAC air filter delivery'));
  assert.ok(profile.upkeep_responsibilities.appliance_repair.included_appliances.includes('Refrigerator'));
  assert.ok(profile.upkeep_responsibilities.appliance_repair.tenant_supplied.some((s) => /hookup/i.test(s)));
  assert.ok(facts_raw.length >= 4);
});

await test('sanitizeMaintenanceProfileForClient strips internal verification_summary, source keys & third-party PM quotes', () => {
  const sanitized = sanitizeMaintenanceProfileForClient({
    version: 'v1',
    systems: {
      hvac_heating: { value: 'Central', source: 'structured', status: 'extracted', quote: 'Contact Invitation Homes for repair' },
      hvac_cooling: { value: 'Central AC', source: 'description', status: 'extracted' },
    },
    exterior_envelope: {
      sprinklers_irrigation: { value: 'Inground', source: 'resoFacts', status: 'extracted' },
    },
    recurring_programs: {
      notes: ['Apply on Zillow today', 'Quarterly filter delivery included'],
    },
    verification_summary: { verified_fields: 1, ready_to_publish: true },
  });
  assert.equal(sanitized.verification_summary, undefined);
  assert.equal(sanitized.systems.hvac_heating.quote, undefined);
  assert.equal(sanitized.systems.hvac_heating.source, undefined);
  assert.equal(sanitized.systems.hvac_cooling.source, undefined);
  assert.equal(sanitized.exterior_envelope.sprinklers_irrigation.source, undefined);
  assert.deepEqual(sanitized.recurring_programs.notes, ['Quarterly filter delivery included']);
});

await test('Public/Private projection parity & zero internal string/source leaks', () => {
  assert.ok(CLIENT_SAFE_PROPERTY_SELECT.includes('maintenance_profile'));
  assert.ok(CLIENT_SAFE_PROPERTY_SELECT.includes('maintenance_facts_raw'));
  assert.ok(CLIENT_SAFE_PROPERTY_SELECT.includes('public_context'));

  const taintedProjected = projectClientSafeProperty(
    {
      id: 'prop-tainted',
      status: 'private_placement',
      title: '123 Main St, Yukon, OK 73099',
      description: 'Private placement clean listing on https://www.zillow.com/foo',
    },
    null,
    [],
  );
  const taintedAudit = detectLeakedInternalStrings(taintedProjected);
  assert.equal(taintedAudit.clean, false);
  assert.ok(taintedAudit.leaks.includes('private_placement_label_exposed'));
  assert.ok(taintedAudit.leaks.includes('external_portal_url_in_description'));

  const extracted = extractMaintenanceProfile({
    heating_type: 'Forced air gas',
    cooling_type: 'Central AC',
    original_description: 'Tankless water heater and tenant handles lawn care. Application Fee: $50.',
    structural_details: { lot_features: ['Automatic Sprinkler'] },
  });

  const projected = projectClientSafeProperty(
    {
      id: 'prop-123',
      status: 'private_placement',
      title: '123 Main St, Yukon, OK 73099',
      description: 'Clean home with attached garage. Application Fee: $50.',
      monthly_rent: 1850,
      agent_name: 'Secret Broker',
      original_monthly_rent: 1750,
      source_url: 'https://www.zillow.com/homedetails/123',
      maintenance_profile: extracted.profile,
      maintenance_facts_raw: extracted.facts_raw,
      structural_details: { roof: 'Shingle', tax_value: 220000 },
    },
    null,
    [{ id: 'ph-1', url: 'https://ik.imagekit.io/cp/1.jpg', display_order: 1 }],
  );

  assert.equal(projected.agent_name, undefined);
  assert.equal(projected.original_monthly_rent, undefined);
  assert.equal(projected.source_url, undefined);
  assert.equal(projected.maintenance_profile.verification_summary, undefined);
  assert.equal(projected.maintenance_profile.systems.hvac_heating.source, undefined);
  assert.ok(Array.isArray(projected.maintenance_facts_raw) && projected.maintenance_facts_raw.length > 0);
  assert.equal(projected.maintenance_facts_raw[0].source, undefined);
  assert.ok(projected.maintenance_facts_raw[0].origin);
  assert.equal(projected.structural_details.tax_value, undefined);
  assert.equal(projected.structural_details.roof, 'Shingle');

  const leak = detectLeakedInternalStrings(projected);
  assert.equal(leak.clean, true, `Unexpected leaks: ${JSON.stringify(leak)}`);
});

await test('Location intelligence geo_cell & strict 4-category Google Maps Places mapping + Park merge', () => {
  const cell = toGeoCell(35.4676, -97.5164);
  assert.match(cell, /^-?\d+:-?\d+$/);

  const apifyPlaces = normalizeApifyGooglePlaces(
    [
      { title: 'Whole Foods Market', categoryName: 'Grocery store', location: { lat: 35.47, lng: -97.52 }, totalScore: 4.6, reviewsCount: 820, openingHours: [{ day: 'Monday', hours: '8 AM to 9 PM' }] },
      { title: 'MERCY Hospital', categories: ['Hospital', 'Emergency room'], location: { lat: 35.48, lng: -97.53 }, totalScore: 4.4, reviewsCount: 1500 },
      { title: 'Yukon High School', categoryName: 'High school', location: { lat: 35.49, lng: -97.54 }, totalScore: 4.5, reviewsCount: 95 },
      { title: 'EMBARK Stop', categoryName: 'Bus stop', location: { lat: 35.468, lng: -97.517 }, totalScore: 4.0, reviewsCount: 12 },
      { title: 'Sunset Leasing Office', categoryName: 'Apartment complex', location: { lat: 35.469, lng: -97.518 }, totalScore: 2.1, reviewsCount: 300 },
    ],
    35.4676,
    -97.5164,
  );
  const categories = apifyPlaces.map((p) => p.category);
  assert.ok(categories.includes('shopping'));
  assert.ok(categories.includes('healthcare'));
  assert.ok(categories.includes('school'));
  assert.ok(categories.includes('transit'));
  assert.ok(!apifyPlaces.some((p) => /Leasing Office/i.test(p.name)));

  const merged = mergeApifyAndGeoapifyPlaces(apifyPlaces, [
    { id: 'park-1', name: 'Chisholm Trail Park', category: 'park', distance_m: 450, lat: 35.471, lng: -97.519, address: null },
  ]);
  assert.ok(merged.some((p) => p.category === 'park'));
  assert.equal(merged.find((p) => p.category === 'shopping')?.rating, 4.6);

  const recalc = recalculatePlaceDistances(merged, 35.4676, -97.5164);
  assert.ok(recalc.every((p) => Number.isFinite(p.distance_m)));
});

await test('lease-context.ts renders escaped HTML maintenance schedule and all 9 home-system clauses', () => {
  const ctx = buildLeaseRenderContext({
    first_name: 'Jane',
    last_name: 'Doe',
    monthly_rent: 1800,
    security_deposit: 1800,
    lease_state_code: 'OK',
    linked_property: {
      hoa_fee: 45,
      hoa_fee_frequency: 'monthly',
      maintenance_profile: {
        systems: {
          hvac_heating: { value: 'Gas furnace', status: 'operator_verified' },
          hvac_cooling: { value: 'Central AC', status: 'operator_verified' },
          hvac_filter_responsibility: { party: 'program', frequency: 'monthly', notes: 'Delivered via RBP' },
          water_heater: { value: 'Tankless <script>alert(1)</script>', status: 'extracted' },
          water_supply: 'Public',
          sewer_type: 'Public Sewer',
        },
        upkeep_responsibilities: {
          lawn_care: { party: 'tenant', notes: 'Mow front & back <img onerror=x>' },
          pest_control: { party: 'landlord', notes: 'Quarterly exterior spray' },
          appliance_repair: { party: 'landlord', included_appliances: ['Range', 'Dishwasher'], tenant_supplied: ['Washer/Dryer'] },
        },
        recurring_programs: {
          resident_benefits_package_fee: 39,
          rbp_includes: ['HVAC filters'],
          hoa_maintenance_coverage: ['Common area lawn'],
        },
        condition_and_safety: {
          safety_features: ['Smoke detectors', 'CO detectors'],
        },
      },
    },
  });

  assert.ok(!String(ctx.maintenance_schedule_html).includes('<script>'));
  assert.ok(!String(ctx.maintenance_schedule_html).includes('<img onerror'));
  assert.match(String(ctx.maintenance_schedule_html), /&lt;img onerror=x&gt;/);
  assert.match(String(ctx.hvac_filter_clause), /monthly/i);
  assert.match(String(ctx.appliances_inventory_text), /Range, Dishwasher/);
  assert.match(String(ctx.yard_snow_pest_clause), /Lawn & Yard Care: Tenant/);
  assert.match(String(ctx.hoa_maintenance_clause), /\$45\.00/);
  assert.match(String(ctx.rbp_program_clause), /\$39\.00\/month/);
  assert.match(String(ctx.safety_features_note), /Smoke detectors/);
  assert.equal(ctx.has_maintenance_details, true);

  const tpl = '1. PREMISES\n\n    Sample body.\n\n    LANDLORD SIGNATURE:\n    ________________\n';
  const injected = applyMaintenanceScheduleFallback(tpl, tpl, ctx);
  assert.match(injected, /HOME SYSTEMS, APPLIANCES & MAINTENANCE SCHEDULE/);
  assert.ok(injected.indexOf('HOME SYSTEMS, APPLIANCES & MAINTENANCE SCHEDULE') < injected.indexOf('LANDLORD SIGNATURE:'));

  // Never duplicate when template already embeds a placeholder
  const tplWithPlaceholder = '1. PREMISES\n\n{{maintenance_schedule_text}}\n\n    LANDLORD SIGNATURE:\n';
  assert.equal(applyMaintenanceScheduleFallback('already', tplWithPlaceholder, ctx), 'already');

  // Never alter untouched legacy properties without maintenance details
  const legacyCtx = buildLeaseRenderContext({ first_name: 'Legacy', monthly_rent: 1200 });
  assert.equal(legacyCtx.has_maintenance_details, false);
  assert.equal(applyMaintenanceScheduleFallback(tpl, tpl, legacyCtx), tpl);
});

await test('pricing-engine enforces original_monthly_rent anchor & bounded [target_min, target_max]', async () => {
  const cfg = normalizeAndValidatePricingConfig({
    method: 'proportional_range',
    source_min: 1500,
    source_max: 2500,
    target_min: 1200,
    target_max: 1800,
  });
  assert.equal(cfg.ok, true);
  const res = await calculatePropertyRent({ id: 'p1', original_monthly_rent: 2000, monthly_rent: 2000 }, cfg.normalized);
  assert.equal(res.pricing_status, 'calculated');
  assert.equal(res.calculated_rent, 1500);
});


await test('Charlotte v42 real-world description & exterior cleanup regressions', () => {
  // 1. Exterior cleanup moves Bathtub / Laundry Room / Lvp Flooring / Walk-In Closets & drops Pets Allowed / 24hr Maintenance / Single Family Home
  const cleaned = cleanMisclassifiedExteriorFeatures(
    ['Bathtub', 'Laundry Room', 'Lvp Flooring', 'Pets Allowed', 'Walk-In Closets', '24 Hour Emergency Maintenance', 'Near Shopping And Dining', 'Recently Renovated', 'Single Family Home', 'Stone', 'Vinyl'],
    ['Ceiling Fan(s)'],
  );
  assert.deepEqual(cleaned.exterior, ['Stone', 'Vinyl']);
  assert.ok(cleaned.interior.includes('Bathtub'));
  assert.ok(cleaned.interior.includes('Laundry Room'));
  assert.ok(cleaned.interior.includes('Lvp Flooring'));
  assert.ok(cleaned.interior.includes('Walk-In Closets'));
  assert.ok(!cleaned.interior.some((x) => /pets|24 hour|near shopping|recently renovated|single family/i.test(x)));

  // 2. Single-sentence parenthesized RBP ($49.95/mo)
  const rbp1 = extractMaintenanceProfile({
    original_description: 'With stainless steel appliances and a "rocking chair" porch! Resident benefits package will be added to lease (smart lock, air filters, renter\'s insurance, credit boost, ID theft, contactless move-in and much more) for $49.95/mo.',
  }).profile;
  assert.equal(rbp1.recurring_programs.resident_benefits_package_fee, 49.95);
  assert.ok(rbp1.recurring_programs.rbp_includes.includes('Smart lock'));
  assert.ok(rbp1.recurring_programs.rbp_includes.includes('Identity theft protection'));
  assert.ok(rbp1.recurring_programs.rbp_includes.includes('Contactless move-in'));
  assert.ok(rbp1.recurring_programs.rbp_includes.includes('Credit building'));

  // 3. Two-sentence RBP ($40/mo & $35/mo)
  const rbp2 = extractMaintenanceProfile({
    original_description: 'That\'s why we provide a Resident Benefits Package (RBP) to address common headaches for our residents. Our program handles pest control, air filter changes, utility set up, credit building and more at a rate of $40/month, added to every property as a required program.',
  }).profile;
  assert.equal(rbp2.recurring_programs.resident_benefits_package_fee, 40);
  assert.ok(rbp2.recurring_programs.rbp_includes.includes('Pest control'));
  assert.ok(rbp2.recurring_programs.rbp_includes.includes('HVAC air filter delivery'));

  const rbp3 = extractMaintenanceProfile({
    original_description: 'That\'s why we provide a Resident Benefits Package (RBP) for residents. The Total Monthly Price of $1775 includes rent, plus pest control, air filters, resident rewards, ID protection, utility setup assistance, credit building, and more at a rate of $35.00/month, plus renters insurance of $15/month.',
  }).profile;
  assert.equal(rbp3.recurring_programs.resident_benefits_package_fee, 35);
  assert.ok(rbp3.recurring_programs.rbp_includes.includes('Resident rewards'));

  // 4. Internet service package ($67), technology fee ($20), and tenant-required lawn care
  const darwin = extractMaintenanceProfile({
    original_description: 'This Home comes with Darwin\'s Internet Service Package, for an additional fee of $67, which includes high-speed internet service at a discounted rate. Technology Fee: $20/Month. In addition lawn care is required.',
  }).profile;
  assert.equal(darwin.recurring_programs.internet_service_fee_monthly, 67);
  assert.equal(darwin.recurring_programs.technology_fee_monthly, 20);
  assert.equal(darwin.upkeep_responsibilities.lawn_care?.party, 'tenant');

  // 5. Dishwasher must NOT suppress Washer; Porch detected; move_in_special extracted
  const feat = extractFeaturesFromNarrative('Includes dishwasher, washer, refrigerator, and a cozy rocking chair porch.');
  assert.ok(feat.appliances.includes('Dishwasher'));
  assert.ok(feat.appliances.includes('Washer'));
  assert.ok(feat.amenities.includes('Porch'));

  const mis = extractMoveInSpecialFromNarrative('LEASING SPECIAL!! $500 OFF 1ST MONTH\'S FULL RENT!! With a signed lease and move-in by 1/15!');
  assert.ok(mis && /\$500 off 1st month/i.test(mis));
});


await test('location-intelligence deduplicates repeated transit streets and same-campus schools cleanly', () => {
  const deduped = normalizeNearbyPlaces([
    { properties: { place_id: 't1', name: 'The Plaza', categories: ['public_transport'] }, geometry: { coordinates: [0.002, 0] } },
    { properties: { place_id: 't2', name: 'The Plaza', categories: ['public_transport'] }, geometry: { coordinates: [0.004, 0] } },
    { properties: { place_id: 't3', name: 'Eastway Dr', categories: ['public_transport'] }, geometry: { coordinates: [0.006, 0] } },
    { properties: { place_id: 's1', name: 'Newell Elementary School', categories: ['education.school'] }, geometry: { coordinates: [0.003, 0] } },
    { properties: { place_id: 's2', name: 'Newell Elementary School', categories: ['education.school'] }, geometry: { coordinates: [0.005, 0] } },
    { properties: { place_id: 'g1', name: 'Food Lion', categories: ['commercial.supermarket'] }, geometry: { coordinates: [0.007, 0] } },
    { properties: { place_id: 'g2', name: 'Food Lion', categories: ['commercial.supermarket'] }, geometry: { coordinates: [0.0075, 0] } },
    { properties: { place_id: 'g3', name: 'Food Lion', categories: ['commercial.supermarket'] }, geometry: { coordinates: [0.025, 0] } },
  ], 0, 0);
  assert.deepEqual(
    deduped.map((x) => `${x.category}:${x.name}`),
    ['transit:The Plaza', 'school:Newell Elementary School', 'transit:Eastway Dr', 'shopping:Food Lion', 'shopping:Food Lion'],
  );
  assert.equal(typeof deduplicateNearbyPlaces, 'function');
});

await test('v42.1: fragmented Zillow floor-plan merging combines named price + size fragments without dropping v42 fields', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const cpExt = req('../src/extractors/shared-extractors.js');
  const merged = cpExt.mergeZillowUnitOptions(
    [
      { source_kind: 'floor_plan', unit_number: null, floor_plan_name: 'Oakwood', bedrooms: 2, bathrooms: 2, half_bathrooms: null, square_footage: null, monthly_rent: null, starting_rent: 1550, rent_display: '$1,550', source_order: 0 },
      { source_kind: 'floor_plan', unit_number: null, floor_plan_name: null, bedrooms: 2, bathrooms: 2, half_bathrooms: null, square_footage: 1050, monthly_rent: null, starting_rent: null, rent_display: null, source_order: 1 },
      { source_kind: 'floor_plan', unit_number: null, floor_plan_name: null, bedrooms: 2, bathrooms: 2, half_bathrooms: null, square_footage: null, monthly_rent: null, starting_rent: null, rent_display: null, source_order: 2 },
    ]
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].floor_plan_name, 'Oakwood');
  assert.equal(merged[0].starting_rent, 1550);
  assert.equal(merged[0].square_footage, 1050);

  const syntheticDoc = {
    querySelectorAll: () => [],
    getElementById: () => ({
      textContent: JSON.stringify({
        props: {
          pageProps: {
            componentProps: {
              gdpClientCache: JSON.stringify({
                k: {
                  property: {
                    zpid: 999001,
                    streetAddress: '100 Oak St',
                    city: 'Yukon',
                    state: 'OK',
                    zipcode: '73099',
                    price: 1550,
                    bedrooms: 2,
                    bathrooms: 2,
                    description: 'Spacious unit with central air. Application Fee: $50.',
                    hoa: { fee: 45, feeFrequency: '$1,773' },
                    isDualListed: true,
                    floorPlans: [
                      { name: 'Oakwood', url: 'https://cdn.example.com/oakwood.png', bedrooms: 2, bathrooms: 2, price: 1550 },
                      { bedrooms: 2, bathrooms: 2, sqft: 1050 },
                    ],
                  },
                },
              }),
            },
          },
        },
      }),
    }),
  };
  const extracted = cpExt.extractZillowNextData(syntheticDoc, 'https://www.zillow.com/homedetails/999001_zpid/');
  assert.ok(extracted);
  assert.equal(extracted.is_dual_listed, true);
  assert.equal(extracted.hoa_fee_frequency, null);
  assert.ok(Array.isArray(extracted.floor_plans) && extracted.floor_plans.length === 1);
  assert.equal(extracted.floor_plans[0].name, 'Oakwood');
  assert.equal(extracted.floor_plans[0].url, 'https://cdn.example.com/oakwood.png');
  assert.equal(extracted.floor_plans[0].sqft, 1050);
  assert.equal(extracted.floor_plans[0].price, 1550);
  assert.ok(extracted.utility_details && extracted.utility_details.utility_matrix);
});

await test('v42.2: lease-context strips internal scraped keys and exposes safe unit, parking, and approved credit fields', () => {
  const ctx = buildLeaseRenderContext({
    first_name: 'Alex',
    last_name: 'Rivera',
    monthly_rent: 1900,
    security_deposit: 1900,
    floor_plan_name: 'Oakwood',
    approved_move_in_special: '$500 off first full month',
    linked_property: {
      unit_number: '204B',
      garage_spaces: 2,
      ev_charging: true,
      original_monthly_rent: 1750,
      source_url: 'https://www.zillow.com/homedetails/123_zpid/',
      source_raw_payload: { secret: true },
      agent_name: 'External Broker',
      broker_name: 'External Brokerage',
      price_history: [{ price: 1700 }],
      tax_history: [{ value: 210000 }],
      field_provenance: { source: 'zillow' },
      verification_summary: { ready: true },
    },
  });
  assert.equal(ctx.unit_number, '204B');
  assert.equal(ctx.floor_plan_name, 'Oakwood');
  assert.equal(ctx.parking_summary, '2 garage spaces; EV charging available');
  assert.equal(ctx.approved_move_in_credit_note, '$500 off first full month');
  const lp = ctx.app.linked_property;
  assert.equal(lp.original_monthly_rent, undefined);
  assert.equal(lp.source_url, undefined);
  assert.equal(lp.source_raw_payload, undefined);
  assert.equal(lp.agent_name, undefined);
  assert.equal(lp.broker_name, undefined);
  assert.equal(lp.price_history, undefined);
  assert.equal(lp.tax_history, undefined);
  assert.equal(lp.field_provenance, undefined);
  assert.equal(lp.verification_summary, undefined);
  assert.equal(lp.unit_number, '204B');
});

console.log(`\nAll ${passed} upgrade phase verification tests passed!`);
