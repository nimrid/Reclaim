"use client";

import React from "react";

interface SparklineProps {
  points: number[];
  trendPct: number | null;
  width?: number;
  height?: number;
}

export function Sparkline({ points, trendPct, width = 76, height = 24 }: SparklineProps) {
  if (!points || points.length < 2) {
    return (
      <span className="font-mono text-xs text-muted-foreground" aria-label="No holder history">
        —
      </span>
    );
  }

  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const pad = 2;

  const coords = points.map((val, idx) => {
    const x = pad + (idx / (points.length - 1)) * (width - pad * 2);
    const y = height - pad - ((val - min) / span) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const strokeClass =
    trendPct !== null && trendPct >= 5
      ? "stroke-positive"
      : trendPct !== null && trendPct <= -5
      ? "stroke-destructive"
      : "stroke-muted-foreground";

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="overflow-visible"
      role="img"
      aria-label={`30-day holder trend ${trendPct !== null ? `${trendPct.toFixed(1)}%` : ""}`}
    >
      <polyline
        fill="none"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={strokeClass}
        points={coords.join(" ")}
      />
    </svg>
  );
}

