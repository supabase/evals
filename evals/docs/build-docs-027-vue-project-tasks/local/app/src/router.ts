import { createRouter, createWebHistory } from 'vue-router';
import ProjectView from './views/ProjectView.vue';

export default createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: '/projects/1' },
    { path: '/projects/:id', component: ProjectView },
  ],
});
