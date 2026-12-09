import React, { useEffect, useRef, useState } from 'react';
import { Link, Unlink } from 'lucide-react';
import type { PrintMarginEdge, PrintMarginLinkState, PrintMarginSidesIn } from '../types/pdf';
import {
  applyPrintMarginValueWithLinks,
  arePrintMarginSidesEqual,
  clampPrintMarginIn,
  formatPrintMarginIn,
  normalizePrintMarginLinks,
  togglePrintMarginLink,
} from '../utils/printMarginSettings';

export interface PrintMarginInputsGridProps {
  margins: PrintMarginSidesIn;
  linkTopBottom: boolean;
  linkLeftRight: boolean;
  linkAll: boolean;
  disabled?: boolean;
  compact?: boolean;
  onChangeMargins: (next: PrintMarginSidesIn) => void;
  onChangeLinks: (nextLinks: PrintMarginLinkState, syncedMargins?: PrintMarginSidesIn) => void;
}

const SIDE_META: Record<PrintMarginEdge, { label: string; aria: string }> = {
  top: { label: 'Top', aria: 'Top print margin in inches' },
  bottom: { label: 'Bottom', aria: 'Bottom print margin in inches' },
  left: { label: 'Left', aria: 'Left print margin in inches' },
  right: { label: 'Right', aria: 'Right print margin in inches' },
};

const LINK_BUTTON_ACTIVE_CLASS =
  'bg-blue-50 border-blue-700 text-blue-700 hover:bg-blue-100';
const LINK_BUTTON_INACTIVE_CLASS =
  'bg-white border-slate-300 text-slate-400 hover:text-slate-700 hover:bg-slate-50';

export const PrintMarginInputsGrid: React.FC<PrintMarginInputsGridProps> = ({
  margins,
  linkTopBottom,
  linkLeftRight,
  linkAll,
  disabled = false,
  compact = false,
  onChangeMargins,
  onChangeLinks,
}) => {
  const links = normalizePrintMarginLinks({ linkTopBottom, linkLeftRight, linkAll });

  const [drafts, setDrafts] = useState<Record<PrintMarginEdge, string>>(() => ({
    top: formatPrintMarginIn(margins.top),
    right: formatPrintMarginIn(margins.right),
    bottom: formatPrintMarginIn(margins.bottom),
    left: formatPrintMarginIn(margins.left),
  }));
  const focusedKeyRef = useRef<PrintMarginEdge | null>(null);
  const lastEditedAnyRef = useRef<PrintMarginEdge>('top');
  const lastEditedTBRef = useRef<'top' | 'bottom'>('top');
  const lastEditedLRRef = useRef<'left' | 'right'>('left');

  useEffect(() => {
    setDrafts((prev) => ({
      top: focusedKeyRef.current === 'top' ? prev.top : formatPrintMarginIn(margins.top),
      right: focusedKeyRef.current === 'right' ? prev.right : formatPrintMarginIn(margins.right),
      bottom:
        focusedKeyRef.current === 'bottom' ? prev.bottom : formatPrintMarginIn(margins.bottom),
      left: focusedKeyRef.current === 'left' ? prev.left : formatPrintMarginIn(margins.left),
    }));
  }, [margins.top, margins.right, margins.bottom, margins.left]);

  const recordEditedSide = (side: PrintMarginEdge) => {
    lastEditedAnyRef.current = side;
    if (side === 'top' || side === 'bottom') {
      lastEditedTBRef.current = side;
    } else {
      lastEditedLRRef.current = side;
    }
  };

  const handleChange = (side: PrintMarginEdge, raw: string) => {
    recordEditedSide(side);
    setDrafts((prev) => ({ ...prev, [side]: raw }));
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === '.') return;
    const parsed = parseFloat(trimmed);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 2) {
      const nextMargins = applyPrintMarginValueWithLinks(margins, links, side, parsed);
      if (!arePrintMarginSidesEqual(nextMargins, margins)) {
        onChangeMargins(nextMargins);
      }
    }
  };

  const commitSide = (side: PrintMarginEdge) => {
    const raw = drafts[side].trim();
    const parsed = parseFloat(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      recordEditedSide(side);
      const clamped = clampPrintMarginIn(parsed, margins[side]);
      const nextMargins = applyPrintMarginValueWithLinks(margins, links, side, clamped);
      if (!arePrintMarginSidesEqual(nextMargins, margins)) {
        onChangeMargins(nextMargins);
      }
      setDrafts({
        top: formatPrintMarginIn(nextMargins.top),
        right: formatPrintMarginIn(nextMargins.right),
        bottom: formatPrintMarginIn(nextMargins.bottom),
        left: formatPrintMarginIn(nextMargins.left),
      });
    } else {
      setDrafts((prev) => ({ ...prev, [side]: formatPrintMarginIn(margins[side]) }));
    }
  };

  const handleToggle = (which: 'all' | 'topBottom' | 'leftRight') => {
    if (disabled) return;
    const result = togglePrintMarginLink(margins, links, which, {
      any: lastEditedAnyRef.current,
      tb: lastEditedTBRef.current,
      lr: lastEditedLRRef.current,
    });
    const marginsChanged =
      result.margins.top !== margins.top ||
      result.margins.right !== margins.right ||
      result.margins.bottom !== margins.bottom ||
      result.margins.left !== margins.left;
    onChangeLinks(result.links, marginsChanged ? result.margins : undefined);
  };

  const inputHeightClass = compact ? 'h-[24px] py-0.5 text-[11px]' : 'h-[28px] py-1 text-xs';
  const inputRowHeightPx = compact ? 24 : 28;
  const inputRowCenterY = inputRowHeightPx / 2;

  const renderField = (side: PrintMarginEdge) => {
    const meta = SIDE_META[side];
    return (
      <label className="flex flex-col gap-1 min-w-0">
        <span className="text-[10px] font-medium text-slate-500 leading-none">{meta.label}</span>
        <div className="relative flex items-center">
          <input
            type="number"
            step="any"
            min="0"
            max="2"
            disabled={disabled}
            value={drafts[side]}
            aria-label={meta.aria}
            onFocus={(e) => {
              focusedKeyRef.current = side;
              e.currentTarget.select();
            }}
            onClick={(e) => {
              e.currentTarget.select();
            }}
            onChange={(e) => handleChange(side, e.target.value)}
            onBlur={() => {
              focusedKeyRef.current = null;
              commitSide(side);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            className={`w-full pl-1.5 pr-4 ${inputHeightClass} text-right font-mono tabular-nums bg-white border border-slate-300 hover:border-blue-700/50 rounded-md focus:outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 active:border-blue-700 transition-colors disabled:bg-slate-100 disabled:text-slate-400 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none`}
          />
          <span className="absolute right-1.5 text-[10px] text-slate-400 pointer-events-none">
            &quot;
          </span>
        </div>
      </label>
    );
  };

  const tbStroke = links.linkTopBottom ? '#1D4ED8' : '#94A3B8';
  const lrStroke = links.linkLeftRight ? '#1D4ED8' : '#94A3B8';
  const allStroke = links.linkAll ? '#1D4ED8' : '#94A3B8';

  return (
    <div className="grid grid-cols-[1fr_28px_1fr] items-stretch">
      {/* ROW 1: Top — [T/B link] — Bottom */}
      <div className="min-w-0">{renderField('top')}</div>

      <div className="relative flex flex-col justify-end items-center">
        <div
          className="relative w-full flex items-center justify-center"
          style={{ height: `${inputRowHeightPx}px` }}
        >
          <svg
            width="28"
            height={inputRowHeightPx}
            viewBox={`0 0 28 ${inputRowHeightPx}`}
            fill="none"
            aria-hidden="true"
            className="absolute inset-0 w-full h-full pointer-events-none"
          >
            {/* Horizontal Top <-> Bottom connector */}
            <line
              x1="0"
              y1={inputRowCenterY}
              x2="28"
              y2={inputRowCenterY}
              stroke={tbStroke}
              strokeWidth={links.linkTopBottom ? 1.6 : 1.4}
              strokeDasharray={links.linkTopBottom ? undefined : '2.5 2'}
              strokeLinecap="round"
            />
            {/* Vertical stem down toward the center All-link bridge */}
            <line
              x1="14"
              y1={inputRowCenterY}
              x2="14"
              y2={inputRowHeightPx}
              stroke={allStroke}
              strokeWidth={links.linkAll ? 1.6 : 1.4}
              strokeDasharray={links.linkAll ? undefined : '2.5 2'}
              strokeLinecap="round"
            />
          </svg>
          <button
            type="button"
            disabled={disabled}
            onClick={() => handleToggle('topBottom')}
            aria-pressed={links.linkTopBottom}
            aria-label="Link Top and Bottom margins"
            title={
              links.linkTopBottom
                ? 'Top & Bottom linked — click to edit independently'
                : 'Top & Bottom unlinked — click to link Top & Bottom'
            }
            className={`relative z-10 w-[20px] h-[20px] rounded-full flex items-center justify-center border transition-colors shadow-sm cursor-pointer disabled:cursor-default ${
              links.linkTopBottom ? LINK_BUTTON_ACTIVE_CLASS : LINK_BUTTON_INACTIVE_CLASS
            }`}
          >
            {links.linkTopBottom ? <Link className="w-3 h-3" /> : <Unlink className="w-3 h-3" />}
          </button>
        </div>
      </div>

      <div className="min-w-0">{renderField('bottom')}</div>

      {/* CENTER BRIDGE: [All link] visually connecting Top/Bottom row & Left/Right row */}
      <div aria-hidden="true" />
      <div className="relative h-[24px] flex items-center justify-center">
        <svg
          width="28"
          height="24"
          viewBox="0 0 28 24"
          fill="none"
          aria-hidden="true"
          className="absolute inset-0 w-full h-full pointer-events-none"
        >
          <line
            x1="14"
            y1="0"
            x2="14"
            y2="24"
            stroke={allStroke}
            strokeWidth={links.linkAll ? 1.6 : 1.4}
            strokeDasharray={links.linkAll ? undefined : '2.5 2'}
            strokeLinecap="round"
          />
        </svg>
        <button
          type="button"
          disabled={disabled}
          onClick={() => handleToggle('all')}
          aria-pressed={links.linkAll}
          aria-label="Link all 4 margins together"
          title={
            links.linkAll
              ? 'All 4 margins linked — click to unlink Top/Bottom from Left/Right'
              : 'Link all 4 margins together'
          }
          className={`relative z-10 w-[20px] h-[20px] rounded-full flex items-center justify-center border transition-colors shadow-sm cursor-pointer disabled:cursor-default ${
            links.linkAll ? LINK_BUTTON_ACTIVE_CLASS : LINK_BUTTON_INACTIVE_CLASS
          }`}
        >
          {links.linkAll ? <Link className="w-3 h-3" /> : <Unlink className="w-3 h-3" />}
        </button>
      </div>
      <div aria-hidden="true" />

      {/* ROW 2: Left — [L/R link] — Right */}
      <div className="min-w-0">{renderField('left')}</div>

      <div className="relative flex flex-col justify-end items-center">
        {/* Stem through the label height above the Row 2 input row */}
        <svg
          width="28"
          height="14"
          viewBox="0 0 28 14"
          fill="none"
          aria-hidden="true"
          className="w-full h-[14px] pointer-events-none shrink-0"
        >
          <line
            x1="14"
            y1="0"
            x2="14"
            y2="14"
            stroke={allStroke}
            strokeWidth={links.linkAll ? 1.6 : 1.4}
            strokeDasharray={links.linkAll ? undefined : '2.5 2'}
            strokeLinecap="round"
          />
        </svg>
        <div
          className="relative w-full flex items-center justify-center"
          style={{ height: `${inputRowHeightPx}px` }}
        >
          <svg
            width="28"
            height={inputRowHeightPx}
            viewBox={`0 0 28 ${inputRowHeightPx}`}
            fill="none"
            aria-hidden="true"
            className="absolute inset-0 w-full h-full pointer-events-none"
          >
            {/* Vertical stem up from button center into the label bridge */}
            <line
              x1="14"
              y1="0"
              x2="14"
              y2={inputRowCenterY}
              stroke={allStroke}
              strokeWidth={links.linkAll ? 1.6 : 1.4}
              strokeDasharray={links.linkAll ? undefined : '2.5 2'}
              strokeLinecap="round"
            />
            {/* Horizontal Left <-> Right connector */}
            <line
              x1="0"
              y1={inputRowCenterY}
              x2="28"
              y2={inputRowCenterY}
              stroke={lrStroke}
              strokeWidth={links.linkLeftRight ? 1.6 : 1.4}
              strokeDasharray={links.linkLeftRight ? undefined : '2.5 2'}
              strokeLinecap="round"
            />
          </svg>
          <button
            type="button"
            disabled={disabled}
            onClick={() => handleToggle('leftRight')}
            aria-pressed={links.linkLeftRight}
            aria-label="Link Left and Right margins"
            title={
              links.linkLeftRight
                ? 'Left & Right linked — click to edit independently'
                : 'Left & Right unlinked — click to link Left & Right'
            }
            className={`relative z-10 w-[20px] h-[20px] rounded-full flex items-center justify-center border transition-colors shadow-sm cursor-pointer disabled:cursor-default ${
              links.linkLeftRight ? LINK_BUTTON_ACTIVE_CLASS : LINK_BUTTON_INACTIVE_CLASS
            }`}
          >
            {links.linkLeftRight ? <Link className="w-3 h-3" /> : <Unlink className="w-3 h-3" />}
          </button>
        </div>
      </div>

      <div className="min-w-0">{renderField('right')}</div>
    </div>
  );
};
