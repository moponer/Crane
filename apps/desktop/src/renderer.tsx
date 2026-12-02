import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { IntlProvider } from 'react-intl';
import { ConfigProvider } from './components/ConfigContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import SuspenseLoader from './suspense-loader';
import { applyThemeTokens } from './theme/theme-tokens';
import { currentLocale, currentMessageLocale, loadMessages } from './i18n';

// Apply theme tokens to :root before first paint.
applyThemeTokens();

const App = lazy(() => import('./App'));
const ScreenshotOverlay = lazy(() => import('./components/screenshot/ScreenshotOverlay'));

// The screenshot overlay is a one-shot window: it must not boot the chat shell
// (ConfigProvider, ACP session list, provider queries) underneath the frozen
// frame, so the route is resolved before those providers mount.
const isScreenshotRoute = window.location.hash.startsWith('#/screenshot');

let warnedFallbackLocale = false;
function handleIntlError(err: { code: string; message?: string }) {
  if (err.code === 'MISSING_TRANSLATION' && currentLocale !== currentMessageLocale) {
    if (!warnedFallbackLocale) {
      warnedFallbackLocale = true;
      console.warn(
        `[i18n] Locale "${currentLocale}" has no translations; falling back to "${currentMessageLocale}".`
      );
    }
    return;
  }
  console.error(err);
}

(async () => {
  const messages = await loadMessages(currentMessageLocale);

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <IntlProvider
        locale={currentLocale}
        defaultLocale="en"
        messages={messages}
        onError={handleIntlError}
      >
        <Suspense fallback={SuspenseLoader()}>
          {isScreenshotRoute ? (
            <ErrorBoundary>
              <ScreenshotOverlay />
            </ErrorBoundary>
          ) : (
            <ConfigProvider>
              <ErrorBoundary>
                <App />
              </ErrorBoundary>
            </ConfigProvider>
          )}
        </Suspense>
      </IntlProvider>
    </React.StrictMode>
  );

  // 启动闪屏：React 已挂载。保证入场动画播完（最短 1.6s）再淡出，
  // 否则快机器上闪屏刚画出来就被移除，动画等于没有。
  const splash = document.getElementById('boot-splash');
  if (splash) {
    const shownAt = (window as unknown as { __bootSplashShownAt?: number }).__bootSplashShownAt;
    const minVisibleMs = 1600;
    const waitMs = shownAt ? Math.max(0, minVisibleMs - (Date.now() - shownAt)) : 0;
    window.setTimeout(() => {
      splash.classList.add('boot-splash--hidden');
      window.setTimeout(() => splash.remove(), 220);
    }, waitMs);
  }
})();
