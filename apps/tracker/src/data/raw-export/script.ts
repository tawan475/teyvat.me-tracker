/// <reference path="./script.d.ts" />
/**
 * The raw download's `inflate.mjs` (build/script-bundle.ts), in a module of its
 * own: 100 KB compressed with its copy of the decoder, which only that
 * download needs, so the page loads it then and hands it to the export worker.
 */
export { default as inflateScript } from './inflate-main.ts?script'
