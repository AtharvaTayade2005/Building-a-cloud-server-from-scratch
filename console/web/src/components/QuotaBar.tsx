export function QuotaBar({ label, used, limit, format = String }: { label: string; used: number; limit: number; format?: (n: number) => string }) {
  const share = limit > 0 ? Math.min(100, (used / limit) * 100) : used > 0 ? 100 : 0;
  return (
    <div className="quota">
      <div className="quota-text">
        <span>{label}</span>
        <span>{format(used)} of {format(limit)}</span>
      </div>
      <div className={`bar${share >= 100 ? ' bar-full' : ''}`} role="meter" aria-label={label} aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit} aria-valuetext={`${format(used)} of ${format(limit)}`}>
        <span style={{ width: `${share}%` }} />
      </div>
    </div>
  );
}
