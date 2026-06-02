<script>
  // Base URL for the backend API used by the client.
  const API_BASE_URL = "http://localhost:8787";

  // Application state variables.
  let movies = [];
  let selectedMovie = null;
  let loading = true;
  let error = "";

  let query = "";
  let selectedGenres = [];
  let minRating = 0;

  let recommendations = [];
  let recommendationsLoading = false;
  let recommendationsError = "";
  let ragNarrative = "";
  let ragPipeline = null;
  let lastRecommendationMovieId = "";
  let recommendationRequestSeq = 0;
  let deletingMovieId = "";

  // Parse a search string into structured filter tokens.
  const parseQuery = (raw) => {
    const tokens = raw.match(/"[^"]+"|\S+/g) || [];
    const parsed = {
      free: [],
      genres: [],
      keywords: [],
      franchises: [],
      minRatingFromQuery: null,
      maxRatingFromQuery: null,
      format: null
    };

    const stripQuotes = (value) => String(value || "").replace(/^"|"$/g, "").trim();
    const isControlToken = (value) =>
      /^(genre|keyword|format|franchise):/i.test(value) || /^rating[<>]\d+(\.\d+)?$/i.test(value);

    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      const lower = token.toLowerCase();

      if (token.toLowerCase().startsWith("genre:")) {
        let value = token.slice(6);
        if (!value && tokens[i + 1] && !isControlToken(tokens[i + 1])) {
          value = tokens[++i];
        }
        if (value) parsed.genres.push(stripQuotes(value).toLowerCase());
      } else if (token.toLowerCase().startsWith("keyword:")) {
        let value = token.slice(8);
        if (!value && tokens[i + 1] && !isControlToken(tokens[i + 1])) {
          value = tokens[++i];
        }
        if (value) parsed.keywords.push(stripQuotes(value).toLowerCase());
      } else if (lower.startsWith("franchise:")) {
        const values = [];
        const inline = token.slice(10);
        if (inline) values.push(inline);

        while (tokens[i + 1] && !isControlToken(tokens[i + 1]) && values.length < 5) {
          values.push(tokens[++i]);
        }

        const value = stripQuotes(values.join(" "));
        if (value) parsed.franchises.push(value);
      } else if (token.toLowerCase().startsWith("format:")) {
        let value = token.slice(7);
        if (!value && tokens[i + 1] && !isControlToken(tokens[i + 1])) {
          value = tokens[++i];
        }
        if (value) parsed.format = stripQuotes(value).toLowerCase();
      } else if (/^rating>\d+(\.\d+)?$/i.test(token)) {
        parsed.minRatingFromQuery = Number(token.split(">")[1]);
      } else if (/^rating<\d+(\.\d+)?$/i.test(token)) {
        parsed.maxRatingFromQuery = Number(token.split("<")[1]);
      } else {
        parsed.free.push(stripQuotes(token).toLowerCase());
      }
    }

    return parsed;
  };

  // Load the current movie library from the backend.
  async function loadMovies() {
    loading = true;
    error = "";
    lastRecommendationMovieId = "";
    try {
      const response = await fetch(`${API_BASE_URL}/api/movies`);
      const data = await response.json();
      movies = Array.isArray(data.movies) ? data.movies : [];
      movies = movies.sort((a, b) => String(a.title).localeCompare(String(b.title), undefined, { sensitivity: "base" }));
    } catch (err) {
      error = String(err.message || err);
    } finally {
      loading = false;
    }
  }

  // Fetch recommendations for a selected movie, canceling stale requests.
  async function loadRecommendationsForMovie(movieId) {
    if (!movieId) return;
    const seq = ++recommendationRequestSeq;
    recommendationsLoading = true;
    recommendationsError = "";

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/movies/${encodeURIComponent(movieId)}/recommendations?limit=6`
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || `Failed to load recommendations (${response.status}).`);
      }

      if (seq !== recommendationRequestSeq) return;
      recommendations = Array.isArray(data.recommendations) ? data.recommendations : [];
      ragNarrative = String(data.ragNarrative || "");
      ragPipeline = data.pipeline || null;
      lastRecommendationMovieId = movieId;
    } catch (err) {
      if (seq !== recommendationRequestSeq) return;
      recommendations = [];
      ragNarrative = "";
      ragPipeline = null;
      recommendationsError = String(err.message || err);
      lastRecommendationMovieId = movieId;
    } finally {
      if (seq === recommendationRequestSeq) {
        recommendationsLoading = false;
      }
    }
  }

  function toggleGenre(genre) {
    if (selectedGenres.includes(genre)) {
      selectedGenres = selectedGenres.filter((g) => g !== genre);
    } else {
      selectedGenres = [...selectedGenres, genre];
    }
  }

  function resetFilters() {
    query = "";
    selectedGenres = [];
    minRating = 0;
  }

  async function deleteMovie(movie, event = null) {
    event?.stopPropagation?.();
    if (!movie?.id || deletingMovieId) return;

    const confirmed = window.confirm(`Delete "${movie.title}" from your movie register?`);
    if (!confirmed) return;

    deletingMovieId = movie.id;
    error = "";

    try {
      const response = await fetch(`${API_BASE_URL}/api/movies/${encodeURIComponent(movie.id)}`, {
        method: "DELETE"
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || `Failed to delete movie (${response.status}).`);
      }

      movies = movies.filter((item) => item.id !== movie.id);
      if (selectedMovie?.id === movie.id) {
        selectedMovie = movies[0] || null;
        lastRecommendationMovieId = "";
        recommendations = [];
        ragNarrative = "";
        ragPipeline = null;
      }
      if (data?.vectorDeleteError) {
        error = `Movie deleted, but vector cleanup reported: ${data.vectorDeleteError}`;
      }
    } catch (err) {
      error = String(err.message || err);
    } finally {
      deletingMovieId = "";
    }
  }

  function formatYear(dateValue) {
    if (!dateValue) return "Unknown year";
    const d = new Date(dateValue);
    if (Number.isNaN(d.getTime())) return "Unknown year";
    return String(d.getUTCFullYear());
  }

  // Format numeric scores consistently for display.
  function formatScore(score) {
    return Number(score || 0).toFixed(1);
  }

  // Truncate long summaries for the featured movie card.
  function shortOverview(text) {
    const source = String(text || "").trim();
    if (!source) return "No summary available.";
    if (source.length <= 260) return source;
    return `${source.slice(0, 257)}...`;
  }

  // Normalize franchise text for consistent search matching.
  function normalizeFranchiseSearch(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/\b(collection|franchise|saga|series)\b/g, "")
      .replace(/[^a-z0-9]+/g, "")
      .trim();
  }

  $: parsed = parseQuery(query);

  // Compute the list of available genres from loaded movies.
  $: genresFromMovies = [...new Set(movies.flatMap((m) => m.genres || []))].sort((a, b) => a.localeCompare(b));

  // Apply all active filters to the movie collection.
  $: filteredMovies = movies.filter((movie) => {
    const movieGenres = (movie.genres || []).map((g) => g.toLowerCase());
    const movieName = String(movie.title || "").toLowerCase();
    const movieFormat = String(movie.format || "").toLowerCase();
    const movieKeywords = (movie.keywords || []).map((k) => String(k).toLowerCase());
    const movieFranchise = normalizeFranchiseSearch(movie.franchise?.name || "");
    const rating = Number(movie.userScore || 0);

    if (rating < Number(minRating || 0)) return false;
    if (parsed.minRatingFromQuery !== null && rating <= parsed.minRatingFromQuery) return false;
    if (parsed.maxRatingFromQuery !== null && rating >= parsed.maxRatingFromQuery) return false;

    if (selectedGenres.length > 0) {
      const selected = selectedGenres.map((g) => g.toLowerCase());
      if (!selected.every((g) => movieGenres.includes(g))) return false;
    }

    if (parsed.genres.length > 0) {
      if (!parsed.genres.every((g) => movieGenres.includes(g))) return false;
    }

    if (parsed.format) {
      if (!movieFormat.includes(parsed.format)) return false;
    }

    if (parsed.keywords.length > 0) {
      if (!parsed.keywords.every((k) => movieKeywords.some((mk) => mk.includes(k)))) return false;
    }

    if (parsed.franchises.length > 0) {
      if (!parsed.franchises.every((f) => movieFranchise.includes(normalizeFranchiseSearch(f)))) return false;
    }

    if (parsed.free.length > 0) {
      if (!parsed.free.every((token) => movieName.includes(token))) return false;
    }

    return true;
  });

  $: alphabeticalMovies = [...filteredMovies].sort((a, b) =>
    String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base" })
  );

  $: topRatedMovies = [...filteredMovies]
    .sort((a, b) => Number(b.userScore || 0) - Number(a.userScore || 0))
    .slice(0, 8);

  $: recentMovies = [...filteredMovies]
    .filter((m) => m.releaseDate)
    .sort((a, b) => String(b.releaseDate).localeCompare(String(a.releaseDate)))
    .slice(0, 8);

  $: genreRows = genresFromMovies
    .map((genre) => ({
      genre,
      movies: filteredMovies.filter((movie) => (movie.genres || []).includes(genre))
    }))
    .filter((row) => row.movies.length > 0)
    .sort((a, b) => b.movies.length - a.movies.length || a.genre.localeCompare(b.genre))
    .slice(0, 8);

  $: if (selectedMovie && !alphabeticalMovies.find((m) => m.id === selectedMovie.id)) {
    selectedMovie = alphabeticalMovies[0] || null;
  }

  $: if (!selectedMovie && alphabeticalMovies.length > 0) {
    selectedMovie = alphabeticalMovies[0];
  }

  // Always highlight the selected movie or fall back to the first result.
  $: featuredMovie = selectedMovie || alphabeticalMovies[0] || null;

  // Automatically refresh recommendations when the selected movie changes.
  $: if (selectedMovie?.id && selectedMovie.id !== lastRecommendationMovieId) {
    loadRecommendationsForMovie(selectedMovie.id);
  }

  // Reset recommendation state when no movie is selected.
  $: if (!selectedMovie) {
    recommendations = [];
    recommendationsLoading = false;
    recommendationsError = "";
    ragNarrative = "";
    ragPipeline = null;
  }

  // Initial fetch of the movie library on load.
  loadMovies();
</script>

<main class="min-h-screen bg-stream text-slate-100">
  <div class="mx-auto max-w-[1700px] px-4 pb-10 pt-5 md:px-8">
    <header class="sticky top-3 z-40 mb-5 rounded-2xl border border-blue-300/10 bg-slate-950/70 px-4 py-3 shadow-xl backdrop-blur-lg">
      <div class="flex flex-wrap items-center gap-3">

        <div class="relative min-w-[240px] flex-1">
          <span class="pointer-events-none absolute left-3 top-2.5 text-slate-400">Search</span>
          <input
            class="w-full rounded-full border border-blue-300/20 bg-slate-900/70 py-2 pl-16 pr-4 text-sm text-slate-100 outline-none transition focus:border-blue-300/60 focus:bg-slate-900"
            placeholder='franchise: Star Wars genre:Action keyword:spy rating>7'
            bind:value={query}
          />
        </div>

        <div class="flex items-center gap-2">
          <button
            class="rounded-full border border-blue-300/20 bg-blue-500/20 px-4 py-2 text-sm font-medium text-blue-100 transition hover:bg-blue-500/35"
            on:click={loadMovies}
            disabled={loading}
          >
            {loading ? "Refreshing..." : "Refresh"}
          </button>
          <div class="rounded-full bg-slate-900/70 px-3 py-2 text-xs text-slate-300">
            {alphabeticalMovies.length} result{alphabeticalMovies.length === 1 ? "" : "s"}
          </div>
        </div>
      </div>
    </header>

    <div class="grid grid-cols-1 gap-5 xl:grid-cols-[290px,1fr]">
      <aside class="rounded-3xl border border-blue-300/15 bg-slate-950/60 p-4 shadow-2xl backdrop-blur-md xl:sticky xl:top-24 xl:h-[calc(100vh-8rem)] xl:overflow-y-auto">
        <div class="mb-4 flex items-center justify-between">
          <h2 class="text-lg font-semibold text-blue-100">Filters</h2>
          <button class="text-xs text-slate-300 hover:text-blue-100" on:click={resetFilters}>Reset</button>
        </div>

        <section class="mt-5">
          <div class="mb-2 flex items-center justify-between">
            <h3 class="text-sm font-semibold text-blue-100">Minimum Rating</h3>
            <span class="text-xs text-slate-300">{Number(minRating).toFixed(1)} / 10</span>
          </div>
          <input type="range" min="0" max="10" step="0.1" bind:value={minRating} class="w-full accent-blue-400" />
        </section>

        <section class="mt-6">
          <h3 class="mb-3 text-sm font-semibold text-blue-100">Genres</h3>
          <div class="space-y-2">
            {#each genresFromMovies as genre}
              <button
                class={`w-full rounded-xl border px-3 py-2 text-left text-sm transition ${
                  selectedGenres.includes(genre)
                    ? "border-blue-300/70 bg-blue-500/25 text-blue-50"
                    : "border-blue-300/10 bg-slate-900/50 text-slate-300 hover:border-blue-300/40 hover:bg-slate-800/80"
                }`}
                on:click={() => toggleGenre(genre)}
              >
                {genre}
              </button>
            {/each}
            {#if genresFromMovies.length === 0}
              <p class="text-sm text-slate-400">No genres available.</p>
            {/if}
          </div>
        </section>
      </aside>

      <section class="space-y-6">
        <section class="relative overflow-hidden rounded-3xl border border-blue-300/20 bg-slate-900/80 shadow-[0_30px_80px_-35px_rgba(56,189,248,0.45)]">
          {#if featuredMovie?.posterUrl}
            <div
              class="absolute inset-0 bg-cover bg-center opacity-35"
              style={`background-image: url('${featuredMovie.posterUrl}')`}
            ></div>
          {/if}
          <div class="absolute inset-0 bg-gradient-to-r from-[#020617] via-[#020617]/95 to-[#020617]/45"></div>

          <div class="relative grid grid-cols-1 gap-5 p-6 md:grid-cols-[210px,1fr] md:p-10">
            <div class="overflow-hidden rounded-2xl border border-blue-200/20 bg-slate-900/70">
              {#if featuredMovie?.posterUrl}
                <img
                  src={featuredMovie.posterUrl}
                  alt={`Poster for ${featuredMovie.title}`}
                  class="h-full w-full object-cover"
                />
              {:else}
                <div class="flex h-[300px] items-center justify-center text-sm text-slate-300">No poster</div>
              {/if}
            </div>

            <div class="flex flex-col justify-center">
              <p class="text-xs uppercase tracking-[0.25em] text-blue-200/80">Featured From Your Library</p>
              <h1 class="mt-2 text-3xl font-semibold leading-tight text-white md:text-5xl">{featuredMovie?.title || "No title"}</h1>
              <p class="mt-3 text-sm text-blue-100/90 md:text-base">
                {featuredMovie?.format || "Format unknown"} | {formatYear(featuredMovie?.releaseDate)} | User score {formatScore(featuredMovie?.userScore)}
              </p>
              <p class="mt-4 max-w-3xl text-sm leading-relaxed text-slate-200 md:text-base">
                {shortOverview(featuredMovie?.summary)}
              </p>
              <div class="mt-5 flex flex-wrap gap-2">
                {#if featuredMovie?.franchise?.name}
                  <span class="rounded-full border border-cyan-300/30 bg-cyan-500/20 px-3 py-1 text-xs text-cyan-100">
                    {featuredMovie.franchise.name}
                  </span>
                {/if}
                {#each featuredMovie?.genres || [] as genre}
                  <span class="rounded-full border border-blue-300/20 bg-blue-500/20 px-3 py-1 text-xs text-blue-100">{genre}</span>
                {/each}
              </div>
              {#if featuredMovie?.id}
                <button
                  class="mt-6 inline-flex w-fit items-center gap-2 rounded-full border border-red-300/30 bg-red-500/10 px-4 py-2 text-sm font-medium text-red-100 transition hover:border-red-300/60 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                  on:click={(event) => deleteMovie(featuredMovie, event)}
                  disabled={deletingMovieId === featuredMovie.id}
                  title={`Delete ${featuredMovie.title}`}
                  aria-label={`Delete ${featuredMovie.title}`}
                >
                  <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M9 3h6l1 2h4v2H4V5h4l1-2Z" fill="currentColor" />
                    <path d="M6 9h12l-1 11H7L6 9Z" fill="currentColor" opacity="0.75" />
                    <path d="M10 11v7M14 11v7" stroke="#020617" stroke-width="1.6" stroke-linecap="round" />
                  </svg>
                  {deletingMovieId === featuredMovie.id ? "Deleting..." : "Delete"}
                </button>
              {/if}
            </div>
          </div>
        </section>

        <section class="rounded-3xl border border-blue-300/15 bg-slate-950/55 p-5 shadow-xl">
          <div class="mb-3 flex items-end justify-between">
            <h2 class="text-xl font-semibold text-blue-50">
              Recommendations
            </h2>
          </div>

          {#if recommendationsLoading}
            <p class="text-sm text-slate-300">Loading movie recommendations...</p>
          {:else if recommendationsError}
            <p class="rounded-xl border border-amber-300/30 bg-amber-500/10 p-3 text-sm text-amber-100">
              {recommendationsError}
            </p>
          {:else if recommendations.length === 0}
            <p class="text-sm text-slate-300">No recommendations available for this movie yet.</p>
          {:else}
            {#if ragNarrative}
              <div class="mb-4 rounded-2xl border border-blue-300/15 bg-blue-500/10 p-3 text-sm text-blue-100">
                {ragNarrative}
              </div>
            {/if}
            <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {#each recommendations as movie (movie.id)}
                <button
                  class="rounded-2xl border border-blue-300/20 bg-slate-900/70 p-3 text-left transition hover:border-blue-300/45 hover:bg-slate-800/85"
                  on:click={() => (selectedMovie = movies.find((m) => m.id === movie.id) || movie)}
                >
                  <div class="flex gap-3">
                    <div class="h-[120px] w-[80px] shrink-0 overflow-hidden rounded-lg bg-slate-800">
                      {#if movie.posterUrl}
                        <img src={movie.posterUrl} alt={`Poster for ${movie.title}`} class="h-full w-full object-cover" />
                      {:else}
                        <div class="flex h-full items-center justify-center text-[10px] text-slate-400">No poster</div>
                      {/if}
                    </div>
                    <div class="min-w-0 flex-1">
                      <p class="truncate text-sm font-semibold text-slate-100">{movie.title}</p>
                      <p class="mt-1 text-xs text-slate-400">
                        {formatYear(movie.releaseDate)} | {formatScore(movie.userScore)} | {movie.format}
                      </p>
                      <p class="mt-2 clamp-2 text-xs text-slate-300">
                        {(movie.genres || []).join(", ") || "No genres"}
                      </p>
                      <p class="mt-2 clamp-3 text-xs text-blue-100/90">
                        {movie.reason || "Semantic similarity match from your library."}
                      </p>
                    </div>
                  </div>
                </button>
              {/each}
            </div>
          {/if}
        </section>

        {#if topRatedMovies.length > 0}
          <section>
            <div class="mb-3 flex items-end justify-between">
              <h2 class="text-xl font-semibold text-blue-50">Top Rated</h2>
              <p class="text-xs text-slate-400">Sorted by user score</p>
            </div>
            <div class="flex gap-3 overflow-x-auto pb-2 no-scrollbar">
              {#each topRatedMovies as movie (movie.id)}
                <button
                  class={`group relative w-[170px] shrink-0 overflow-hidden rounded-2xl border bg-slate-900/70 text-left transition ${
                    selectedMovie?.id === movie.id
                      ? "border-blue-300/70 shadow-[0_0_0_1px_rgba(125,211,252,0.45)]"
                      : "border-blue-300/10 hover:border-blue-300/40"
                  }`}
                  on:click={() => (selectedMovie = movie)}
                >
                  <div class="aspect-[2/3] overflow-hidden bg-slate-800">
                    {#if movie.posterUrl}
                      <img
                        src={movie.posterUrl}
                        alt={`Poster for ${movie.title}`}
                        class="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
                      />
                    {:else}
                      <div class="flex h-full items-center justify-center text-xs text-slate-400">No poster</div>
                    {/if}
                  </div>
                  <div class="p-3">
                    <p class="truncate text-sm font-medium text-slate-100">{movie.title}</p>
                    <p class="mt-1 text-xs text-slate-400">{formatScore(movie.userScore)} | {movie.format}</p>
                  </div>
                </button>
              {/each}
            </div>
          </section>
        {/if}

        {#if recentMovies.length > 0}
          <section>
            <div class="mb-3 flex items-end justify-between">
              <h2 class="text-xl font-semibold text-blue-50">Recently Released</h2>
              <p class="text-xs text-slate-400">Sorted by release date</p>
            </div>
            <div class="flex gap-3 overflow-x-auto pb-2 no-scrollbar">
              {#each recentMovies as movie (movie.id)}
                <button
                  class={`group relative w-[170px] shrink-0 overflow-hidden rounded-2xl border bg-slate-900/70 text-left transition ${
                    selectedMovie?.id === movie.id
                      ? "border-blue-300/70 shadow-[0_0_0_1px_rgba(125,211,252,0.45)]"
                      : "border-blue-300/10 hover:border-blue-300/40"
                  }`}
                  on:click={() => (selectedMovie = movie)}
                >
                  <div class="aspect-[2/3] overflow-hidden bg-slate-800">
                    {#if movie.posterUrl}
                      <img
                        src={movie.posterUrl}
                        alt={`Poster for ${movie.title}`}
                        class="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
                      />
                    {:else}
                      <div class="flex h-full items-center justify-center text-xs text-slate-400">No poster</div>
                    {/if}
                  </div>
                  <div class="p-3">
                    <p class="truncate text-sm font-medium text-slate-100">{movie.title}</p>
                    <p class="mt-1 text-xs text-slate-400">{formatYear(movie.releaseDate)} | {movie.format}</p>
                  </div>
                </button>
              {/each}
            </div>
          </section>
        {/if}

        {#each genreRows as row (row.genre)}
          <section>
            <div class="mb-3 flex items-end justify-between">
              <h2 class="text-xl font-semibold text-blue-50">{row.genre}</h2>
              <p class="text-xs text-slate-400">{row.movies.length} title{row.movies.length === 1 ? "" : "s"}</p>
            </div>
            <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 2xl:grid-cols-8">
              {#each row.movies as movie (movie.id)}
                <button
                  class={`group relative overflow-hidden rounded-2xl border bg-slate-900/70 text-left transition ${
                    selectedMovie?.id === movie.id
                      ? "border-blue-300/70 shadow-[0_0_0_1px_rgba(125,211,252,0.45)]"
                      : "border-blue-300/10 hover:border-blue-300/40"
                  }`}
                  on:click={() => (selectedMovie = movie)}
                >
                  <div class="aspect-[2/3] overflow-hidden bg-slate-800">
                    {#if movie.posterUrl}
                      <img
                        src={movie.posterUrl}
                        alt={`Poster for ${movie.title}`}
                        class="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
                      />
                    {:else}
                      <div class="flex h-full items-center justify-center text-xs text-slate-400">No poster</div>
                    {/if}
                  </div>
                  <div class="p-3">
                    <p class="truncate text-sm font-medium text-slate-100">{movie.title}</p>
                    <p class="mt-1 text-xs text-slate-400">{formatScore(movie.userScore)} | {movie.format}</p>
                  </div>
                </button>
              {/each}
            </div>
          </section>
        {/each}

        <section>
          <div class="mb-3 flex items-end justify-between">
            <h2 class="text-xl font-semibold text-blue-50">A-Z Library</h2>
            <p class="text-xs text-slate-400">Alphabetical register</p>
          </div>
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
            {#each alphabeticalMovies as movie (movie.id)}
              <div
                class={`group flex items-center gap-2 rounded-xl border px-3 py-3 text-sm transition ${
                  selectedMovie?.id === movie.id
                    ? "border-blue-300/70 bg-blue-500/20 text-blue-50"
                    : "border-blue-300/10 bg-slate-900/60 text-slate-200 hover:border-blue-300/40 hover:bg-slate-800/80"
                }`}
              >
                <button class="min-w-0 flex-1 text-left" on:click={() => (selectedMovie = movie)}>
                  <p class="truncate font-medium">{movie.title}</p>
                  <p class="mt-1 text-xs text-slate-400">{movie.format} | {formatScore(movie.userScore)}</p>
                </button>
                <button
                  class="rounded-full border border-red-300/20 bg-red-500/10 p-2 text-red-100 opacity-80 transition hover:border-red-300/60 hover:bg-red-500/25 hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
                  on:click={(event) => deleteMovie(movie, event)}
                  disabled={Boolean(deletingMovieId) && deletingMovieId !== movie.id}
                  title={`Delete ${movie.title}`}
                  aria-label={`Delete ${movie.title}`}
                >
                  <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M9 3h6l1 2h4v2H4V5h4l1-2Z" fill="currentColor" />
                    <path d="M6 9h12l-1 11H7L6 9Z" fill="currentColor" opacity="0.75" />
                    <path d="M10 11v7M14 11v7" stroke="#020617" stroke-width="1.6" stroke-linecap="round" />
                  </svg>
                </button>
              </div>
            {/each}
            {#if alphabeticalMovies.length === 0}
              <p class="col-span-full rounded-xl border border-blue-300/10 bg-slate-900/60 p-4 text-sm text-slate-300">
                No movies match your current filters.
              </p>
            {/if}
          </div>
        </section>
      </section>
    </div>

    {#if error}
      <div class="mt-4 rounded-2xl border border-red-400/30 bg-red-950/40 p-3 text-sm text-red-200">{error}</div>
    {/if}
  </div>
</main>
