<script>
  export let movie = null;
</script>

<section class="h-full rounded-2xl bg-slate-600/80 p-5 text-slate-100">
  {#if !movie}
    <p class="text-sm">Select a movie to see details.</p>
  {:else}
    <div class="grid grid-cols-1 gap-4 md:grid-cols-[180px,1fr]">
      <div class="rounded-xl bg-slate-300/20 p-2">
        {#if movie.posterUrl}
          <img src={movie.posterUrl} alt={`Poster for ${movie.title}`} class="h-auto w-full rounded-lg" />
        {:else}
          <div class="flex h-64 items-center justify-center rounded-lg bg-slate-300/30 text-center text-sm">
            No poster
          </div>
        {/if}
      </div>

      <div>
        <h2 class="text-xl font-semibold">{movie.title}</h2>
        <p class="mt-1 text-sm opacity-90">
          {movie.format}
          {#if movie.releaseDate}
            · {movie.releaseDate}
          {/if}
        </p>
        <p class="mt-2 text-sm">User score: {Number(movie.userScore || 0).toFixed(1)} / 10</p>

        <div class="mt-4">
          <p class="text-sm font-semibold">Genres</p>
          <p class="text-sm opacity-90">{movie.genres?.join(", ") || "n/a"}</p>
        </div>

        <div class="mt-4">
          <p class="text-sm font-semibold">Keywords</p>
          <p class="text-sm opacity-90">{movie.keywords?.join(", ") || "n/a"}</p>
        </div>

        <div class="mt-4">
          <p class="text-sm font-semibold">Summary</p>
          <p class="text-sm leading-relaxed opacity-95">{movie.summary || "No summary available."}</p>
        </div>
      </div>
    </div>
  {/if}
</section>

