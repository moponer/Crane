export default function SuspenseLoader() {
  return (
    <div
      className="fixed inset-0 z-[2147483646] flex flex-col items-center justify-center gap-[22px] bg-background-secondary text-text-primary"
      role="status"
      aria-label="Loading"
    >
      <div className="hero-mark">
        <img src="./boot.svg" alt="" className="block h-44 w-44 dark:invert" />
      </div>
      <div className="hero-wordmark text-[22px] uppercase">Crane</div>
    </div>
  );
}
