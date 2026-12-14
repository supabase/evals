<script setup lang="ts">
import { useRoute } from 'vue-router';
import TaskItem from '../components/TaskItem.vue';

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
    <TaskItem v-for="task in tasks" :key="task.id" :task="task" />
  </ul>
</template>
