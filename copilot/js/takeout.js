// Choice GV v9 — Zero-Dependency Private Google Takeout Voice Parser (runs 100% in browser)
// Supports .zip (Store + Deflate via native DecompressionStream) AND multi-selected .html files.

const TOPIC_RULES = [
  ['evictions', /\b(evict|eviction|evictions|desalojo|judgment|collections?|landlord debt)\b/i],
  ['credit', /\b(credit|score|bad credit|poor credit|broken lease|bankruptcy|cr[eé]dito)\b/i],
  ['voucher', /\b(voucher|section\s*8|hud|housing authority|subsidy|assistance|programa)\b/i],
  ['pets', /\b(pet|pets|dog|cat|puppy|service animal|esa|perro|gato|mascota)\b/i],
  ['app_fee', /\b(app fee|application fee|apply|applying|how to apply|link to apply|aplicar|aplicaci[oó]n)\b/i],
  ['deposit', /\b(deposit|holding deposit|security deposit|dep[oó]sito|move[- ]?in cost)\b/i],
  ['tour', /\b(tour|showing|walkthrough|view|see the|look at|ver la|visitar|mostrar)\b/i],
  ['available', /\b(still available|available|open|disponible|todav[ií]a)\b/i],
  ['move_in', /\b(move[- ]?in|asap|immediately|right away|soon|next month|february|march|june|mudarme|pronto)\b/i],
  ['budget', /(\$\s?\d{3,4}|\bbudget\b|\bafford\b|\bprice\b|\brent\b|\becon[oó]mico\b|\brenta\b)/i],
  ['beds', /(\b[1-5]\s*(?:bed|br|bd|bedroom|rec[aá]mara|habitaci[oó]n)|\bstudio\b|\bhouse\b|\bapartment\b)/i],
  ['tiktok_social', /\b(tiktok|tik tok|facebook|fb|instagram|ig|video|saw your)\b/i],
  ['income', /\b(income|make|paystub|pay stub|employed|job|w2|1099|ingreso)\b/i],
  ['spanish', /[¿¡ñáéíóúü]|\b(hola|buenos|buenas|busco|apartamento|rec[aá]mara|habitaci[oó]n|renta|cu[aá]nto|gracias|mudarme|econ[oó]mico)\b/i],
  ['thanks_ack', /^(ok(ay)?|thanks?|thank you|thx|got it|sounds good|alright|appreciate it|gracias)[\s!.?]*$/i],
];

export function redactSensitive(text) {
  return String(text || '')
    .replace(/<?https?:\/\/voice\.google\.com\/?\s*>?\s*/gi, '')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL]')
    .replace(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, '[PHONE]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[NUM]')
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, '[NUM]')
    .replace(/(^|\s)\$[a-zA-Z][a-zA-Z0-9_-]{2,24}\b/g, '$1[HANDLE]')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function detectTopics(text) {
  const hits = [];
  for (const [name, re] of TOPIC_RULES) {
    if (re.test(text)) hits.push(name);
  }
  return hits;
}

function isSpanishText(text) {
  return /[¿¡ñáéíóúü]|\b(hola|buenos|buenas|busco|apartamento|rec[aá]mara|habitaci[oó]n|renta|cu[aá]nto|gracias|mudarme|econ[oó]mico)\b/i.test(text);
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser cannot unzip Deflate files — unzip first and select the .html files.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const out = new Response(ds.readable);
  return new Uint8Array(await out.arrayBuffer());
}

// Reads ZIP via Central Directory so streaming Takeout ZIPs (size=0 in local header) work reliably!
async function readZipTextEntries(file, onProgress) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Locate End of Central Directory (0x06054b50) scanning backwards (max 66KB comment)
  const minPos = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('Not a valid ZIP archive (if huge >2GB, unzip and select .html files).');
  const cdCount = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  if (cdOffset === 0xffffffff) {
    throw new Error('ZIP64 archive is too large for browser unzip — unzip it first and select .html files inside Voice/Calls.');
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const wanted = [];
  for (let i = 0; i < cdCount && cdOffset + 46 <= buf.length; i++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOff = view.getUint32(cdOffset + 42, true);
    const name = decoder.decode(buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    const lower = name.toLowerCase();
    if (!lower.endsWith('.html') && !lower.endsWith('.htm')) continue;
    // Focus specifically on Google Voice Text threads (skip voicemail/call logs if clearly labeled)
    if (lower.includes('/calls/') && / - (voicemail|missed|received|placed) - /i.test(name)) continue;
    wanted.push({ name, method, compSize, localOff });
  }

  const entries = [];
  for (let idx = 0; idx < wanted.length; idx++) {
    const e = wanted[idx];
    if (onProgress && idx % 20 === 0) onProgress(`Unzipping ${idx + 1}/${wanted.length} conversations…`);
    if (e.localOff + 30 > buf.length) continue;
    if (view.getUint32(e.localOff, true) !== 0x04034b50) continue;
    const lNameLen = view.getUint16(e.localOff + 26, true);
    const lExtraLen = view.getUint16(e.localOff + 28, true);
    const dataStart = e.localOff + 30 + lNameLen + lExtraLen;
    const compData = buf.subarray(dataStart, dataStart + e.compSize);
    try {
      let rawBytes;
      if (e.method === 0) rawBytes = compData;
      else if (e.method === 8) rawBytes = await inflateRaw(compData);
      else continue;
      entries.push({ name: e.name, html: decoder.decode(rawBytes) });
    } catch {}
  }
  return entries;
}

function parseGvHtmlThread(html, fileName) {
  if (!html || !html.includes('message')) return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const msgNodes = doc.querySelectorAll('.message');
  if (!msgNodes.length) return null;

  const messages = [];
  for (const node of msgNodes) {
    const q = node.querySelector('q');
    const rawText = q ? q.textContent : '';
    const text = redactSensitive(rawText);
    if (!text || /^mms (received|sent)$/i.test(text)) continue;

    const abbr = node.querySelector('abbr.dt');
    const dtStr = abbr?.getAttribute('title') || abbr?.textContent || '';
    const timeMs = dtStr ? new Date(dtStr).getTime() : 0;

    const senderEl = node.querySelector('.sender');
    const senderText = String(senderEl?.textContent || '').trim();
    const isMe = /^me$/i.test(senderText) || Boolean(node.querySelector('abbr.fn[title="Me"]')) || senderText === 'Me';

    messages.push({
      dir: isMe ? 'me' : 'client',
      text: text.slice(0, 800),
      timeMs: Number.isFinite(timeMs) ? timeMs : 0,
    });
  }
  if (!messages.length) return null;
  messages.sort((a, b) => (a.timeMs && b.timeMs ? a.timeMs - b.timeMs : 0));
  return { fileName, messages };
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export async function parseTakeoutFiles(fileList, onProgress) {
  const files = Array.from(fileList || []);
  if (!files.length) throw new Error('Choose a Takeout .zip or .html files.');

  const htmlEntries = [];
  for (const f of files) {
    const lower = f.name.toLowerCase();
    if (lower.endsWith('.zip')) {
      const zipped = await readZipTextEntries(f, onProgress);
      htmlEntries.push(...zipped);
    } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
      htmlEntries.push({ name: f.name, html: await f.text() });
    }
  }
  if (!htmlEntries.length) {
    throw new Error('No Google Voice text (.html) conversations found inside those files.');
  }

  const threads = [];
  for (let i = 0; i < htmlEntries.length; i++) {
    if (onProgress && i % 25 === 0) onProgress(`Analyzing ${i + 1}/${htmlEntries.length} threads…`);
    const parsed = parseGvHtmlThread(htmlEntries[i].html, htmlEntries[i].name);
    if (parsed) threads.push(parsed);
  }
  if (!threads.length) {
    throw new Error('Found HTML files, but no text messages inside them (make sure to select Voice/Calls text chats).');
  }

  // Aggregate rich anonymized analytics
  let totalMessages = 0;
  let clientMessages = 0;
  let ownerReplies = 0;
  let spanishThreads = 0;
  let repliedThreads = 0;
  let endedOnOwner = 0;
  let endedOnClient = 0;
  let singleMsgThreads = 0;
  let earliestMs = Infinity;
  let latestMs = 0;

  const replyLatenciesMin = [];
  const ownerWordCounts = [];
  const topicCounts = {};
  const pairsByTopic = {};
  const allPairs = [];

  for (const th of threads) {
    const msgs = th.messages;
    totalMessages += msgs.length;
    if (msgs.length === 1) singleMsgThreads++;
    let hasClient = false;
    let hasOwner = false;
    let threadIsEs = false;
    const threadTopics = new Set();

    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      if (m.timeMs > 0) {
        if (m.timeMs < earliestMs) earliestMs = m.timeMs;
        if (m.timeMs > latestMs) latestMs = m.timeMs;
      }
      if (m.dir === 'client') {
        hasClient = true;
        clientMessages++;
        if (isSpanishText(m.text)) threadIsEs = true;
        const hits = detectTopics(m.text);
        hits.forEach((h) => threadTopics.add(h));
      } else {
        hasOwner = true;
        ownerReplies++;
        const words = m.text.split(/\s+/).filter(Boolean).length;
        ownerWordCounts.push(words);
      }

      // Collect client -> owner Q&A pairs + measure reply latency
      if (m.dir === 'client' && i + 1 < msgs.length && msgs[i + 1].dir === 'me') {
        const reply = msgs[i + 1];
        if (m.timeMs > 0 && reply.timeMs > m.timeMs) {
          const diffMin = (reply.timeMs - m.timeMs) / 60_000;
          if (diffMin <= 72 * 60) replyLatenciesMin.push(diffMin);
        }
        const topics = detectTopics(m.text);
        const primaryTopic = topics[0] || (isSpanishText(m.text) ? 'spanish' : 'general');
        const pair = {
          topic: primaryTopic,
          lang: isSpanishText(m.text) ? 'es' : 'en',
          client: m.text.slice(0, 260),
          owner: reply.text.slice(0, 320),
        };
        allPairs.push(pair);
        if (!pairsByTopic[primaryTopic]) pairsByTopic[primaryTopic] = [];
        if (pairsByTopic[primaryTopic].length < 6) pairsByTopic[primaryTopic].push(pair);
      }
    }

    if (hasClient && hasOwner) repliedThreads++;
    if (threadIsEs) spanishThreads++;
    for (const tp of threadTopics) topicCounts[tp] = (topicCounts[tp] || 0) + 1;
    const last = msgs[msgs.length - 1];
    if (last?.dir === 'me') endedOnOwner++;
    else endedOnClient++;
  }

  // Build balanced sample of up to 60 best Q&A pairs covering EVERY topic + Spanish!
  const sampledPairs = [];
  const used = new Set();
  for (const tp of Object.keys(pairsByTopic)) {
    for (const p of pairsByTopic[tp].slice(0, 5)) {
      const k = p.client + '||' + p.owner;
      if (!used.has(k) && sampledPairs.length < 60) {
        used.add(k);
        sampledPairs.push(p);
      }
    }
  }
  for (const p of allPairs) {
    if (sampledPairs.length >= 60) break;
    const k = p.client + '||' + p.owner;
    if (!used.has(k) && p.client.length >= 18 && p.owner.length >= 25) {
      used.add(k);
      sampledPairs.push(p);
    }
  }

  // Richest multi-turn threads (max 10 compact snippets)
  const sampleThreads = [...threads]
    .sort((a, b) => b.messages.length - a.messages.length)
    .slice(0, 10)
    .map((th) => ({
      turns: th.messages.length,
      messages: th.messages.slice(0, 10).map((m) => `${m.dir === 'me' ? 'OWNER' : 'CLIENT'}: ${m.text.slice(0, 180)}`),
    }));

  const medReply = median(replyLatenciesMin);
  const medWords = median(ownerWordCounts);

  const stats = {
    totalThreads: threads.length,
    totalMessages,
    clientMessages,
    ownerReplies,
    replyRatePct: threads.length ? Math.round((repliedThreads / threads.length) * 100) : 0,
    medianReplyMinutes: medReply != null ? Math.round(medReply) : null,
    medianOwnerWords: medWords != null ? Math.round(medWords) : null,
    spanishThreads,
    endedOnOwner,
    endedOnClient,
    singleMsgThreads,
    earliestDate: earliestMs < Infinity ? new Date(earliestMs).toISOString().slice(0, 10) : null,
    latestDate: latestMs > 0 ? new Date(latestMs).toISOString().slice(0, 10) : null,
    topicCounts,
  };

  return {
    label: files[0].name.slice(0, 80),
    stats,
    sample_pairs: sampledPairs,
    sample_threads: sampleThreads,
  };
}
