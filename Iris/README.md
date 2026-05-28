# Movie Library Scanner

This project has three parts:

1. `scanner/` (Python): captures a movie cover image from your camera, runs reverse image search (SerpApi Google Lens), then registers the movie by trying the returned title candidates against TMDB through the backend.
2. `backend/` (Node.js): enriches the movie with TMDB metadata and stores everything in `backend/data/movies.json`.
3. `frontend/` (Svelte + Tailwind): shows your library in alphabetical order with sidebar filters and query search syntax.

## 1) Backend setup

```powershell
cd backend
npm install
copy .env.example .env
```

Set your TMDB API key in `backend/.env`:

```env
TMDB_API_KEY=your_tmdb_v3_key
PORT=8787
TMDB_ALT_TITLE_CANDIDATE_LIMIT=8
```

Run backend:

```powershell
npm run dev
```

## 2) Frontend setup

In a second terminal:

```powershell
cd frontend
npm install
npm run dev
```

Frontend URL is typically `http://localhost:5173`.

## 3) Python scanner setup

In a third terminal:

```powershell
cd scanner
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env
```

Set scanner keys in `scanner/.env`:

```env
SERPAPI_API_KEY=your_serpapi_key
IMG_BB_API_KEY=your_imgbb_api_key
BACKEND_REGISTER_URL=http://localhost:8787/api/movies/register
BACKEND_RESOLVE_URL=http://localhost:8787/api/movies/resolve
COMPARE_ALTERNATIVE_TITLES=true
```

The scanner uploads the captured image to ImgBB only to get a temporary public URL required by Google Lens API, runs reverse image lookup through SerpApi, and then immediately calls ImgBB `delete_url` to remove the uploaded image.
As a fallback cleanup, uploads are also created with an expiration (default `60` seconds via `IMG_BB_EXPIRATION_SECONDS`).
If format text cannot be detected from reverse-search text, the scanner defaults to `DVD`.
Registration now uses strict exact TMDB title matching (normalized exact equality), and generic candidates like `movie`/`movies` are discarded before lookup.
When `compareAlternativeTitles=true`, backend matching also checks TMDB movie alternative titles.
When multiple exact titles are resolved, the scanner compares your captured cover image to TMDB posters and selects the best visual match before registering.
Camera capture is automatic when a stable 4-corner cover alignment is detected, and `Space` can always be used as a manual override capture.
Auto-capture sensitivity can be tuned with `AUTO_CAPTURE_STABLE_FRAMES`, `AUTO_CAPTURE_MIN_AREA_RATIO`, and `AUTO_CAPTURE_MAX_JITTER_PX`.

Note: OCR/Tesseract is no longer used in this scanner flow.

Run scanner:

```powershell
python scan_movie.py
```

Camera mode now runs in a continuous loop:
capture -> identify -> register -> return to camera for next movie.
Press `Esc` in camera view to stop the loop.

If you want only one scan and then exit:

```powershell
python scan_movie.py --once
```

Controls:

- Press `Space` to capture manually.
- Press `Esc` to exit camera/stop scanning.

Optional image file input:

```powershell
python scan_movie.py --image "C:\path\to\cover.jpg"
```

## Search bar filter syntax

The UI search supports:

- `genre:Action`
- `keyword:heist`
- `rating>7.2`
- `rating<6`
- `format:blu-ray` or `format:dvd`
- Free text (movie title match)

Examples:

- `genre:Drama keyword:vigilante rating>7 dark knight`
- `format:dvd genre:Comedy`
