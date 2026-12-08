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
      <RouterLink to="/team">Team</RouterLink>
    </nav>
    <main>
      <!-- Pages stay alive, so going to Team and back keeps the project page as it was. -->
      <RouterView v-slot="{ Component }">
        <KeepAlive>
          <component :is="Component" />
        </KeepAlive>
      </RouterView>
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
