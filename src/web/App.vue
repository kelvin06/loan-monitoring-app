<script setup lang="ts">
// A plain "#main" link would add a history entry, so the focus is moved by hand.
function skipToContent() {
  document.querySelector('h1')?.focus()
}
</script>

<template>
  <a class="skip" href="#main" @click.prevent="skipToContent">Skip to content</a>
  <header class="top">
    <div class="top-in">
      <RouterLink class="brand" to="/">Loan App</RouterLink>
    </div>
  </header>
  <main id="main" class="stack">
    <RouterView />
  </main>
</template>
