# Movie Library Scanner

This project has three parts:

1. `scanner/` (Python): captures a movie cover image from your camera, runs reverse image search (SerpApi Google Lens), then registers the movie by trying the returned title candidates against TMDB through the backend.
2. `backend/` (Node.js): enriches the movie with TMDB metadata and stores everything in `backend/data/movies.json`.
3. `frontend/` (Svelte + Tailwind): shows your library in a streaming-style UI with filters and AI recommendations.

## 1) Backend setup

```powershell
cd backend
npm install
copy .env.example .env
```

Set required keys in `backend/.env`:

```env
TMDB_API_KEY=your_tmdb_v3_key
PORT=8787
TMDB_ALT_TITLE_CANDIDATE_LIMIT=8
GEMINI_API_KEY=your_gemini_api_key
QDRANT_URL=http://127.0.0.1:6333
QDRANT_COLLECTION=movie_library_vectors
```

Optional tuning:

```env
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
GEMINI_EMBEDDING_DIMENSION=768
GEMINI_EMBEDDING_TASK_TYPE=SEMANTIC_SIMILARITY
GEMINI_RAG_MODEL=gemini-1.5-flash
RAG_VECTOR_TOP_K=20
RAG_RETURN_K=6
```

Run backend:

```powershell
npm run dev
```

Run Qdrant locally (Docker example):

```powershell
docker run -p 6333:6333 qdrant/qdrant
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
Camera capture is automatic when a stable 4-corner cover alignment is detected with enough poster detail, and `Space` can always be used as a manual override capture.
Auto-capture sensitivity can be tuned with `AUTO_CAPTURE_STABLE_FRAMES`, `AUTO_CAPTURE_MIN_AREA_RATIO`, `AUTO_CAPTURE_MAX_AREA_RATIO`, `AUTO_CAPTURE_MAX_JITTER_PX`, `AUTO_CAPTURE_MIN_BRIGHTNESS`, `AUTO_CAPTURE_MIN_NON_DARK_RATIO`, `AUTO_CAPTURE_MIN_CONTRAST`, `AUTO_CAPTURE_MIN_EDGE_DENSITY`, and `AUTO_CAPTURE_MIN_LAPLACIAN_VAR`.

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

## RAG recommendation pipeline

When a movie is selected in the UI, backend runs:

1. TMDB-enriched movie metadata normalization.
2. Embedding creation (Gemini).
3. Vector indexing and search in Qdrant.
4. Similarity search + heuristic reranking.
5. LLM RAG explanation generation.
6. Recommendations returned to frontend and displayed in the `AI Recommendations` section.

Manual reindex endpoint:

```powershell
curl -X POST http://localhost:8787/api/rag/reindex -H "Content-Type: application/json" -d "{\"force\":true}"
```

If you change `GEMINI_EMBEDDING_DIMENSION` after vectors already exist, recreate and reindex the Qdrant collection:

```powershell
curl -X POST http://localhost:8787/api/rag/reindex -H "Content-Type: application/json" -d "{\"force\":true,\"recreateCollection\":true}"
```

## Search bar filter syntax

The UI search supports:

- `genre:Action`
- `franchise:StarWars`
- `franchise: Star Wars`
- `keyword:heist`
- `rating>7.2`
- `rating<6`
- `format:blu-ray` or `format:dvd`
- Free text (movie title match)

Examples:

- `genre:Drama keyword:vigilante rating>7 dark knight`
- `franchise: Star Wars rating>7`
- `format:dvd genre:Comedy`
