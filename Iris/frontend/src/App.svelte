<script>
  const API_BASE_URL = "http://localhost:8787";

  let movies = [];
  let selectedMovie = null;
  let loading = true;
  let error = "";

  let query = "";
  let selectedGenres = [];
  let minRating = 0;

  const parseQuery = (raw) => {
    const tokens = raw.split(/\s+/).filter(Boolean);
    const parsed = {
      free: [],
      genres: [],
      keywords: [],
      minRatingFromQuery: null,
      maxRatingFromQuery: null,
      format: null
    };

    for (const token of tokens) {
      if (token.toLowerCase().startsWith("genre:")) {
        parsed.genres.push(token.slice(6).toLowerCase());
      } else if (token.toLowerCase().startsWith("keyword:")) {
        parsed.keywords.push(token.slice(8).toLowerCase());
      } else if (token.toLowerCase().startsWith("format:")) {
        parsed.format = token.slice(7).toLowerCase();
      } else if (/^rating>\d+(\.\d+)?$/i.test(token)) {
        parsed.minRatingFromQuery = Number(token.split(">")[1]);
      } else if (/^rating<\d+(\.\d+)?$/i.test(token)) {
        parsed.maxRatingFromQuery = Number(token.split("<")[1]);
      } else {
        parsed.free.push(token.toLowerCase());
      }
    }

    return parsed;
  };

  async function loadMovies() {
    loading = true;
    error = "";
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

  function formatYear(dateValue) {
    if (!dateValue) return "Unknown year";
    const d = new Date(dateValue);
    if (Number.isNaN(d.getTime())) return "Unknown year";
    return String(d.getUTCFullYear());
  }

  function formatScore(score) {
    return Number(score || 0).toFixed(1);
  }

  function shortOverview(text) {
    const source = String(text || "").trim();
    if (!source) return "No summary available.";
    if (source.length <= 260) return source;
    return `${source.slice(0, 257)}...`;
  }

  $: parsed = parseQuery(query);

  $: genresFromMovies = [...new Set(movies.flatMap((m) => m.genres || []))].sort((a, b) => a.localeCompare(b));

  $: filteredMovies = movies.filter((movie) => {
    const movieGenres = (movie.genres || []).map((g) => g.toLowerCase());
    const movieName = String(movie.title || "").toLowerCase();
    const movieFormat = String(movie.format || "").toLowerCase();
    const movieKeywords = (movie.keywords || []).map((k) => String(k).toLowerCase());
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
    .slice(0, 18);

  $: recentMovies = [...filteredMovies]
    .filter((m) => m.releaseDate)
    .sort((a, b) => String(b.releaseDate).localeCompare(String(a.releaseDate)))
    .slice(0, 18);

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

  $: featuredMovie = selectedMovie || alphabeticalMovies[0] || null;

  loadMovies();
</script>

<main class="min-h-screen bg-stream text-slate-100">
  <div class="mx-auto max-w-[1700px] px-4 pb-10 pt-5 md:px-8">
    <header class="sticky top-3 z-40 mb-5 rounded-2xl border border-blue-300/10 bg-slate-950/70 px-4 py-3 shadow-xl backdrop-blur-lg">
      <div class="flex flex-wrap items-center gap-3">
        <div class="flex items-center gap-3 pr-2">
          <div class="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-500/80 text-sm font-bold text-white shadow-lg shadow-blue-900/50">
            MV
          </div>
          <p class="text-lg font-semibold tracking-wide text-blue-50">MovieVault</p>
        </div>

        <nav class="hidden items-center gap-1 rounded-full bg-slate-900/60 p-1 md:flex">
          <button class="rounded-full bg-blue-500/25 px-4 py-2 text-sm font-medium text-blue-100">Home</button>
          <button class="rounded-full px-4 py-2 text-sm text-slate-300 hover:bg-slate-800/80">Movies</button>
          <button class="rounded-full px-4 py-2 text-sm text-slate-300 hover:bg-slate-800/80">Library</button>
        </nav>

        <div class="relative min-w-[240px] flex-1">
          <span class="pointer-events-none absolute left-3 top-2.5 text-slate-400">Search</span>
          <input
            class="w-full rounded-full border border-blue-300/20 bg-slate-900/70 py-2 pl-16 pr-4 text-sm text-slate-100 outline-none transition focus:border-blue-300/60 focus:bg-slate-900"
            placeholder='genre:Action keyword:spy rating>7 format:blu-ray title'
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

        <div class="rounded-2xl border border-blue-300/10 bg-slate-900/60 p-3">
          <p class="text-xs uppercase tracking-widest text-blue-200/70">Query Syntax</p>
          <p class="mt-2 text-xs text-slate-300">genre:Drama keyword:heist rating&gt;7 format:dvd</p>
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
                {#each featuredMovie?.genres || [] as genre}
                  <span class="rounded-full border border-blue-300/20 bg-blue-500/20 px-3 py-1 text-xs text-blue-100">{genre}</span>
                {/each}
              </div>
            </div>
          </div>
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
            <div class="flex gap-3 overflow-x-auto pb-2 no-scrollbar">
              {#each row.movies as movie (movie.id)}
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
        {/each}

        <section>
          <div class="mb-3 flex items-end justify-between">
            <h2 class="text-xl font-semibold text-blue-50">A-Z Library</h2>
            <p class="text-xs text-slate-400">Alphabetical register</p>
          </div>
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
            {#each alphabeticalMovies as movie (movie.id)}
              <button
                class={`rounded-xl border px-3 py-3 text-left text-sm transition ${
                  selectedMovie?.id === movie.id
                    ? "border-blue-300/70 bg-blue-500/20 text-blue-50"
                    : "border-blue-300/10 bg-slate-900/60 text-slate-200 hover:border-blue-300/40 hover:bg-slate-800/80"
                }`}
                on:click={() => (selectedMovie = movie)}
              >
                <p class="truncate font-medium">{movie.title}</p>
                <p class="mt-1 text-xs text-slate-400">{movie.format} | {formatScore(movie.userScore)}</p>
              </button>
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
