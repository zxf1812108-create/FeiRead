import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {transformLegacyWebViewCss} from './scripts/legacy-webview-css.mjs';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Strip legacy .woff fallbacks from @fontsource/noto-sans-sc so only compact .woff2
      // chunks are bundled (Android 5.0+ / Chrome 36+ natively support WOFF2).
      {
        name: 'strip-legacy-woff-fallback',
        enforce: 'pre' as const,
        transform(code: string, id: string) {
          const cleanId = id.split('?')[0].replace(/\\/g, '/');
          if (!cleanId.includes('@fontsource/noto-sans-sc/') || !cleanId.endsWith('.css')) {
            return null;
          }
          const stripped = code.replace(
            /,\s*url\([^)]+\.woff\)\s*format\(['"]woff['"]\)/g,
            ''
          );
          return stripped === code ? null : { code: stripped, map: null };
        },
      },
      // Downgrade Tailwind CSS v4 modern syntax (@layer, :where, logical props, range media,
      // standalone translate/scale, @property fallback) so older E-Ink Android System WebViews
      // (Chrome 74-98) render the UI identically to modern browsers.
      {
        name: 'legacy-webview-css-compat-dev',
        apply: 'serve' as const,
        transform(code: string, id: string) {
          const [cleanId, query = ''] = id.split('?');
          if (!cleanId.endsWith('.css')) return null;
          if (/(?:^|&)(?:raw|url|worker)(?:=|&|$)/.test(query)) return null;
          if (!code.includes('@layer') && !code.includes(':where(') && !code.includes('padding-inline')) {
            return null;
          }
          // Guard against JS-wrapped CSS modules (e.g. Vite's updateStyle wrapper) ever reaching PostCSS.
          if (code.includes('__vite__updateStyle') || /^\s*(?:import|export)\s/m.test(code)) {
            const match = code.match(/(const __vite__css = )("(?:[^"\\]|\\.)*")/);
            if (!match) return null;
            try {
              const rawCss = JSON.parse(match[2]) as string;
              const transformed = transformLegacyWebViewCss(rawCss);
              return {
                code: code.replace(match[0], `${match[1]}${JSON.stringify(transformed)}`),
                map: null,
              };
            } catch {
              return null;
            }
          }
          return {
            code: transformLegacyWebViewCss(code),
            map: null,
          };
        },
      },
      {
        name: 'legacy-webview-css-compat-build',
        apply: 'build' as const,
        enforce: 'post' as const,
        generateBundle(_options, bundle) {
          for (const [fileName, output] of Object.entries(bundle)) {
            if (output.type === 'asset' && fileName.endsWith('.css') && typeof output.source === 'string') {
              output.source = transformLegacyWebViewCss(output.source);
            }
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build' as const,
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    build: {
      target: 'chrome78',
      cssTarget: 'chrome78',
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
