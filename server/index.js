// memy backend — proxies Sarvam (AI captions) + KLIPY (images) so API keys stay secret.
// Keys are read from environment variables, never hard-coded.
const express = require('express');
const path = require('path');
const app = express();
app.use(express.json({ limit: '24mb' })); // room for base64 meme uploads (~14MB binary)

// --- CORS (allow the GitHub Pages frontend, or any origin for the demo) ---
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  res.header('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const SARVAM_KEY = process.env.SARVAM_KEY || '';
const KLIPY_KEY = process.env.KLIPY_KEY || '';

// --- Supabase (optional): saved-meme gallery. Service key stays server-side. ---
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const SB_BUCKET = process.env.SUPABASE_BUCKET || 'memes';
const sbReady = () => !!(SUPABASE_URL && SUPABASE_KEY);
const sbHeaders = (extra) => Object.assign({ apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY }, extra || {});
// 'conversations' variant answers directly (no hidden reasoning), so JSON comes back fast & reliably.
const SARVAM_MODEL = process.env.SARVAM_MODEL || 'sarvam-105b-conversations';

async function sarvam(messages) {
  const r = await fetch('https://api.sarvam.ai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'api-subscription-key': SARVAM_KEY },
    body: JSON.stringify({ model: SARVAM_MODEL, messages, temperature: 0.85, max_tokens: 1200 }),
  });
  if (!r.ok) throw new Error('Sarvam ' + r.status + ': ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  return j.choices?.[0]?.message?.content || '';
}

function extractJSON(text) {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Model did not return JSON');
  return JSON.parse(m[0]);
}

// --- AI: situation -> 3 memes (reaction-search query + top/bottom captions) ---
app.post('/api/ai', async (req, res) => {
  try {
    const situation = String(req.body.situation || '').slice(0, 500);
    if (!situation) return res.status(400).json({ error: 'situation required' });
    const prompt =
      `You write meme captions. For the situation below, produce EXACTLY 3 memes.\n` +
      `For each: "query" = 1-3 words naming a reaction GIF to search (e.g. "crying", "this is fine", "mind blown", "facepalm"); ` +
      `"top" and "bottom" = punchy meme captions in CAPS vibe, <= 7 words each, about the situation (one may be empty).\n` +
      `Return ONLY JSON, no prose: {"memes":[{"query":"","top":"","bottom":""}]}\n\n` +
      `Situation: "${situation}"`;
    const out = await sarvam([{ role: 'user', content: prompt }]);
    const data = extractJSON(out);
    data.memes = (data.memes || []).slice(0, 3);
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// --- AI: 5 alternative caption pairs for one template ---
app.post('/api/alts', async (req, res) => {
  try {
    const situation = String(req.body.situation || '').slice(0, 500);
    const template = String(req.body.template || '').slice(0, 120);
    const prompt =
      `Give 5 alternative funny meme caption pairs for a "${template}" reaction about: "${situation || 'anything funny'}". ` +
      `Punchy, CAPS vibe, <= 7 words each. Return ONLY JSON: {"options":[{"top":"","bottom":""}]}`;
    const out = await sarvam([{ role: 'user', content: prompt }]);
    const data = extractJSON(out);
    data.options = (data.options || []).slice(0, 5);
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// --- KLIPY: search / trending gifs or stickers ---
app.get('/api/klipy', async (req, res) => {
  try {
    const type = ['gifs', 'stickers'].includes(req.query.type) ? req.query.type : 'gifs';
    const per = Math.min(parseInt(req.query.per_page, 10) || 12, 24);
    const q = String(req.query.q || '').trim();
    const base = `https://api.klipy.co/api/v1/${KLIPY_KEY}/${type}`;
    const url = q
      ? `${base}/search?q=${encodeURIComponent(q)}&page=1&per_page=${per}`
      : `${base}/trending?page=1&per_page=${per}`;
    const r = await fetch(url);
    const j = await r.json();
    const items = (j?.data?.data || [])
      .map((it) => {
        const f = it.file?.hd || it.file?.md || it.file?.sm || {};
        return {
          id: it.id,
          title: it.title || '',
          gif: f.gif?.url || null,
          jpg: f.jpg?.url || null,
          webp: f.webp?.url || null,
          mp4: f.mp4?.url || null,
        };
      })
      .filter((x) => x.jpg || x.gif);
    res.json({ items });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// --- Image proxy: lets the browser draw KLIPY images on a canvas without tainting it ---
app.get('/api/img', async (req, res) => {
  try {
    const u = String(req.query.url || '');
    if (!/^https:\/\/static\.klipy\.com\//.test(u)) return res.status(400).send('bad url');
    const r = await fetch(u);
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Cache-Control', 'public, max-age=86400');
    res.header('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    res.status(500).send('img error');
  }
});

// --- Save a rendered meme (GIF/PNG) to Supabase Storage + table ---
app.post('/api/save', async (req, res) => {
  try {
    if (!sbReady()) return res.status(501).json({ error: 'Cloud saving is not set up yet (configure Supabase on the backend).' });
    const { title = 'meme', type = 'png', dataUrl = '' } = req.body || {};
    const m = /^data:(image\/[\w.+-]+);base64,([\s\S]+)$/.exec(dataUrl);
    if (!m) return res.status(400).json({ error: 'bad dataUrl' });
    const mime = m[1], buf = Buffer.from(m[2], 'base64');
    if (buf.length > 14 * 1024 * 1024) return res.status(413).json({ error: 'file too large (14MB max)' });
    const ext = type === 'gif' ? 'gif' : 'png';
    const id = (globalThis.crypto?.randomUUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2)));
    const objPath = `${id}.${ext}`;
    const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${SB_BUCKET}/${objPath}`,
      { method: 'POST', headers: sbHeaders({ 'Content-Type': mime, 'x-upsert': 'true' }), body: buf });
    if (!up.ok) throw new Error('storage ' + up.status + ': ' + (await up.text()).slice(0, 180));
    const url = `${SUPABASE_URL}/storage/v1/object/public/${SB_BUCKET}/${objPath}`;
    const ins = await fetch(`${SUPABASE_URL}/rest/v1/memes`,
      { method: 'POST', headers: sbHeaders({ 'Content-Type': 'application/json', Prefer: 'return=representation' }),
        body: JSON.stringify({ title: String(title).slice(0, 120), type: ext, path: objPath, url }) });
    if (!ins.ok) throw new Error('db ' + ins.status + ': ' + (await ins.text()).slice(0, 180));
    res.json((await ins.json())[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- List saved memes ---
app.get('/api/gallery', async (req, res) => {
  try {
    if (!sbReady()) return res.json({ items: [], configured: false });
    const r = await fetch(`${SUPABASE_URL}/rest/v1/memes?select=*&order=created_at.desc&limit=100`, { headers: sbHeaders() });
    if (!r.ok) throw new Error('db ' + r.status + ': ' + (await r.text()).slice(0, 180));
    res.json({ items: await r.json(), configured: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- Delete a saved meme (storage object + row) ---
app.delete('/api/gallery', async (req, res) => {
  try {
    if (!sbReady()) return res.status(501).json({ error: 'not configured' });
    const id = String(req.query.id || ''), objPath = String(req.query.path || '');
    if (!id) return res.status(400).json({ error: 'id required' });
    if (objPath) await fetch(`${SUPABASE_URL}/storage/v1/object/${SB_BUCKET}/${objPath}`, { method: 'DELETE', headers: sbHeaders() });
    const r = await fetch(`${SUPABASE_URL}/rest/v1/memes?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: sbHeaders() });
    if (!r.ok) throw new Error('db ' + r.status);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/health', (req, res) =>
  res.json({ ok: true, sarvam: !!SARVAM_KEY, klipy: !!KLIPY_KEY, supabase: sbReady(), model: SARVAM_MODEL }));

// Optional: also serve the static frontend (handy for local dev / single-service hosting).
app.use(express.static(path.join(__dirname, '..', 'docs')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('memy backend listening on ' + PORT));
