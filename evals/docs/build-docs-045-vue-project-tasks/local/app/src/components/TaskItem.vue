<script setup lang="ts">
defineProps<{
  task: { id: number; title: string; done: boolean };
}>();
</script>

<template>
  <li class="task">
    <input type="checkbox" :checked="task.done" disabled />
    <span :class="{ done: task.done }">{{ task.title }}</span>
  </li>
</template>

<style scoped>
.done {
  text-decoration: line-through;
  color: #888;
}
</style>
