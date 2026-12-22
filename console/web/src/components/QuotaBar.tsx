export function QuotaBar({ label, used, limit, unit = '' }: { label: string; used: number; limit: number; unit?: string }) {
  const share = limit > 0 ? Math.min(100, (used / limit) * 100) : used > 0 ? 100 : 0;
  const text = `${used} of ${limit}${unit && ` ${unit}`}`;
  return (
    <div className="quota">
      <div className="quota-text">
        <span>{label}</span>
        <span>{text}</span>
      </div>
      <div className={`bar${share >= 100 ? ' bar-full' : ''}`} role="meter" aria-label={label} aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit} aria-valuetext={text}>
        <span style={{ width: `${share}%` }} />
      </div>
    </div>
  );
}
