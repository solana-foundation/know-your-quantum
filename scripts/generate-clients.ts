import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { renderVisitor as renderJavaScriptVisitor } from '@codama/renderers-js';
import { renderVisitor as renderRustVisitor } from '@codama/renderers-rust';
import { createFromJson } from 'codama';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const projectRoot = path.join(__dirname, '..');
const idlPath = path.join(projectRoot, 'idl', 'know_your_quantum.json');
const rustClientsDir = path.join(projectRoot, 'clients', 'rust');
const typescriptClientsDir = path.join(projectRoot, 'clients', 'typescript');

const codama = createFromJson(fs.readFileSync(idlPath, 'utf-8'));

codama.accept(
    renderRustVisitor(rustClientsDir, {
        anchorTraits: false,
        deleteFolderBeforeRendering: true,
        formatCode: true,
        generatedFolder: 'src/generated',
        traitOptions: {
            baseDefaults: ['borsh::BorshSerialize', 'borsh::BorshDeserialize', 'Clone', 'Debug', 'Eq', 'PartialEq'],
        },
    }),
);

void codama.accept(
    renderJavaScriptVisitor(typescriptClientsDir, {
        deleteFolderBeforeRendering: true,
        dependencyMap: {
            solanaProgramClientCore: '@solana/kit/program-client-core',
        },
        dependencyVersions: {
            '@solana/kit': '^8.3.0',
        },
        formatCode: true,
        prettierOptions: {
            arrowParens: 'always',
            printWidth: 80,
            semi: true,
            singleQuote: true,
            tabWidth: 2,
            trailingComma: 'es5',
            useTabs: false,
        },
    }),
);
