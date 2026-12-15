import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeCustomProviderVision } from './accountProvider';

async function withProviderFile(
  models: Array<Record<string, unknown>>,
  run: (dir: string, id: string) => Promise<void>
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-vision-'));
  const id = 'custom_crane';
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ models }), 'utf8');
  try {
    await run(dir, id);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

describe('writeCustomProviderVision', () => {
  it('applies per-model flags and leaves unspecified models alone', async () => {
    await withProviderFile(
      [{ name: 'text-model' }, { name: 'vl-model', supports_vision: true }],
      async (dir, id) => {
        const ok = await writeCustomProviderVision(dir, id, {
          'text-model': false,
          'vl-model': true,
        });
        expect(ok).toBe(true);
        const out = JSON.parse(await fs.readFile(path.join(dir, `${id}.json`), 'utf8'));
        expect(out.models).toEqual([
          expect.objectContaining({ name: 'text-model', supports_vision: false }),
          expect.objectContaining({ name: 'vl-model', supports_vision: true }),
        ]);
      }
    );
  });

  it('sets every model when given a boolean', async () => {
    await withProviderFile(
      [{ name: 'a', supports_vision: true }, { name: 'b' }],
      async (dir, id) => {
        await writeCustomProviderVision(dir, id, false);
        const out = JSON.parse(await fs.readFile(path.join(dir, `${id}.json`), 'utf8'));
        expect(out.models.map((m: { supports_vision?: boolean }) => m.supports_vision)).toEqual([
          false,
          false,
        ]);
      }
    );
  });

  it('returns false when the provider file does not exist', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-vision-'));
    try {
      expect(await writeCustomProviderVision(dir, 'missing', {})).toBe(false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
