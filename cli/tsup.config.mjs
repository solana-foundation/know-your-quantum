import { defineConfig } from 'tsup';

export default defineConfig({
    entry: { kyq: 'src/kyq.ts' },
    outDir: './dist',
    format: 'esm',
    platform: 'node',
    target: 'node22',
    noExternal: [/.*/],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
