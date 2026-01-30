import { readdir, readFile, writeFile } from 'fs/promises';
import { join, extname } from 'path';

async function getAllTsFiles(dir, files = []) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory() && entry.name !== 'node_modules') {
            await getAllTsFiles(fullPath, files);
        } else if (entry.isFile() && entry.name.endsWith('.ts')) {
            files.push(fullPath);
        }
    }
    return files;
}

async function fixImports(filePath) {
    let content = await readFile(filePath, 'utf-8');
    let modified = false;

    // Match import statements with local paths (starting with ./ or ../)
    // This regex handles:
    // - import X from './path'
    // - import { X } from './path'
    // - import * as X from './path'
    // - import type X from './path'
    const importRegex = /from\s+['"](\.\.?\/[^'"]+)['"]/g;

    content = content.replace(importRegex, (match, path) => {
        // Skip if already has .js extension
        if (path.endsWith('.js')) {
            return match;
        }
        // Add .js extension
        modified = true;
        return match.replace(path, `${path}.js`);
    });

    if (modified) {
        await writeFile(filePath, content, 'utf-8');
        console.log(`✓ Fixed: ${filePath}`);
    }
}

async function main() {
    const srcDir = './src';
    console.log('Finding TypeScript files...');
    const files = await getAllTsFiles(srcDir);
    console.log(`Found ${files.length} files. Fixing imports...`);

    for (const file of files) {
        await fixImports(file);
    }

    console.log('\n✓ All imports fixed!');
}

main().catch(console.error);