<script setup lang="ts">
import { useRoute } from 'vue-router';

const route = useRoute();

// Placeholder tasks from the prototype.
const tasks = [
  { id: 1, title: 'Write the brief', done: true },
  { id: 2, title: 'Review designs', done: false },
];
</script>

<template>
  <h1>Project {{ route.params.id }}</h1>
  <ul>
    <li v-for="task in tasks" :key="task.id">
      <input type="checkbox" :checked="task.done" disabled />
      {{ task.title }}
    </li>
  </ul>
</template>
