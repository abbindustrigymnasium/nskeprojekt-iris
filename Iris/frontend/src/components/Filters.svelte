<script>
  export let allGenres = [];
  export let selectedGenres = [];
  export let minRating = 0;
  export let query = "";

  function toggleGenre(name) {
    if (selectedGenres.includes(name)) {
      selectedGenres = selectedGenres.filter((g) => g !== name);
    } else {
      selectedGenres = [...selectedGenres, name];
    }
  }
</script>

<aside class="h-full rounded-2xl bg-slate-400/80 p-4 text-slate-900">
  <input
    class="w-full rounded-full border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-slate-500"
    placeholder='Search: "genre:Drama keyword:heist rating>7 movie name"'
    bind:value={query}
  />

  <section class="mt-6">
    <h2 class="text-2xl font-semibold">Genres</h2>
    <div class="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1">
      {#each allGenres as genre}
        <label class="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            class="h-4 w-4 accent-slate-700"
            checked={selectedGenres.includes(genre)}
            on:change={() => toggleGenre(genre)}
          />
          <span>{genre}</span>
        </label>
      {/each}
      {#if allGenres.length === 0}
        <p class="text-sm text-slate-700">No genres available yet.</p>
      {/if}
    </div>
  </section>

  <section class="mt-6">
    <h2 class="text-2xl font-semibold">Rating</h2>
    <div class="mt-3">
      <input type="range" min="0" max="10" step="0.1" class="w-full" bind:value={minRating} />
      <p class="mt-1 text-sm">Minimum: {Number(minRating).toFixed(1)}</p>
    </div>
  </section>
</aside>
