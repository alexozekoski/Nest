/**
 * Renderer entry point: mounts the Vue application.
 */
import { createApp } from 'vue';
import App from './App.vue';
import './styles/theme.css';

createApp(App).mount('#app');
