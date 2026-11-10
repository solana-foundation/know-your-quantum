import { defineConfig } from 'tsup';

export default defineConfig({
    entry: { kyq: 'src/kyq.ts' },
    outDir: './dist',
    format: 'esm',
    platform: 'node',
    target: 'node22',
    noExternal: [/.*/],
    banner: {
        js: "import { createRequire as bannerRequire } from 'node:module'; const require = bannerRequire(import.meta.url);",
    },
});
