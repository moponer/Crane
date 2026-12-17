import { describe, expect, it } from 'vitest';
import { isRetiredExtensionName } from './retiredExtensions';

describe('isRetiredExtensionName', () => {
  it('treats the Windows-less upstream computercontroller as retired', () => {
    expect(isRetiredExtensionName('computercontroller')).toBe(true);
    expect(isRetiredExtensionName('ComputerController')).toBe(true);
  });

  it('treats the superseded crane-desktop-ops and open-computer-use names as retired', () => {
    expect(isRetiredExtensionName('crane-desktop-ops')).toBe(true);
    expect(isRetiredExtensionName('open-computer-use')).toBe(true);
  });

  it('keeps active extensions', () => {
    expect(isRetiredExtensionName('developer')).toBe(false);
    expect(isRetiredExtensionName('crane-computer-use')).toBe(false);
  });
});
