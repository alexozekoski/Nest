/* Module declarations for non-TypeScript imports handled by webpack. */

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

declare module '*.svg' {
  const url: string;
  export default url;
}

declare module '*.png' {
  const url: string;
  export default url;
}

declare module '*.css';

/** webpack's `require.context`, used to bundle optional image files (see engineLogos.ts). */
declare const require: {
  context(
    directory: string,
    useSubdirectories: boolean,
    pattern: RegExp,
  ): {
    keys(): string[];
    (id: string): string | { default: string };
  };
};
