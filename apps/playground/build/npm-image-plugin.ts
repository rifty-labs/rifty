import type { Plugin } from 'vite';
import { buildNpmImage, npmAsset } from '../../../tools/publishing/npm-image.mjs';

const URL_PATH = `/assets/${npmAsset}`;

/** npm 11.21.3's image at `/assets/`: built by the first request on a dev server, a file in `dist`. */
export function npmImagePlugin(): Plugin {
  let image: Buffer | undefined;
  const bytes = () => (image ??= buildNpmImage());
  return {
    name: 'rifty-npm-image',
    config: () => ({
      define: { 'import.meta.env.VITE_RIFTY_NPM_IMAGE_URL': JSON.stringify(URL_PATH) },
    }),
    configureServer(server) {
      server.middlewares.use(URL_PATH, (_request, response) => {
        response.setHeader('content-type', 'application/octet-stream');
        response.end(bytes());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: URL_PATH.slice(1), source: bytes() });
    },
  };
}
