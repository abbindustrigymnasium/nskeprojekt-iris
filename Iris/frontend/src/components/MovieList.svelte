<script>
  export let movies = [];
  export let selectedMovieId = null;
  export let onSelect = () => {};
</script>

<section class="h-full rounded-2xl bg-slate-400/70 p-4">
  <h1 class="mb-3 text-lg font-semibold text-white">Movies ({movies.length})</h1>
  <ul class="h-[calc(100%-2.5rem)] space-y-1 overflow-y-auto pr-2 text-white">
    {#each movies as movie}
      <li>
        <button
          class={`w-full rounded px-2 py-1 text-left text-sm transition ${
            selectedMovieId === movie.id ? "bg-slate-700/80" : "hover:bg-slate-600/50"
          }`}
          on:click={() => onSelect(movie)}
        >
          {movie.title}
          <span class="ml-2 text-xs opacity-70">({movie.format})</span>
        </button>
      </li>
    {/each}
    {#if movies.length === 0}
      <li class="text-sm text-slate-100">No movies match your filter.</li>
    {/if}
  </ul>
</section>

