// Pages Function: /property.html
import { handleLegacyPropertyGet } from './_lib/property-redirect.js';

export async function onRequestGet(context) {
  return handleLegacyPropertyGet(context);
}
