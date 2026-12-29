// Pages Function: /property (after Cloudflare strips .html -> /property)
import { handleLegacyPropertyGet } from './_lib/property-redirect.js';

export async function onRequestGet(context) {
  return handleLegacyPropertyGet(context);
}
