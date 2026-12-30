'use client';

import { useState } from 'react';
import { dayName, formatMoney } from '@/lib/money';

const WIDTH = 900;
const HEIGHT = 220;
const PAD = { top: 12, right: 4, bottom: 24, left: 56 };

/** A round axis maximum: 1, 2, 2.5 or 5 times a power of ten. */
export function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return ([1, 2, 2.5, 5, 10].find((step) => step * power >= value) ?? 10) * power;
}

/** One bar per day. SVG attributes only: the page's CSP blocks inline styles. */
export function DailyCostChart({
  daily,
  currency,
}: {
  daily: { date: string; effective: string }[];
  currency: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  if (daily.length === 0) return null;
  const max = niceMax(Math.max(...daily.map((d) => Number(d.effective))));
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const slot = plotWidth / daily.length;
  const bar = Math.min(24, Math.max(1, slot - 2));
  const y = (value: number) => PAD.top + plotHeight * (1 - Math.max(0, value) / max);
  const shown = active === null ? undefined : daily[active];
  const axis = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: max < 10 ? 2 : 0,
  });

  return (
    <div>
      <p className="h-5 text-sm tabular-nums" aria-live="polite" data-testid="day-detail">
        {shown ? (
          <>
            <span className="text-muted-foreground">{dayName(shown.date)}: </span>
            <span className="font-medium">{formatMoney(shown.effective, currency)}</span>
          </>
        ) : (
          <span className="text-muted-foreground">Point at a day to see its cost.</span>
        )}
      </p>
      <svg
        viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
        className="w-full"
        role="img"
        aria-label={`Cost per day from ${dayName(daily[0]?.date ?? '')} to ${dayName(daily.at(-1)?.date ?? '')}`}
        onMouseLeave={() => {
          setActive(null);
        }}
      >
        {[0, 0.5, 1].map((part) => (
          <g key={part}>
            <line
              x1={PAD.left}
              x2={WIDTH - PAD.right}
              y1={y(max * part)}
              y2={y(max * part)}
              className="stroke-border"
            />
            <text
              x={PAD.left - 8}
              y={y(max * part) + 4}
              textAnchor="end"
              fontSize={12}
              className="fill-muted-foreground"
            >
              {axis.format(max * part)}
            </text>
          </g>
        ))}
        {daily.map((d, i) => {
          const x = PAD.left + i * slot;
          const top = y(Number(d.effective));
          return (
            <g key={d.date}>
              {(i === 0 || d.date.endsWith('-01')) && (
                <text x={x} y={HEIGHT - 6} fontSize={12} className="fill-muted-foreground">
                  {dayName(d.date).split(' ').slice(1).join(' ')}
                </text>
              )}
              <rect
                x={x + (slot - bar) / 2}
                y={top}
                width={bar}
                height={PAD.top + plotHeight - top}
                rx={Math.min(2, bar / 2)}
                className={
                  active === null || active === i
                    ? 'fill-[#257de0] dark:fill-[#338ced]'
                    : 'fill-[#84b9f3] dark:fill-[#1757ac]'
                }
              />
              {/* The whole column reacts, not only the bar. */}
              <rect
                x={x}
                y={PAD.top}
                width={slot}
                height={plotHeight}
                fill="transparent"
                data-day={d.date}
                onMouseEnter={() => {
                  setActive(i);
                }}
              />
            </g>
          );
        })}
      </svg>
      <details className="mt-2 text-sm">
        <summary className="text-muted-foreground cursor-pointer">Show as a table</summary>
        <div className="mt-2 max-h-64 overflow-auto">
          <table className="w-full">
            <tbody className="divide-y">
              {daily.map((d) => (
                <tr key={d.date}>
                  <td className="py-1">{dayName(d.date)}</td>
                  <td className="py-1 text-right tabular-nums">
                    {formatMoney(d.effective, currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
