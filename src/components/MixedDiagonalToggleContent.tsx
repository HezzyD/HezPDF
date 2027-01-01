import React from 'react';

export interface MixedDiagonalToggleContentProps {
  /** When true, renders dual diagonal-masked layers: inactive (bottom-right) + active (top-left). */
  mixed: boolean;
  /**
   * Inner layout & padding classes applied identically to both the base layer and the diagonal
   * active overlay layer (and also used when `!mixed`). Keeping padding inside this wrapper
   * while the parent `<button>` uses `relative` and zero padding guarantees pixel-exact alignment
   * with `.ribbon-mixed-toggle`'s 135deg background gradient.
   */
  className?: string;
  children: React.ReactNode;
}

export const MixedDiagonalToggleContent: React.FC<MixedDiagonalToggleContentProps> = ({
  mixed,
  className = 'flex items-center justify-center',
  children,
}) => {
  if (!mixed) {
    return <span className={`w-full h-full ${className}`}>{children}</span>;
  }

  return (
    <>
      <span className={`w-full h-full ribbon-mixed-fg-inactive ${className}`}>
        {children}
      </span>
      <span
        aria-hidden="true"
        className={`pointer-events-none select-none absolute inset-0 w-full h-full ribbon-mixed-fg-active ${className}`}
      >
        {children}
      </span>
    </>
  );
};
