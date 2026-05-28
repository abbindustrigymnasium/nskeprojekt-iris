import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 8787);
const DB_PATH = path.join(__dirname, "data", "movies.json");
const TMDB_BASE_URL = process.env.TMDB_BASE_URL || "https://api.themoviedb.org/3";
const TMDB_IMAGE_BASE_URL = process.env.TMDB_IMAGE_BASE_URL || "https://image.tmdb.org/t/p/w500";
const TMDB_API_KEY = process.env.TMDB_API_KEY;
const TMDB_ALT_TITLE_CANDIDATE_LIMIT = Number(process.env.TMDB_ALT_TITLE_CANDIDATE_LIMIT || 8);

app.use(cors());
app.use(express.json());

async function ensureDbFile() {
  try {
    await fs.access(DB_PATH);
  } catch {
    await fs.mkdir(path.dirname(DB_PATH), { recursive: true });
    await fs.writeFile(DB_PATH, JSON.stringify({ movies: [] }, null, 2), "utf8");
  }
}

async function readDb() {
  await ensureDbFile();
  const raw = await fs.readFile(DB_PATH, "utf8");
  return JSON.parse(raw);
}

async function writeDb(db) {
  await fs.writeFile(DB_PATH, JSON.stringify(db, null, 2), "utf8");
}

function sanitizeMovieRecord(movie) {
  return {
    id: movie.id,
    tmdbId: movie.tmdbId,
    title: movie.title,
    format: movie.format,
    genres: Array.isArray(movie.genres) ? movie.genres : [],
    keywords: Array.isArray(movie.keywords) ? movie.keywords : [],
    summary: movie.summary || "",
    userScore: Number(movie.userScore || 0),
    voteCount: Number(movie.voteCount || 0),
    posterUrl: movie.posterUrl || null,
    releaseDate: movie.releaseDate || null
  };
}

function normalizeFormat(format) {
  const f = String(format || "").trim().toLowerCase();
  if (f.includes("blu")) return "Blu-ray";
  if (f === "dvd" || f.includes("dvd")) return "DVD";
  return "Unknown";
}

function normalizeTitle(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(v)) return true;
    if (["false", "0", "no", "off"].includes(v)) return false;
  }
  return fallback;
}

function normalizeTitleForMatch(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/['’]/g, "")
    .replace(/[^a-zA-Z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function movieMatchesNormalizedTitle(movie, normalizedQuery) {
  const mainTitle = normalizeTitleForMatch(movie?.title || "");
  const originalTitle = normalizeTitleForMatch(movie?.original_title || "");
  return mainTitle === normalizedQuery || originalTitle === normalizedQuery;
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status}: ${text}`);
  }
  return response.json();
}

async function tmdbMovieAlternativeTitles(movieId) {
  const url = new URL(`${TMDB_BASE_URL}/movie/${movieId}/alternative_titles`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  const data = await fetchJson(url.toString());
  const titles = Array.isArray(data.titles) ? data.titles : [];
  return titles.map((item) => String(item?.title || "").trim()).filter(Boolean);
}

async function tmdbSearchMovie(title, options = {}) {
  if (!TMDB_API_KEY) {
    throw new Error("TMDB_API_KEY is missing in backend/.env");
  }
  const compareAlternativeTitles = Boolean(options.compareAlternativeTitles);

  const url = new URL(`${TMDB_BASE_URL}/search/movie`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  url.searchParams.set("query", title);
  url.searchParams.set("include_adult", "false");
  const data = await fetchJson(url.toString());
  const results = Array.isArray(data.results) ? data.results : [];
  if (results.length === 0) return null;

  const normalizedQuery = normalizeTitleForMatch(title);
  const exact = results.find((item) => movieMatchesNormalizedTitle(item, normalizedQuery));
  if (exact) return exact;

  if (!compareAlternativeTitles) return null;

  const candidates = results
    .filter((item) => Number(item?.id || 0) > 0)
    .slice(0, Math.max(1, TMDB_ALT_TITLE_CANDIDATE_LIMIT));

  const matches = await Promise.all(
    candidates.map(async (item) => {
      try {
        const altTitles = await tmdbMovieAlternativeTitles(Number(item.id));
        const hasMatch = altTitles.some((alt) => normalizeTitleForMatch(alt) === normalizedQuery);
        return { item, hasMatch };
      } catch {
        return { item, hasMatch: false };
      }
    })
  );

  const byAltTitle = matches.find((entry) => entry.hasMatch);
  if (!byAltTitle) return null;

  return byAltTitle.item;
}

async function tmdbMovieDetails(movieId) {
  const url = new URL(`${TMDB_BASE_URL}/movie/${movieId}`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  return fetchJson(url.toString());
}

async function tmdbMovieKeywords(movieId) {
  const url = new URL(`${TMDB_BASE_URL}/movie/${movieId}/keywords`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  const data = await fetchJson(url.toString());
  return Array.isArray(data.keywords) ? data.keywords : [];
}

async function buildMovieRecord(movieId, fallbackTitle = "", format = "Unknown") {
  const [details, keywordsRaw] = await Promise.all([
    tmdbMovieDetails(movieId),
    tmdbMovieKeywords(movieId)
  ]);

  const posterUrl = details.poster_path ? `${TMDB_IMAGE_BASE_URL}${details.poster_path}` : null;
  const genres = Array.isArray(details.genres) ? details.genres.map((g) => g.name).filter(Boolean) : [];
  const keywords = keywordsRaw.map((k) => k.name).filter(Boolean);

  return {
    id: `${details.id}-${normalizeFormat(format).toLowerCase()}`,
    tmdbId: details.id,
    title: details.title || fallbackTitle,
    format: normalizeFormat(format),
    genres,
    keywords,
    summary: details.overview || "",
    userScore: Number(details.vote_average || 0),
    voteCount: Number(details.vote_count || 0),
    posterUrl,
    releaseDate: details.release_date || null
  };
}

function byAlphabeticalTitle(a, b) {
  return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/movies", async (_req, res) => {
  try {
    const db = await readDb();
    const movies = [...(db.movies || [])].map(sanitizeMovieRecord).sort(byAlphabeticalTitle);
    res.json({ movies });
  } catch (error) {
    res.status(500).json({ error: String(error.message || error) });
  }
});

app.post("/api/movies/resolve", async (req, res) => {
  try {
    const title = normalizeTitle(req.body?.title);
    const compareAlternativeTitles = parseBoolean(req.body?.compareAlternativeTitles, false);
    if (!title) {
      return res.status(400).json({ error: "Field `title` is required." });
    }

    const searchHit = await tmdbSearchMovie(title, { compareAlternativeTitles });
    if (!searchHit) {
      return res.status(404).json({ error: `No TMDB exact match found for "${title}".` });
    }

    const record = await buildMovieRecord(Number(searchHit.id), title, "Unknown");
    return res.json({ movie: sanitizeMovieRecord(record) });
  } catch (error) {
    return res.status(500).json({ error: String(error.message || error) });
  }
});

app.post("/api/movies/register", async (req, res) => {
  try {
    const title = normalizeTitle(req.body?.title);
    const tmdbId = Number(req.body?.tmdbId || 0);
    const format = normalizeFormat(req.body?.format);
    const compareAlternativeTitles = parseBoolean(req.body?.compareAlternativeTitles, false);

    if (!title && !tmdbId) {
      return res.status(400).json({ error: "Field `title` or `tmdbId` is required." });
    }

    let resolvedMovieId = tmdbId;
    if (!resolvedMovieId) {
      const searchHit = await tmdbSearchMovie(title, { compareAlternativeTitles });
      if (!searchHit) {
        return res.status(404).json({ error: `No TMDB match found for "${title}".` });
      }
      resolvedMovieId = Number(searchHit.id);
    }

    const record = await buildMovieRecord(resolvedMovieId, title, format);

    const db = await readDb();
    const movies = Array.isArray(db.movies) ? db.movies : [];
    const existingIndex = movies.findIndex(
      (m) => Number(m.tmdbId) === Number(record.tmdbId) && normalizeFormat(m.format) === record.format
    );

    if (existingIndex >= 0) {
      movies[existingIndex] = record;
    } else {
      movies.push(record);
    }

    const sanitizedMovies = movies.map(sanitizeMovieRecord).sort(byAlphabeticalTitle);
    await writeDb({ movies: sanitizedMovies });

    return res.json({ movie: sanitizeMovieRecord(record), total: sanitizedMovies.length });
  } catch (error) {
    return res.status(500).json({ error: String(error.message || error) });
  }
});

app.listen(PORT, () => {
  console.log(`Backend API running on http://localhost:${PORT}`);
});
