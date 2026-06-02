import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

dotenv.config();

// Backend server for movie library management, TMDB lookups, and RAG recommendations.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 8787);

const DB_PATH = path.join(__dirname, "data", "movies.json");

const TMDB_BASE_URL = process.env.TMDB_BASE_URL || "https://api.themoviedb.org/3";
const TMDB_IMAGE_BASE_URL = process.env.TMDB_IMAGE_BASE_URL || "https://image.tmdb.org/t/p/w500";
const TMDB_API_KEY = process.env.TMDB_API_KEY || "";
const TMDB_ALT_TITLE_CANDIDATE_LIMIT = Number(process.env.TMDB_ALT_TITLE_CANDIDATE_LIMIT || 8);

const GEMINI_BASE_URL = process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_EMBEDDING_MODEL = process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001";
const GEMINI_EMBEDDING_DIMENSION = Number(
  process.env.GEMINI_EMBEDDING_DIMENSION || getEmbeddingDimensionByModel(GEMINI_EMBEDDING_MODEL)
);
const GEMINI_EMBEDDING_TASK_TYPE = process.env.GEMINI_EMBEDDING_TASK_TYPE || "SEMANTIC_SIMILARITY";
const GEMINI_RAG_MODEL = process.env.GEMINI_RAG_MODEL || "gemini-1.5-flash";

const QDRANT_URL = process.env.QDRANT_URL || "http://127.0.0.1:6333";
const QDRANT_API_KEY = process.env.QDRANT_API_KEY || "";
const QDRANT_COLLECTION = process.env.QDRANT_COLLECTION || "movie_library_vectors";

const RAG_VECTOR_TOP_K = Number(process.env.RAG_VECTOR_TOP_K || 20);
const RAG_RETURN_K = Number(process.env.RAG_RETURN_K || 6);

// Caching and ready state are used to avoid redundant vector DB initialization.
const vectorSignatureCache = new Map();
let qdrantCollectionReady = false;

app.use(cors());
app.use(express.json());

function parseBoolean(value, fallback = false) {
  // Convert common truthy and falsy values into a boolean.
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

function createStablePointId(value) {
  // Generate a deterministic point ID for Qdrant from a movie ID.
  return crypto
    .createHash("sha256")
    .update(String(value))
    .digest("hex")
    .slice(0, 32);
}

function getEmbeddingDimensionByModel(model) {
  // Return the embedding size used by the configured Gemini model.
  switch (model) {
    case "gemini-embedding-001":
      return 768;
    case "embedding-001":
    case "text-embedding-004":
      return 768;
    default:
      return 768;
  }
}

function getQdrantVectorSize(collectionInfo) {
  // Read the vector dimension size from a Qdrant collection response.
  const vectors = collectionInfo?.result?.config?.params?.vectors;
  if (typeof vectors?.size === "number") return vectors.size;
  if (vectors && typeof vectors === "object") {
    const firstVectorConfig = Object.values(vectors)[0];
    if (typeof firstVectorConfig?.size === "number") return firstVectorConfig.size;
  }
  return null;
}

function normalizeFormat(format) {
  // Normalize incoming format strings for movie records.
  const f = String(format || "").trim().toLowerCase();
  if (f.includes("blu")) return "Blu-ray";
  if (f === "dvd" || f.includes("dvd")) return "DVD";
  return "Unknown";
}

function normalizeTitle(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

function normalizeTitleForMatch(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/['’`]/g, "")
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

function dedupeStrings(values) {
  // Deduplicate string arrays while preserving original order.
  const seen = new Set();
  const output = [];
  for (const item of values || []) {
    const value = String(item || "").trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(value);
  }
  return output;
}

function sanitizeMovieRecord(movie) {
  // Normalize a raw movie object into the app's canonical movie schema.
  const rawFranchise = movie.franchise || null;
  const franchise = rawFranchise
    ? {
        tmdbId: Number(rawFranchise.tmdbId || rawFranchise.id || 0),
        name: String(rawFranchise.name || ""),
        posterUrl: rawFranchise.posterUrl ? String(rawFranchise.posterUrl) : null,
        backdropUrl: rawFranchise.backdropUrl ? String(rawFranchise.backdropUrl) : null
      }
    : null;

  return {
    id: String(movie.id || ""),
    tmdbId: Number(movie.tmdbId || 0),
    title: String(movie.title || ""),
    originalTitle: String(movie.originalTitle || movie.title || ""),
    format: normalizeFormat(movie.format),
    genres: dedupeStrings(movie.genres || []),
    keywords: dedupeStrings(movie.keywords || []),
    directors: dedupeStrings(movie.directors || []),
    topCast: dedupeStrings(movie.topCast || []),
    alternativeTitles: dedupeStrings(movie.alternativeTitles || []),
    franchise: franchise?.name ? franchise : null,
    summary: String(movie.summary || ""),
    userScore: Number(movie.userScore || 0),
    voteCount: Number(movie.voteCount || 0),
    posterUrl: movie.posterUrl ? String(movie.posterUrl) : null,
    releaseDate: movie.releaseDate ? String(movie.releaseDate) : null,
    language: movie.language ? String(movie.language) : null,
    runtimeMinutes: Number(movie.runtimeMinutes || 0)
  };
}

function byAlphabeticalTitle(a, b) {
  // Sort movies using a case-insensitive alphabetical title comparison.
  return String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base" });
}

function jaccardOverlap(aValues, bValues) {
  // Compute overlap ratio between two value sets for genre/keyword similarity.
  const a = new Set((aValues || []).map((x) => String(x || "").toLowerCase()));
  const b = new Set((bValues || []).map((x) => String(x || "").toLowerCase()));
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const value of a) {
    if (b.has(value)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  if (union <= 0) return 0;
  return intersection / union;
}

function createHeuristicReason(targetMovie, recMovie) {
  const sharedGenres = (targetMovie.genres || []).filter((g) => (recMovie.genres || []).includes(g));
  const sharedKeywords = (targetMovie.keywords || []).filter((k) => (recMovie.keywords || []).includes(k)).slice(0, 3);
  const parts = [];
  if (sharedGenres.length > 0) {
    parts.push(`Shared genres: ${sharedGenres.join(", ")}`);
  }
  if (sharedKeywords.length > 0) {
    parts.push(`Common themes: ${sharedKeywords.join(", ")}`);
  }
  if (parts.length === 0) {
    parts.push("Similar overall story and tone in semantic search.");
  }
  return parts.join(" | ");
}

function normalizeTextForEmbedding(text) {
  // Prepare text for embedding by collapsing whitespace and trimming.
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildEmbeddingDocument(movie) {
  // Construct the text payload for embedding generation from movie metadata.
  const releaseYear = movie.releaseDate ? String(movie.releaseDate).slice(0, 4) : "unknown";
  const genres = (movie.genres || []).join(", ");
  const keywords = (movie.keywords || []).join(", ");
  const directors = (movie.directors || []).join(", ");
  const cast = (movie.topCast || []).join(", ");
  const altTitles = (movie.alternativeTitles || []).join(", ");
  const franchiseName = movie.franchise?.name || "";

  const text = [
    `Title: ${movie.title}`,
    `Original title: ${movie.originalTitle || movie.title}`,
    `Franchise: ${franchiseName}`,
    `Alternative titles: ${altTitles}`,
    `Release year: ${releaseYear}`,
    `Format: ${movie.format}`,
    `Genres: ${genres}`,
    `Keywords: ${keywords}`,
    `Directors: ${directors}`,
    `Top cast: ${cast}`,
    `User score: ${Number(movie.userScore || 0).toFixed(2)}`,
    `Summary: ${movie.summary || ""}`
  ].join("\n");

  return normalizeTextForEmbedding(text);
}

function buildVectorSignature(movie) {
  // Create a signature string to detect when a movie record has changed.
  return [
    movie.title,
    movie.originalTitle,
    movie.format,
    Number(movie.userScore || 0).toFixed(2),
    movie.releaseDate,
    (movie.genres || []).join("|"),
    (movie.keywords || []).join("|"),
    (movie.directors || []).join("|"),
    (movie.topCast || []).join("|"),
    movie.franchise?.name || "",
    movie.summary
  ].join("::");
}

function isRagConfigured() {
  return Boolean(GEMINI_API_KEY && QDRANT_URL);
}

async function ensureDbFile() {
  // Make sure the JSON database file exists before reading or writing.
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
  const db = JSON.parse(raw);
  const movies = Array.isArray(db.movies) ? db.movies.map(sanitizeMovieRecord) : [];
  return { movies };
}

async function writeDb(db) {
  await fs.writeFile(DB_PATH, JSON.stringify(db, null, 2), "utf8");
}

async function fetchJson(url) {
  // Helper for simple JSON GET requests with error propagation.
  const response = await fetch(url);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status}: ${text}`);
  }
  return response.json();
}

function qdrantHeaders() {
  const headers = { "Content-Type": "application/json" };
  if (QDRANT_API_KEY) {
    headers["api-key"] = QDRANT_API_KEY;
  }
  return headers;
}

async function qdrantRequest(method, endpoint, body = null, allow404 = false) {
  // Centralized Qdrant HTTP helper that handles headers and errors.
  const base = QDRANT_URL.replace(/\/+$/, "");
  const url = `${base}${endpoint}`;
  const response = await fetch(url, {
    method,
    headers: qdrantHeaders(),
    body: body ? JSON.stringify(body) : undefined
  });

  if (allow404 && response.status === 404) return null;
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Qdrant ${method} ${endpoint} failed (${response.status}): ${text}`);
  }
  const json = await response.json();
  return json;
}

async function ensureQdrantCollection() {
  // Ensure the Qdrant collection exists and matches the embedding dimension.
  if (qdrantCollectionReady) return;
  if (!isRagConfigured()) {
    throw new Error("RAG is not configured: set GEMINI_API_KEY and QDRANT_URL.");
  }

  const collectionPath = `/collections/${encodeURIComponent(QDRANT_COLLECTION)}`;
  const existing = await qdrantRequest("GET", collectionPath, null, true);
  const expectedDimension = GEMINI_EMBEDDING_DIMENSION;

  if (!existing) {
    await qdrantRequest("PUT", collectionPath, {
      vectors: {
        size: expectedDimension,
        distance: "Cosine"
      }
    });
  } else {
    const actualDimension = getQdrantVectorSize(existing);
    if (actualDimension && actualDimension !== expectedDimension) {
      throw new Error(
        `Qdrant collection "${QDRANT_COLLECTION}" has vector size ${actualDimension}, ` +
          `but ${GEMINI_EMBEDDING_MODEL} is configured for ${expectedDimension}. ` +
          "Set GEMINI_EMBEDDING_DIMENSION to match the collection, or call /api/rag/reindex with recreateCollection=true."
      );
    }
  }

  qdrantCollectionReady = true;
}

async function recreateQdrantCollection() {
  // Delete and recreate the Qdrant collection from scratch.
  const collectionPath = `/collections/${encodeURIComponent(QDRANT_COLLECTION)}`;
  await qdrantRequest("DELETE", collectionPath, null, true);
  qdrantCollectionReady = false;
  vectorSignatureCache.clear();
  await ensureQdrantCollection();
}

async function geminiRequest(endpoint, body) {
  // Send a request to Gemini and return the parsed JSON response.
  const base = GEMINI_BASE_URL.replace(/\/+$/, "");

  const url =
    `${base}${endpoint}?key=${encodeURIComponent(GEMINI_API_KEY)}`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(
      `Gemini ${endpoint} failed (${response.status}): ${text}`
    );
  }

  return response.json();
}

async function createEmbedding(text) {
  // Generate an embedding vector from normalized movie text.
  const normalized = normalizeTextForEmbedding(text);

  const data = await geminiRequest(
    `/models/${GEMINI_EMBEDDING_MODEL}:embedContent`,
    {
      content: {
        parts: [
          {
            text: normalized
          }
        ]
      },
      task_type: GEMINI_EMBEDDING_TASK_TYPE,
      output_dimensionality: GEMINI_EMBEDDING_DIMENSION
    }
  );

  const vector = data?.embedding?.values;

  if (!Array.isArray(vector) || vector.length === 0) {
    throw new Error(
      "Gemini embedding response did not contain a valid vector."
    );
  }

  if (vector.length !== GEMINI_EMBEDDING_DIMENSION) {
    throw new Error(
      `Gemini returned ${vector.length} dimensions, but GEMINI_EMBEDDING_DIMENSION is ${GEMINI_EMBEDDING_DIMENSION}.`
    );
  }

  return vector;
}

function extractGeminiText(responseJson) {
  // Pull text content out of the Gemini response structure.
  const candidates = responseJson?.candidates || [];

  const parts = [];

  for (const candidate of candidates) {
    const contentParts = candidate?.content?.parts || [];

    for (const part of contentParts) {
      if (typeof part?.text === "string" && part.text.trim()) {
        parts.push(part.text.trim());
      }
    }
  }

  return parts.join("\n").trim();
}

function cleanPlainRecommendationText(text) {
  // Remove markdown-like decorations from Gemini recommendation text.
  return String(text || "")
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*[-*]+(\s+|$)/, "")
        .replace(/^\s*\d+[.)]\s+/, "")
        .replace(/\*\*/g, "")
        .replace(/\*/g, "")
        .trim()
    )
    .filter(Boolean)
    .join("\n");
}

async function generateRagNarrative(targetMovie, recommendations) {
  // Generate a short natural-language explanation for the recommendation list.
  if (!GEMINI_API_KEY) return "";
  if (!recommendations.length) return "";

  const compactTarget = {
    title: targetMovie.title,
    genres: targetMovie.genres,
    keywords: targetMovie.keywords?.slice(0, 10),
    summary: targetMovie.summary,
    score: targetMovie.userScore,
    format: targetMovie.format
  };
  const compactRecommendations = recommendations.map((movie) => ({
    title: movie.title,
    genres: movie.genres,
    keywords: movie.keywords?.slice(0, 8),
    summary: movie.summary,
    score: movie.userScore,
    vectorScore: Number(movie.vectorScore || 0).toFixed(4),
    rerankScore: Number(movie.rerankScore || 0).toFixed(4)
  }));

  const prompt = [
    "You are a movie recommendation explainer writing plain interface text.",
    "Do not use markdown, bullets, asterisks, numbering, headings, emojis, or special decorative characters.",
    "Write one short paragraph of at most 90 words explaining why these recommendations fit.",
    "Then write one compact plain-text sentence per recommendation, separated by line breaks only.",
    "Each recommendation sentence must be at most 16 words and must not start with punctuation or a number.",
    "",
    `TARGET:\n${JSON.stringify(compactTarget, null, 2)}`,
    `RECOMMENDATIONS:\n${JSON.stringify(compactRecommendations, null, 2)}`
  ].join("\n");

  const response = await geminiRequest(
    `/models/${GEMINI_RAG_MODEL}:generateContent`,
    {
      contents: [
        {
          parts: [
            {
              text: prompt
            }
          ]
        }
      ],
      generationConfig: {
        maxOutputTokens: 280,
        temperature: 0.7
      }
    }
);

  return cleanPlainRecommendationText(extractGeminiText(response));
}

async function upsertMovieVector(movie) {
  // Insert or update a movie vector in Qdrant if the record changed.
  await ensureQdrantCollection();

  const record = sanitizeMovieRecord(movie);
  const signature = buildVectorSignature(record);
  const cacheKey = String(record.id);
  if (vectorSignatureCache.get(cacheKey) === signature) {
    return { skipped: true };
  }

  const embeddingDoc = buildEmbeddingDocument(record);
  const vector = await createEmbedding(embeddingDoc);

  const payload = {
    movieRecordId: record.id,
    tmdbId: record.tmdbId,
    title: record.title,
    originalTitle: record.originalTitle,
    format: record.format,
    genres: record.genres,
    keywords: record.keywords,
    directors: record.directors,
    topCast: record.topCast,
    alternativeTitles: record.alternativeTitles,
    franchise: record.franchise,
    summary: record.summary,
    userScore: record.userScore,
    voteCount: record.voteCount,
    posterUrl: record.posterUrl,
    releaseDate: record.releaseDate,
    language: record.language,
    runtimeMinutes: record.runtimeMinutes
  };

  await qdrantRequest(
    "PUT",
    `/collections/${encodeURIComponent(QDRANT_COLLECTION)}/points?wait=true`,
    {
      points: [
        {
          id: createStablePointId(record.id),
          vector,
          payload
        }
      ]
    }
  );

  vectorSignatureCache.set(cacheKey, signature);
  return { skipped: false };
}

async function deleteMovieVector(movieId) {
  if (!isRagConfigured()) {
    return { skipped: true };
  }

  await ensureQdrantCollection();
  await qdrantRequest(
    "POST",
    `/collections/${encodeURIComponent(QDRANT_COLLECTION)}/points/delete?wait=true`,
    {
      points: [createStablePointId(movieId)]
    }
  );

  vectorSignatureCache.delete(String(movieId));
  return { skipped: false };
}

async function syncLibraryVectors(movies, options = {}) {
  const force = Boolean(options.force);
  if (!isRagConfigured()) {
    throw new Error("RAG is not configured. Add GEMINI_API_KEY and QDRANT_URL to backend/.env.");
  }

  await ensureQdrantCollection();
  let indexed = 0;
  let skipped = 0;

  for (const rawMovie of movies || []) {
    const movie = sanitizeMovieRecord(rawMovie);
    if (!movie.id) continue;

    if (force) {
      vectorSignatureCache.delete(movie.id);
    }
    const result = await upsertMovieVector(movie);
    if (result.skipped) skipped += 1;
    else indexed += 1;
  }
  return { indexed, skipped };
}

function rerankCandidates(targetMovie, rawSearchResults) {
  const candidates = (rawSearchResults || [])
    .map((item) => {
      const rawPayload = item.payload || {};
      const payload = sanitizeMovieRecord(rawPayload);
      payload.id = String(rawPayload.movieRecordId || rawPayload.id || payload.id || item.id || "");
      payload.vectorScore = Number(item.score || 0);

      const genreOverlap = jaccardOverlap(targetMovie.genres, payload.genres);
      const keywordOverlap = jaccardOverlap(targetMovie.keywords, payload.keywords);
      const ratingAlignment = 1 - Math.min(1, Math.abs(Number(targetMovie.userScore || 0) - Number(payload.userScore || 0)) / 10);

      payload.rerankScore = payload.vectorScore * 0.7 + genreOverlap * 0.16 + keywordOverlap * 0.08 + ratingAlignment * 0.06;
      payload.reason = createHeuristicReason(targetMovie, payload);
      return payload;
    })
    .filter((movie) => movie.id && movie.id !== targetMovie.id);

  return candidates
    .sort((a, b) => Number(b.rerankScore || 0) - Number(a.rerankScore || 0))
    .slice(0, Math.max(1, RAG_RETURN_K));
}

async function qdrantSimilaritySearchByPointId(targetMovieId, limit) {
  const result = await qdrantRequest("POST", `/collections/${encodeURIComponent(QDRANT_COLLECTION)}/points/query`, {
    query: createStablePointId(targetMovieId),
    with_payload: true,
    with_vector: false,
    limit,
    filter: {
      must_not: [
        {
          key: "movieRecordId",
          match: { value: targetMovieId }
        }
      ]
    }
  });

  const points = Array.isArray(result?.result?.points)
    ? result.result.points
    : Array.isArray(result?.result)
      ? result.result
      : [];
  return points;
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

  const altMatch = matches.find((entry) => entry.hasMatch);
  return altMatch ? altMatch.item : null;
}

async function tmdbMovieDetails(movieId) {
  const url = new URL(`${TMDB_BASE_URL}/movie/${movieId}`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  url.searchParams.set("append_to_response", "keywords,credits,alternative_titles");
  return fetchJson(url.toString());
}

async function buildMovieRecord(movieId, fallbackTitle = "", format = "Unknown") {
  const details = await tmdbMovieDetails(movieId);

  const keywordObjects =
    details?.keywords?.keywords && Array.isArray(details.keywords.keywords)
      ? details.keywords.keywords
      : [];
  const keywords = dedupeStrings(keywordObjects.map((k) => k?.name));
  const genres = dedupeStrings((details.genres || []).map((g) => g?.name));

  const directors = dedupeStrings(
    (details?.credits?.crew || []).filter((c) => c?.job === "Director").map((c) => c?.name)
  );
  const topCast = dedupeStrings((details?.credits?.cast || []).slice(0, 6).map((c) => c?.name));
  const alternativeTitles = dedupeStrings((details?.alternative_titles?.titles || []).map((x) => x?.title));
  const collection = details?.belongs_to_collection || null;
  const franchise = collection?.id && collection?.name
    ? {
        tmdbId: Number(collection.id),
        name: String(collection.name),
        posterUrl: collection.poster_path ? `${TMDB_IMAGE_BASE_URL}${collection.poster_path}` : null,
        backdropUrl: collection.backdrop_path ? `${TMDB_IMAGE_BASE_URL}${collection.backdrop_path}` : null
      }
    : null;

  const record = sanitizeMovieRecord({
    id: `${details.id}-${normalizeFormat(format).toLowerCase()}`,
    tmdbId: details.id,
    title: details.title || fallbackTitle,
    originalTitle: details.original_title || details.title || fallbackTitle,
    format: normalizeFormat(format),
    genres,
    keywords,
    directors,
    topCast,
    alternativeTitles,
    franchise,
    summary: details.overview || "",
    userScore: Number(details.vote_average || 0),
    voteCount: Number(details.vote_count || 0),
    posterUrl: details.poster_path ? `${TMDB_IMAGE_BASE_URL}${details.poster_path}` : null,
    releaseDate: details.release_date || null,
    language: details.original_language || null,
    runtimeMinutes: Number(details.runtime || 0)
  });

  return record;
}

// API routes for health checks and movie library operations.
// Public API endpoints for health, movie management, and recommendation search.
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    ragConfigured: isRagConfigured(),
    qdrantCollection: QDRANT_COLLECTION
  });
});

app.get("/api/movies", async (_req, res) => {
  try {
    const db = await readDb();
    const movies = [...db.movies].map(sanitizeMovieRecord).sort(byAlphabeticalTitle);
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

    // Keep vector DB in sync when RAG is configured.
    if (isRagConfigured()) {
      await upsertMovieVector(record);
    }

    return res.json({ movie: sanitizeMovieRecord(record), total: sanitizedMovies.length });
  } catch (error) {
    return res.status(500).json({ error: String(error.message || error) });
  }
});

app.post("/api/movies/refresh-metadata", async (req, res) => {
  try {
    const syncVectors = parseBoolean(req.body?.syncVectors, true);
    const db = await readDb();
    const refreshed = [];

    for (const movie of db.movies) {
      if (!movie.tmdbId) {
        refreshed.push(sanitizeMovieRecord(movie));
        continue;
      }
      const record = await buildMovieRecord(movie.tmdbId, movie.title, movie.format);
      refreshed.push(record);
    }

    const sanitizedMovies = refreshed.map(sanitizeMovieRecord).sort(byAlphabeticalTitle);
    await writeDb({ movies: sanitizedMovies });

    let vectorSync = null;
    if (syncVectors && isRagConfigured()) {
      vectorSync = await syncLibraryVectors(sanitizedMovies, { force: true });
    }

    return res.json({
      ok: true,
      updated: sanitizedMovies.length,
      vectorSync
    });
  } catch (error) {
    return res.status(500).json({ error: String(error.message || error) });
  }
});

app.delete("/api/movies/:movieId", async (req, res) => {
  try {
    const movieId = String(req.params.movieId || "").trim();
    if (!movieId) {
      return res.status(400).json({ error: "Movie id is required." });
    }

    const db = await readDb();
    const movies = db.movies.map(sanitizeMovieRecord);
    const movieToDelete = movies.find((movie) => movie.id === movieId);
    if (!movieToDelete) {
      return res.status(404).json({ error: `Movie not found: ${movieId}` });
    }

    const remainingMovies = movies.filter((movie) => movie.id !== movieId).sort(byAlphabeticalTitle);
    await writeDb({ movies: remainingMovies });
    vectorSignatureCache.delete(movieId);

    let vectorDelete = { skipped: true };
    let vectorDeleteError = null;
    if (isRagConfigured()) {
      try {
        vectorDelete = await deleteMovieVector(movieId);
      } catch (error) {
        vectorDeleteError = String(error.message || error);
      }
    }

    return res.json({
      ok: true,
      deleted: movieToDelete,
      total: remainingMovies.length,
      vectorDelete,
      vectorDeleteError
    });
  } catch (error) {
    return res.status(500).json({ error: String(error.message || error) });
  }
});

app.post("/api/rag/reindex", async (req, res) => {
  try {
    if (!isRagConfigured()) {
      return res.status(503).json({
        error: "RAG is not configured. Add GEMINI_API_KEY and QDRANT_URL in backend/.env."
      });
    }

    const force = parseBoolean(req.body?.force, false);
    const recreateCollection = parseBoolean(req.body?.recreateCollection, false);
    if (recreateCollection) {
      await recreateQdrantCollection();
    }

    const db = await readDb();
    const result = await syncLibraryVectors(db.movies, { force });
    return res.json({
      ok: true,
      collection: QDRANT_COLLECTION,
      embeddingDimension: GEMINI_EMBEDDING_DIMENSION,
      ...result
    });
  } catch (error) {
    return res.status(500).json({ error: String(error.message || error) });
  }
});

app.get("/api/movies/:movieId/recommendations", async (req, res) => {
  try {
    if (!isRagConfigured()) {
      return res.status(503).json({
        error: "RAG is not configured. Set GEMINI_API_KEY and QDRANT_URL in backend/.env."
      });
    }

    const movieId = String(req.params.movieId || "");
    const requestedLimit = Number(req.query.limit || RAG_RETURN_K);
    const limit = Math.min(12, Math.max(1, requestedLimit));

    const db = await readDb();
    const movies = db.movies.map(sanitizeMovieRecord);
    const targetMovie = movies.find((m) => String(m.id) === movieId);
    if (!targetMovie) {
      return res.status(404).json({ error: `Movie not found: ${movieId}` });
    }

    await syncLibraryVectors(movies, { force: false });

    const vectorResults = await qdrantSimilaritySearchByPointId(targetMovie.id, Math.max(RAG_VECTOR_TOP_K, limit + 4));
    const reranked = rerankCandidates(targetMovie, vectorResults).slice(0, limit);
    const ragNarrative = await generateRagNarrative(targetMovie, reranked);

    return res.json({
      target: targetMovie,
      recommendations: reranked,
      ragNarrative,
      pipeline: {
        collection: QDRANT_COLLECTION,
        embeddingModel: GEMINI_EMBEDDING_MODEL,
        embeddingDimension: GEMINI_EMBEDDING_DIMENSION,
        llmModel: GEMINI_RAG_MODEL,
        initialCandidates: vectorResults.length,
        returned: reranked.length
      }
    });
  } catch (error) {
    return res.status(500).json({ error: String(error.message || error) });
  }
});

app.listen(PORT, () => {
  console.log(`Backend API running on http://localhost:${PORT}`);
});
