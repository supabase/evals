import { createRouter, createWebHistory } from 'vue-router';
import ProjectView from './views/ProjectView.vue';
import TeamView from './views/TeamView.vue';

export default createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: '/projects/1' },
    { path: '/projects/:id', component: ProjectView },
    { path: '/team', component: TeamView },
  ],
});
