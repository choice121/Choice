import { assertEquals, assert } from 'https://deno.land/std@0.220.0/assert/mod.ts';
import {
  categorizeNearbyPlace,
  haversineMeters,
  normalizeNearbyPlaces,
} from '../location-intelligence.ts';

Deno.test('categorizeNearbyPlace maps supported location groups and ignores unrelated categories', () => {
  assertEquals(categorizeNearbyPlace(['education.school']), 'school');
  assertEquals(categorizeNearbyPlace(['leisure.park']), 'park');
  assertEquals(categorizeNearbyPlace(['commercial.supermarket']), 'shopping');
  assertEquals(categorizeNearbyPlace(['healthcare.hospital']), 'healthcare');
  assertEquals(categorizeNearbyPlace(['healthcare.clinic_or_praxis']), 'healthcare');
  assertEquals(categorizeNearbyPlace(['healthcare']), 'healthcare');
  assertEquals(categorizeNearbyPlace(['public_transport']), 'transit');
  assertEquals(categorizeNearbyPlace(['commercial.restaurant']), null);
});

Deno.test('haversineMeters returns a plausible great-circle distance', () => {
  assert(Math.abs(haversineMeters(0, 0, 0, 1) - 111_195) < 5);
});

Deno.test('normalizeNearbyPlaces filters distant records and sorts nearest place results', () => {
  const places = normalizeNearbyPlaces([
    {
      properties: { place_id: 'school-1', name: 'Nearby School', categories: ['education.school'] },
      geometry: { coordinates: [0.001, 0] },
    },
    {
      properties: { place_id: 'park-1', name: 'Nearby Park', categories: ['leisure.park'] },
      geometry: { coordinates: [0.002, 0] },
    },
    {
      properties: { place_id: 'far-1', name: 'Far Park', categories: ['leisure.park'] },
      geometry: { coordinates: [0.1, 0] },
    },
  ], 0, 0);

  assertEquals(places.map((place) => place.name), ['Nearby School', 'Nearby Park']);
  assert(places[0].distance_m < places[1].distance_m);
});

Deno.test('normalizeNearbyPlaces deduplicates repeated transit street names and same-campus schools', () => {
  const places = normalizeNearbyPlaces([
    { properties: { place_id: 't1', name: 'The Plaza', categories: ['public_transport'] }, geometry: { coordinates: [0.002, 0] } },
    { properties: { place_id: 't2', name: 'The Plaza', categories: ['public_transport'] }, geometry: { coordinates: [0.004, 0] } },
    { properties: { place_id: 't3', name: 'Eastway Dr', categories: ['public_transport'] }, geometry: { coordinates: [0.006, 0] } },
    { properties: { place_id: 's1', name: 'Newell Elementary School', categories: ['education.school'] }, geometry: { coordinates: [0.003, 0] } },
    { properties: { place_id: 's2', name: 'Newell Elementary School', categories: ['education.school'] }, geometry: { coordinates: [0.005, 0] } },
  ], 0, 0);

  assertEquals(places.map((p) => p.name), ['The Plaza', 'Newell Elementary School', 'Eastway Dr']);
});
