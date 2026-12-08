
https://vrlegacy.github.io/memy/
# memy — situation → meme

Type any awkward situation and get instant memes. **Sarvam AI** writes the captions, **KLIPY** supplies the images, and everything renders on an HTML5 canvas so you can edit and download.

- **Frontend** — static site in [`docs/`](docs/), served by GitHub Pages.
- **Backend** — tiny Express proxy in [`server/`](server/) that holds the API keys and talks to Sarvam + KLIPY. Deploy it to Render (free tier).

> Keys live only in the backend's environment variables — they are **never** committed to this repo or shipped to the browser.

## Architecture

```
Browser (GitHub Pages)  ──►  memy backend (Render)  ──►  Sarvam  (captions)
   docs/index.html                server/index.js    └─►  KLIPY   (images)
```

## 1. Deploy the backend to Render

1. Push this repo to GitHub (already done if you're reading this there).
2. In [Render](https://render.com) → **New → Blueprint**, pick this repo. It reads [`render.yaml`](render.yaml) and creates a web service from `server/`.
   - Or **New → Web Service** manually: Root Directory `server`, Build `npm install`, Start `npm start`.
3. Add two environment variables (Settings → Environment):
   - `SARVAM_KEY` — your Sarvam subscription key
   - `KLIPY_KEY` — your KLIPY partner key
4. Deploy. You'll get a URL like `https://memy-backend.onrender.com`.
5. Check it: open `https://memy-backend.onrender.com/api/health` → `{"ok":true,"sarvam":true,"klipy":true}`.

## 2. Point the frontend at the backend

Open the live site and paste the Render URL into the **Backend URL** box (top-right). It's saved in your browser.

To bake it in for everyone, either:
- set `const DEFAULT_API = "https://memy-backend.onrender.com"` in [`docs/index.html`](docs/index.html), or
- share the link with the URL in it: `https://vrlegacy.github.io/memy/?api=https://memy-backend.onrender.com`

## API (backend)

| Route | Method | Purpose |
|-------|--------|---------|
| `/api/health` | GET | Liveness + which keys are set |
| `/api/ai` | POST `{situation}` | Sarvam → 3 `{query, top, bottom}` memes |
| `/api/alts` | POST `{situation, template}` | Sarvam → 5 alternative caption pairs |
| `/api/klipy?q=&type=gifs\|stickers&per_page=` | GET | KLIPY search / trending |
| `/api/img?url=` | GET | Proxies a KLIPY image (CORS-safe canvas) |
| `/api/save` | POST `{title,type,dataUrl}` | Save a rendered meme to Supabase (optional) |
| `/api/gallery` | GET | List saved memes |
| `/api/gallery?id=&path=` | DELETE | Delete a saved meme |

## 3. (Optional) Saved gallery with Postgres

Uploading your own image/GIF works with no setup. To enable **cloud Save / Saved gallery**, give the backend a Postgres database — that's the only thing required.

1. Get a Postgres connection string (e.g. a free [Supabase](https://supabase.com) project → Settings → Database → Connection string, or [Neon](https://neon.tech)). It looks like `postgresql://user:pass@host:5432/dbname`.
2. In Render → your service → **Environment**, add:
   - `DATABASE_URL` = that connection string
3. Redeploy. The backend auto-creates the `memes` table on startup. `GET /api/health` now shows `"db": true`, and Save / Saved light up.

> Image bytes and metadata are stored in one `memes` table; the backend serves each saved meme at `/api/gallery/:id/image`. No storage bucket, service key, or SQL to run — the table is created automatically. SSL is enabled for the DB connection.

## Run locally

```bash
cd server
npm install
SARVAM_KEY=... KLIPY_KEY=... npm start        # http://localhost:3000
```

Then open `docs/index.html` and set the backend URL to `http://localhost:3000`.

---

Note: KLIPY exposes `gifs` and `stickers` (not a `memes` category), so memy uses reaction GIFs/stills as templates and overlays the AI captions on them. Downloads are static PNGs.
