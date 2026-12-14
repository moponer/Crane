import CraneAnimated from './components/icons/CraneAnimated';

export default function SuspenseLoader() {
  return (
    <div
      className="fixed inset-0 z-[2147483646] flex flex-col items-center justify-center gap-[22px] bg-background-secondary text-text-primary"
      role="status"
      aria-label="Loading"
    >
      <CraneAnimated size={176} className="hero-mark dark:brightness-0 dark:invert" />
      <div className="hero-wordmark text-[22px] uppercase">Crane</div>
    </div>
  );
}
