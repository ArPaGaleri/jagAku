import React, { useId, useState } from 'react';
import { formatTimeInTz } from '../utils/time';

interface RadialRingGaugeProps {
  percent: number;
  color?: string;
  size?: number;
  strokeWidth?: number;
  label?: string;
}

export const RadialRingGauge: React.FC<RadialRingGaugeProps> = ({
  percent,
  color = '#F5C518',
  size = 56,
  strokeWidth = 6,
  label,
}) => {
  const clamped = Math.max(0, Math.min(100, percent));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div
      className="relative inline-flex items-center justify-center shrink-0"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          className="stroke-zinc-200 dark:stroke-zinc-800"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className="transition-all duration-300 ease-out"
        />
      </svg>
      <span className="absolute font-mono tabular-nums text-[11px] font-bold text-zinc-950 dark:text-zinc-100">
        {label ?? `${Math.round(clamped)}%`}
      </span>
    </div>
  );
};

interface SparklineProps {
  values: number[];
  max?: number;
  strokeColor?: string;
  height?: number;
  stretch?: boolean;
}

export const SparklineChart: React.FC<SparklineProps> = ({
  values,
  max = 100,
  strokeColor = '#18181b',
  height = 40,
  stretch = false,
}) => {
  const gradId = useId();
  const safeValues = values.length > 1 ? values : [0, values[0] ?? 0];
  const width = 220;
  const effectiveMax = Math.max(max, ...safeValues, 1);
  const stepX = width / Math.max(1, safeValues.length - 1);

  const points = safeValues.map((v, idx) => {
    const x = idx * stepX;
    const clamped = Math.max(0, Math.min(effectiveMax, v));
    const y = height - (clamped / effectiveMax) * (height - 6) - 3;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const areaPoints = `0,${height} ${points.join(' ')} ${width},${height}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio={stretch ? 'none' : undefined}
      className={stretch ? 'block w-full overflow-hidden' : 'w-full overflow-visible'}
      style={{ height }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity={0.22} />
          <stop offset="100%" stopColor={strokeColor} stopOpacity={0.02} />
        </linearGradient>
      </defs>
      <polygon points={areaPoints} fill={`url(#${gradId})`} />
      <polyline
        fill="none"
        stroke={strokeColor}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect={stretch ? 'non-scaling-stroke' : undefined}
        points={points.join(' ')}
      />
    </svg>
  );
};

interface TelemetrySeries {
  label: string;
  color: string;
  values: number[];
}

interface TelemetryAreaChartProps {
  title: string;
  subtitle: string;
  series: TelemetrySeries[];
  timestamps?: number[];
  rangeStartLabel?: string;
  unit: string;
  maxValue?: number;
  height?: number;
}

export const TelemetryAreaChart: React.FC<TelemetryAreaChartProps> = ({
  title,
  subtitle,
  series,
  timestamps,
  rangeStartLabel = '-5 mnt',
  unit,
  maxValue,
  height = 195,
}) => {
  const baseId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 640;
  const padLeft = 42;
  const padRight = 12;
  const padTop = 14;
  const padBottom = 22;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const allVals = series.flatMap((s) => s.values);
  const rawPeak = Math.max(...allVals, 0);
  const computedMax = (() => {
    if (typeof maxValue === 'number') return maxValue;
    if (rawPeak <= 0) return 4;
    if (rawPeak <= 1.5) return 2;
    if (rawPeak <= 3.2) return 4;
    if (rawPeak <= 8) return Math.ceil(rawPeak * 1.25);
    return Math.max(10, Math.ceil((rawPeak * 1.2) / 5) * 5);
  })();

  const pointCount = Math.max(2, series[0]?.values.length ?? 0);
  const stepX = plotW / Math.max(1, pointCount - 1);
  const gridTicks = [0, 0.25, 0.5, 0.75, 1];

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * width;
    const ratio = (svgX - padLeft) / plotW;
    const idx = Math.round(ratio * (pointCount - 1));
    setHoverIdx(Math.max(0, Math.min(pointCount - 1, idx)));
  };

  const activeTimeLabel =
    hoverIdx !== null && timestamps && timestamps.length > 0
      ? formatTimeInTz(timestamps[Math.min(hoverIdx, timestamps.length - 1)])
      : null;

  return (
    <div className="neo-card rounded-2xl p-5">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-3">
        <div>
          <h3 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">{title}</h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            {activeTimeLabel ? `Sampel pukul ${activeTimeLabel}` : subtitle}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs">
          {series.map((s) => {
            const vals = s.values.length > 0 ? s.values : [0];
            const displayVal =
              hoverIdx !== null ? vals[Math.min(hoverIdx, vals.length - 1)] ?? 0 : vals[vals.length - 1] ?? 0;
            const peakVal = Math.max(...vals, 0);
            return (
              <div key={s.label} className="flex items-center gap-2">
                <span
                  className="inline-block w-3 h-3 rounded-xs border border-zinc-900 shrink-0"
                  style={{ backgroundColor: s.color }}
                />
                <span className="font-medium text-zinc-600 dark:text-zinc-300">{s.label}:</span>
                <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                  {displayVal.toFixed(computedMax <= 5 ? 2 : 1)}
                  {unit}
                </span>
                <span className="font-mono tabular-nums text-[11px] text-zinc-400 dark:text-zinc-500">
                  (Max {peakVal.toFixed(computedMax <= 5 ? 2 : 1)})
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto cursor-crosshair select-none"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          {series.map((s, idx) => (
            <linearGradient key={s.label} id={`${baseId}-${idx}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
              <stop offset="100%" stopColor={s.color} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>

        {gridTicks.map((ratio) => {
          const y = padTop + plotH - ratio * plotH;
          const rawTick = ratio * computedMax;
          const labelVal =
            computedMax <= 5 && Math.abs(rawTick - Math.round(rawTick)) > 0.01
              ? rawTick.toFixed(1)
              : String(Math.round(rawTick));
          return (
            <g key={ratio}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                className="stroke-zinc-200 dark:stroke-zinc-800"
                strokeDasharray={ratio === 0 ? undefined : '3 3'}
                strokeWidth="1"
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-zinc-500 dark:fill-zinc-400 text-[10px] font-mono tabular-nums"
              >
                {labelVal}
              </text>
            </g>
          );
        })}

        {series.map((s, idx) => {
          const vals =
            s.values.length > 1
              ? s.values
              : s.values.length === 1
              ? [s.values[0], s.values[0]]
              : [0, 0];
          const sStepX = plotW / Math.max(1, vals.length - 1);
          const pts = vals.map((v, ptIdx) => {
            const x = padLeft + ptIdx * sStepX;
            const clamped = Math.max(0, Math.min(computedMax, v));
            const y = padTop + plotH - (clamped / computedMax) * plotH;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          });
          const areaPts = `${padLeft},${padTop + plotH} ${pts.join(' ')} ${
            padLeft + plotW
          },${padTop + plotH}`;

          const hoveredVal = hoverIdx !== null ? vals[Math.min(hoverIdx, vals.length - 1)] : null;
          const hx = hoverIdx !== null ? padLeft + Math.min(hoverIdx, vals.length - 1) * sStepX : 0;
          const hy =
            hoveredVal !== null
              ? padTop + plotH - (Math.max(0, Math.min(computedMax, hoveredVal)) / computedMax) * plotH
              : 0;

          return (
            <g key={s.label}>
              <polygon points={areaPts} fill={`url(#${baseId}-${idx})`} />
              <polyline
                fill="none"
                stroke={s.color}
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={pts.join(' ')}
              />
              {hoverIdx !== null && hoveredVal !== null && (
                <circle
                  cx={hx}
                  cy={hy}
                  r={4}
                  fill={s.color}
                  stroke="#18181b"
                  strokeWidth={1.5}
                />
              )}
            </g>
          );
        })}

        {hoverIdx !== null && (
          <line
            x1={padLeft + hoverIdx * stepX}
            y1={padTop}
            x2={padLeft + hoverIdx * stepX}
            y2={padTop + plotH}
            stroke="#F5C518"
            strokeWidth="1.5"
            strokeDasharray="4 2"
          />
        )}

        <text
          x={padLeft}
          y={height - 4}
          className="fill-zinc-500 dark:fill-zinc-400 text-[10px] font-mono"
        >
          {rangeStartLabel}
        </text>
        <text
          x={width - padRight}
          y={height - 4}
          textAnchor="end"
          className="fill-zinc-500 dark:fill-zinc-400 text-[10px] font-mono"
        >
          Sekarang
        </text>
      </svg>
    </div>
  );
};
