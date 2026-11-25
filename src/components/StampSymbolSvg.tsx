import React from 'react';
import { StampSymbolDef } from '../utils/stampSymbols';

interface StampSymbolSvgProps {
  symbol: StampSymbolDef;
  color?: string;
  opacity?: number;
  className?: string;
  preserveAspectRatio?: string;
}

export const StampSymbolSvg: React.FC<StampSymbolSvgProps> = ({
  symbol,
  color = '#0F172A',
  opacity = 1,
  className = 'w-full h-full block',
  preserveAspectRatio = 'xMidYMid meet',
}) => {
  const safeColor = color === 'transparent' ? '#0F172A' : color;
  return (
    <svg
      role="img"
      aria-label={symbol.name}
      viewBox="0 0 24 24"
      preserveAspectRatio={preserveAspectRatio}
      className={className}
      style={{ opacity }}
    >
      {symbol.paths.map((p, idx) => (
        <path
          key={idx}
          d={p.d}
          fill={p.fill ? safeColor : 'none'}
          fillRule={p.fill ? p.fillRule || 'nonzero' : undefined}
          stroke={p.stroke ? safeColor : 'none'}
          strokeWidth={p.stroke ? p.strokeWidth ?? 2 : undefined}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
};
