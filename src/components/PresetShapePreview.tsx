import React from 'react';
import { FormatPreset, ToolId } from '../types/pdf';
import { getStrokeDashArray } from '../utils/styleCapabilities';

interface PresetShapePreviewProps {
  preset: FormatPreset;
  tool: ToolId | null;
}

export const PresetShapePreview: React.FC<PresetShapePreviewProps> = ({ preset, tool }) => {
  const border = preset.borderColor === 'transparent' ? 'none' : preset.borderColor || '#2563EB';
  const fill = preset.fillColor === 'transparent' ? 'none' : preset.fillColor || 'none';
  const borderOp = preset.borderOpacity ?? 1;
  const fillOp = preset.fillOpacity ?? (fill === 'none' ? 0 : 1);
  const dash = getStrokeDashArray(
    preset.saveMoreOptions && preset.overrideKeys.includes('lineStyle')
      ? preset.overrideValues.lineStyle
      : 'solid',
    1.8
  );

  const resolvedTextColor =
    preset.textColor || preset.overrideValues?.textColor || '#0F172A';
  const resolvedTextOp =
    preset.textOpacity ?? preset.overrideValues?.textOpacity ?? 1;

  // Area Highlight & Text Highlight: strictly borderless swatch ONLY
  if (tool === 'area-highlight' || tool === 'highlight') {
    const hlColor = fill === 'none' ? '#FFF300' : fill;
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <rect
          x="2"
          y="3"
          width="16"
          height="12"
          rx="2"
          fill={hlColor}
          fillOpacity={Math.max(0.25, fillOp)}
        />
      </svg>
    );
  }

  // Oval / Circle tool
  if (tool === 'oval') {
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <ellipse
          cx="10"
          cy="9"
          rx="7.5"
          ry="6"
          fill={fill}
          fillOpacity={fill === 'none' ? 0 : Math.max(0.2, fillOp)}
          stroke={border}
          strokeOpacity={borderOp}
          strokeWidth="2"
          strokeDasharray={dash}
        />
      </svg>
    );
  }

  // Revision Cloud tool
  if (tool === 'cloud') {
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <path
          d="M 5.5 14 C 3 14 2 12.2 2.4 10.2 C 1.8 8.2 3.2 6.2 5.2 6.2 C 6.2 4 8.6 3 10.6 4.2 C 12.6 3.2 15.2 4.4 15.4 6.6 C 17.4 7 18.4 9.2 17.4 11 C 17.8 12.8 16.4 14 14.5 14 Z"
          fill={fill}
          fillOpacity={fill === 'none' ? 0 : Math.max(0.2, fillOp)}
          stroke={border}
          strokeOpacity={borderOp}
          strokeWidth="1.75"
          strokeDasharray={dash}
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Line tool
  if (tool === 'line') {
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <line
          x1="3"
          y1="14"
          x2="17"
          y2="4"
          stroke={border === 'none' ? '#DC2626' : border}
          strokeOpacity={Math.max(0.2, borderOp)}
          strokeWidth="2.4"
          strokeDasharray={dash}
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Arrow tool
  if (tool === 'arrow') {
    const c = border === 'none' ? '#DC2626' : border;
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <g opacity={Math.max(0.2, borderOp)}>
          <line
            x1="3"
            y1="14"
            x2="15"
            y2="5.5"
            stroke={c}
            strokeWidth="2"
            strokeDasharray={dash}
            strokeLinecap="round"
          />
          <polygon points="18,3.5 11.8,4.6 15,9.2" fill={c} />
        </g>
      </svg>
    );
  }

  // Distance tool
  if (tool === 'distance') {
    const c = border === 'none' ? '#DC2626' : border;
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <g opacity={Math.max(0.2, borderOp)}>
          <line
            x1="3"
            y1="9"
            x2="17"
            y2="9"
            stroke={c}
            strokeWidth="1.8"
            strokeDasharray={dash}
          />
          <line x1="3" y1="5" x2="3" y2="13" stroke={c} strokeWidth="1.8" strokeLinecap="round" />
          <line x1="17" y1="5" x2="17" y2="13" stroke={c} strokeWidth="1.8" strokeLinecap="round" />
        </g>
      </svg>
    );
  }

  // Checkmark tool
  if (tool === 'checkmark') {
    const c = border === 'none' ? '#000000' : border;
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <polyline
          points="3.5,10 8,14.5 16.5,4"
          fill="none"
          stroke={c}
          strokeOpacity={Math.max(0.2, borderOp)}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Stamp tool
  if (tool === 'stamp') {
    const c = border === 'none' ? '#DC2626' : border;
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <rect
          x="2"
          y="3.5"
          width="16"
          height="11"
          rx="1.5"
          fill="none"
          stroke={c}
          strokeOpacity={Math.max(0.2, borderOp)}
          strokeWidth="1.8"
        />
        <text
          x="10"
          y="12"
          textAnchor="middle"
          fontSize="8.5"
          fontWeight="700"
          fill={c}
          fillOpacity={Math.max(0.2, borderOp)}
        >
          S
        </text>
      </svg>
    );
  }

  // Typewriter Presets (Locked Default 1 + independent custom/stock Typewriter presets)
  if (tool === 'typewriter') {
    const hasBorder = border !== 'none' && borderOp > 0;
    const hasFill = fill !== 'none' && fillOp > 0;
    const showBox = !preset.isLocked && (hasBorder || hasFill);
    if (!showBox) {
      return (
        <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
          <text
            x="10"
            y="12.8"
            textAnchor="middle"
            fontSize="11.5"
            fontWeight="800"
            fontFamily="sans-serif"
            fill={resolvedTextColor}
            fillOpacity={resolvedTextOp}
          >
            A
          </text>
        </svg>
      );
    }
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <rect
          x="2"
          y="3"
          width="16"
          height="12"
          rx="1.5"
          fill={fill}
          fillOpacity={hasFill ? Math.max(0.25, fillOp) : 0}
          stroke={hasBorder ? border : '#CBD5E1'}
          strokeOpacity={hasBorder ? borderOp : 0.9}
          strokeWidth={hasBorder ? '1.7' : '0.9'}
          strokeDasharray={hasBorder ? dash : '2 1.5'}
        />
        <text
          x="10"
          y="12.4"
          textAnchor="middle"
          fontSize="10"
          fontWeight="800"
          fontFamily="sans-serif"
          fill={resolvedTextColor}
          fillOpacity={resolvedTextOp}
        >
          A
        </text>
      </svg>
    );
  }

  // Callout tool
  if (tool === 'callout') {
    const hasBorder = border !== 'none' && borderOp > 0;
    const hasFill = fill !== 'none' && fillOp > 0;
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <line
          x1="5"
          y1="12"
          x2="2"
          y2="16"
          stroke={hasBorder ? border : '#DC2626'}
          strokeOpacity={hasBorder ? borderOp : 0.65}
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <rect
          x="4"
          y="2"
          width="14"
          height="11"
          rx="1.5"
          fill={fill}
          fillOpacity={hasFill ? Math.max(0.25, fillOp) : 0}
          stroke={hasBorder ? border : '#CBD5E1'}
          strokeOpacity={hasBorder ? borderOp : 0.9}
          strokeWidth={hasBorder ? '1.7' : '0.9'}
          strokeDasharray={hasBorder ? dash : '2 1.5'}
        />
        <text
          x="11"
          y="10.4"
          textAnchor="middle"
          fontSize="8.5"
          fontWeight="800"
          fontFamily="sans-serif"
          fill={resolvedTextColor}
          fillOpacity={resolvedTextOp}
        >
          A
        </text>
      </svg>
    );
  }

  // Form Fields (border + fill + text/mark preview)
  if (
    tool === 'form-textfield' ||
    tool === 'form-dropdown' ||
    tool === 'form-listbox' ||
    tool === 'form-button' ||
    tool === 'form-checkbox' ||
    tool === 'form-radio'
  ) {
    const hasBorder = border !== 'none' && borderOp > 0;
    const hasFill = fill !== 'none' && fillOp > 0;
    const presetFormBorderStyle =
      preset.saveMoreOptions && preset.overrideKeys.includes('formBorderStyle')
        ? preset.overrideValues.formBorderStyle
        : undefined;
    const formDash = presetFormBorderStyle === 'dashed' ? '3 2' : dash;
    if (tool === 'form-radio') {
      return (
        <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
          <circle
            cx="10"
            cy="9"
            r="6.5"
            fill={hasFill ? fill : 'none'}
            fillOpacity={hasFill ? Math.max(0.25, fillOp) : 0}
            stroke={hasBorder ? border : '#CBD5E1'}
            strokeOpacity={hasBorder ? borderOp : 0.9}
            strokeWidth={hasBorder ? '1.6' : '0.9'}
            strokeDasharray={hasBorder ? formDash : '2 1.5'}
          />
          <circle cx="10" cy="9" r="3" fill={resolvedTextColor} fillOpacity={resolvedTextOp} />
        </svg>
      );
    }
    if (tool === 'form-checkbox') {
      return (
        <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
          <rect
            x="3.5"
            y="2.5"
            width="13"
            height="13"
            rx="1.8"
            fill={hasFill ? fill : 'none'}
            fillOpacity={hasFill ? Math.max(0.25, fillOp) : 0}
            stroke={hasBorder ? border : '#CBD5E1'}
            strokeOpacity={hasBorder ? borderOp : 0.9}
            strokeWidth={hasBorder ? '1.6' : '0.9'}
            strokeDasharray={hasBorder ? formDash : '2 1.5'}
          />
          <polyline
            points="6.2,9.2 8.8,11.8 13.8,6.2"
            fill="none"
            stroke={resolvedTextColor}
            strokeOpacity={resolvedTextOp}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    }
    const isUnderlineBorder = hasBorder && presetFormBorderStyle === 'underline';
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        {isUnderlineBorder ? (
          <>
            {hasFill && (
              <rect
                x="2"
                y="3"
                width="16"
                height="12"
                rx="1.5"
                fill={fill}
                fillOpacity={Math.max(0.25, fillOp)}
              />
            )}
            <line
              x1="2"
              y1="15"
              x2="18"
              y2="15"
              stroke={border}
              strokeOpacity={borderOp}
              strokeWidth="1.8"
            />
          </>
        ) : (
          (hasBorder || hasFill) && (
            <rect
              x="2"
              y="3"
              width="16"
              height="12"
              rx="1.5"
              fill={hasFill ? fill : 'none'}
              fillOpacity={hasFill ? Math.max(0.25, fillOp) : 0}
              stroke={hasBorder ? border : '#CBD5E1'}
              strokeOpacity={hasBorder ? borderOp : 0.9}
              strokeWidth={hasBorder ? '1.6' : '0.9'}
              strokeDasharray={hasBorder ? formDash : '2 1.5'}
            />
          )
        )}
        <text
          x="10"
          y="12.4"
          textAnchor="middle"
          fontSize="10"
          fontWeight="700"
          fontFamily="sans-serif"
          fill={resolvedTextColor}
          fillOpacity={resolvedTextOp}
        >
          Aa
        </text>
      </svg>
    );
  }

  // Textbox Presets
  if (tool === 'textbox') {
    const hasBorder = border !== 'none' && borderOp > 0;
    const hasFill = fill !== 'none' && fillOp > 0;
    return (
      <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
        <rect
          x="2"
          y="3"
          width="16"
          height="12"
          rx="1.5"
          fill={fill}
          fillOpacity={hasFill ? Math.max(0.25, fillOp) : 0}
          stroke={hasBorder ? border : '#CBD5E1'}
          strokeOpacity={hasBorder ? borderOp : 0.9}
          strokeWidth={hasBorder ? '1.7' : '0.9'}
          strokeDasharray={hasBorder ? dash : '2 1.5'}
        />
        <text
          x="10"
          y="12.4"
          textAnchor="middle"
          fontSize="10"
          fontWeight="800"
          fontFamily="sans-serif"
          fill={resolvedTextColor}
          fillOpacity={resolvedTextOp}
        >
          A
        </text>
      </svg>
    );
  }

  // Rectangle & Default Shape Preview
  return (
    <svg width="20" height="18" viewBox="0 0 20 18" className="block shrink-0">
      <rect
        x="2.5"
        y="3"
        width="15"
        height="12"
        rx="1.5"
        fill={fill}
        fillOpacity={fill === 'none' ? 0 : Math.max(0.2, fillOp)}
        stroke={border}
        strokeOpacity={borderOp}
        strokeWidth="2"
        strokeDasharray={dash}
      />
      {fill === 'none' && (
        <line
          x1="4"
          y1="14"
          x2="16"
          y2="4"
          stroke="#DC2626"
          strokeWidth="1.1"
          strokeOpacity="0.5"
        />
      )}
    </svg>
  );
};
