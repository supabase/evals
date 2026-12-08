<script setup lang="ts">
const projects = [
  { id: 1, name: 'Website redesign' },
  { id: 2, name: 'Mobile app' },
  { id: 3, name: 'Marketing launch' },
];
</script>

<template>
  <div class="layout">
    <nav>
      <RouterLink v-for="project in projects" :key="project.id" :to="`/projects/${project.id}`">
        {{ project.name }}
      </RouterLink>
    </nav>
    <main>
      <RouterView />
    </main>
  </div>
</template>

<style>
.layout {
  display: flex;
  gap: 2rem;
}
nav {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
</style>
