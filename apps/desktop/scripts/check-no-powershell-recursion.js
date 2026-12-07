#!/usr/bin/env node
/**
 * Recursive scanning must never be implemented with PowerShell. This guard
 * keeps product code and helper scripts from reintroducing
 * `Get-ChildItem -Recurse` (or `gci`/`dir /s`) where ripgrep/ignore-aware
 * traversal belongs.
 */
const fs = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SCAN_ROOTS = ['src', 'scripts'];
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.vite',
  '.vite-temp',
  'dist',
  'out',
  'coverage',
  'test-results',
]);
const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.ps1', '.psm1']);
const SELF = path.resolve(__filename);

const FORBIDDEN = [
  { label: 'Get-ChildItem -Recurse', pattern: /\bGet-ChildItem\b[^\r\n]*-Recurse\b/i },
  { label: 'gci -Recurse', pattern: /\bgci\b[^\r\n]*-Recurse\b/i },
  { label: 'dir /s', pattern: /\bdir\s+\/s\b/i },
];

async function* walk(directory) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      yield* walk(absolute);
    } else if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      yield absolute;
    }
  }
}

async function main() {
  const violations = [];
  for (const relativeRoot of SCAN_ROOTS) {
    for await (const file of walk(path.join(ROOT, relativeRoot))) {
      if (file === SELF) continue;
      const content = await fs.readFile(file, 'utf8');
      const lines = content.split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        for (const rule of FORBIDDEN) {
          if (rule.pattern.test(lines[index])) {
            violations.push({
              file: path.relative(ROOT, file),
              line: index + 1,
              rule: rule.label,
              text: lines[index].trim(),
            });
          }
        }
      }
    }
  }

  if (violations.length === 0) {
    console.log('No PowerShell recursive directory scans found.');
    return;
  }

  console.error('PowerShell recursive directory scans are forbidden:');
  for (const violation of violations) {
    console.error(`  ${violation.file}:${violation.line} [${violation.rule}] ${violation.text}`);
  }
  console.error('Use ripgrep or an ignore-aware traversal instead.');
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
