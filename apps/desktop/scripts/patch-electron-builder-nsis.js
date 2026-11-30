#!/usr/bin/env node
/**
 * Patch electron-builder's NSIS installer template so an overwrite install does
 * not abort when the *old* uninstaller fails.
 *
 * Root cause (electron-builder 26.x, upstream issue #10024 area):
 * `handleUninstallResult` treats any non-zero uninstall exit code as fatal:
 * it shows a message box (even in `/S` silent mode) and `Quit`s with error 2.
 * The old uninstaller can legitimately fail with `--updated` (the known
 * atomicRMDir/$PLUGINSDIR bug), which makes every overwrite install fail.
 *
 * Shipping a fixed installer therefore has a chicken-and-egg problem: the
 * broken uninstaller already installed on users' machines cannot be fixed by
 * patching *our* new uninstaller. The only recovery is to continue the install
 * over the old directory. Extraction overwrites every packaged file, so this is
 * safe enough as a fallback and matches what the user asked for.
 *
 * The script is idempotent: it rewrites the generated template only when the
 * original block is present, and records a marker so repeated runs are no-ops.
 */
const fs = require('fs');
const path = require('path');

const marker = 'Crane: overwrite install fallback';
const templatePath = path.join(
  path.dirname(require.resolve('app-builder-lib/package.json')),
  'templates',
  'nsis',
  'include',
  'installUtil.nsh'
);

const original = `  \${if} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
    DetailPrint \`Uninstall was not successful. Uninstaller error code: $R0.\`
    SetErrorLevel 2
    Quit
  \${endif}`;

const patched = `  \${if} $R0 != 0
    # ${marker}: keep going instead of aborting. Old installers shipped with
    # the atomicRMDir bug cannot uninstall themselves; extraction below
    # overwrites the files anyway.
    DetailPrint \`Old uninstaller failed (code $R0). Continuing with overwrite install.\`
  \${endif}`;

if (!fs.existsSync(templatePath)) {
  console.error(`[patch-nsis] template not found: ${templatePath}`);
  process.exit(1);
}

const source = fs.readFileSync(templatePath, 'utf8');

if (source.includes(marker)) {
  console.log('[patch-nsis] already patched');
  process.exit(0);
}

if (!source.includes(original)) {
  console.error('[patch-nsis] expected handleUninstallResult block not found; template changed?');
  process.exit(1);
}

fs.writeFileSync(templatePath, source.replace(original, patched));
console.log(`[patch-nsis] patched ${templatePath}`);
