// Theme bootstrap. Runs before the renderer bundle so the first paint already
// uses the saved/system theme. Kept as a classic external script so production
// CSP can drop 'unsafe-inline' (see vite.renderer.config.mts).
(function () {
  function resolveTheme() {
    try {
      const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const useSystemTheme = localStorage.getItem('use_system_theme') === 'true';
      const savedTheme = localStorage.getItem('theme');
      if (useSystemTheme) return systemPrefersDark ? 'dark' : 'light';
      if (savedTheme === 'aura' || savedTheme === 'dark' || savedTheme === 'light') {
        return savedTheme;
      }
      return systemPrefersDark ? 'dark' : 'light';
    } catch {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
  }

  function applyTheme() {
    const theme = resolveTheme();
    const isDark = theme !== 'light';

    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  }

  applyTheme();

  // Retry after DOM is ready if initial attempt failed (e.g. localStorage
  // unavailable during the first synchronous parse).
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      window.setTimeout(applyTheme, 50);
    });
  }
})();
