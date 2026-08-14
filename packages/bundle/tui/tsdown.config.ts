import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['lib/types/index.js', 'lib/types/invariant.js', 'lib/types/prompt.js', 'lib/types/startup.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  // npm consumers receive upstream pi-tui, not the workspace patch. Embed the
  // patched Editor and its pure-JS dependencies while keeping terminal code external.
  deps: {
    alwaysBundle: ['@earendil-works/pi-tui/dist/components/editor.js'],
    onlyBundle: ['@earendil-works/pi-tui', 'get-east-asian-width'],
  },
  fixedExtension: false,
  dts: false,
  clean: false,
})
