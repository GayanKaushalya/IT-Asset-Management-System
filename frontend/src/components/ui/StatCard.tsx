import type { CSSProperties, ReactNode } from 'react';

export type StatAccent = 'primary' | 'success' | 'warning' | 'danger' | 'info' | 'security' | 'neutral';

type Props = {
  label: string;
  value: string | number;
  icon?: ReactNode;
  accent?: StatAccent;
  meta?: string;
  delta?: string;
  deltaDir?: 'up' | 'down' | 'flat';
  style?: CSSProperties;
  /** When set, the card is a button that reveals matching records / filters. */
  onClick?: () => void;
  active?: boolean;
  title?: string;
};

export default function StatCard({
  label,
  value,
  icon,
  accent = 'primary',
  meta,
  delta,
  deltaDir = 'flat',
  style,
  onClick,
  active = false,
  title,
}: Props) {
  const className = `stat-card${onClick ? ' stat-card--clickable' : ''}${active ? ' is-active' : ''}`;
  const body = (
    <>
      <div className="stat-card-top">
        <div>
          <p className="stat-card-value">{value}</p>
          <p className="stat-card-label">{label}</p>
        </div>
        {icon ? <div className={`stat-card-icon accent-${accent}`}>{icon}</div> : null}
      </div>
      {(meta || delta) && (
        <p className="stat-card-meta">
          {delta ? <span className={`stat-card-delta ${deltaDir}`}>{delta}</span> : null}
          {delta && meta ? ' · ' : null}
          {meta}
        </p>
      )}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={className}
        style={style}
        onClick={onClick}
        aria-pressed={active}
        title={title ?? `Show ${label.toLowerCase()} records`}
      >
        {body}
      </button>
    );
  }

  return (
    <article className={className} style={style}>
      {body}
    </article>
  );
}
