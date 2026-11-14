/**
 * Vue CLI configuration for the Nest renderer process.
 *
 * The renderer is a regular Vue 3 + TypeScript single-page app built by Vue CLI 5.
 * Electron loads it from the dev server during development and from `dist/index.html`
 * in production, so asset paths must be relative (`publicPath: './'`).
 *
 * @see https://cli.vuejs.org/config/
 */
const { defineConfig } = require('@vue/cli-service');

module.exports = defineConfig({
  // Relative paths so the built app works when loaded through the file:// protocol.
  publicPath: './',
  outputDir: 'dist',
  productionSourceMap: false,

  pages: {
    index: {
      entry: 'src/main.ts',
      template: 'public/index.html',
      filename: 'index.html',
      title: 'Nest',
    },
  },

  devServer: {
    // Bind to IPv4 explicitly: on recent Node versions "localhost" may resolve to ::1,
    // which would make `wait-on` and Electron miss the dev server.
    host: '127.0.0.1',
    port: 9080,
    client: {
      overlay: { warnings: false, errors: true },
    },
  },

  chainWebpack: (config) => {
    // Type checking is done by `npm run typecheck` (vue-tsc), which understands
    // <script setup> fully. Disabling the built-in checker keeps dev builds fast.
    config.plugins.delete('fork-ts-checker');

    // Vue 3.4+ feature flag that Vue CLI 5 does not define on its own.
    config.plugin('define').tap((args) => {
      args[0].__VUE_PROD_HYDRATION_MISMATCH_DETAILS__ = 'false';
      return args;
    });
  },
});
