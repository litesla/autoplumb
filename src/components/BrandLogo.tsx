import React from 'react';

export const BRAND_NAME = 'Autoplamb';
export const BRAND_WORDMARK_SRC = '/images/autoplamb-logo.png';
export const BRAND_WORDMARK_DARK_SRC = '/images/autoplamb-logo-dark.png';
export const BRAND_ICON_SRC = '/images/autoplamb-icon.png';
export const BRAND_ICON_DARK_SRC = '/images/autoplamb-icon-dark.png';

interface BrandLogoProps {
  variant?: 'full' | 'icon';
  surface?: 'auto' | 'light' | 'dark';
  className?: string;
  imgClassName?: string;
}

/**
 * Renders the transparent cutout Autoplamb wordmark or square A-emblem cleanly on both light and dark surfaces.
 * Uses transparent PNGs (navy+blue for light surfaces, white+blue for dark surfaces) with zero background box.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  variant = 'full',
  surface = 'auto',
  className = '',
  imgClassName = '',
}) => {
  const lightSrc = variant === 'icon' ? BRAND_ICON_SRC : BRAND_WORDMARK_SRC;
  const darkSrc = variant === 'icon' ? BRAND_ICON_DARK_SRC : BRAND_WORDMARK_DARK_SRC;
  const alt = BRAND_NAME;
  const defaultSize = variant === 'icon' ? 'h-8 w-8' : 'h-6 sm:h-7 w-auto';

  if (surface === 'dark') {
    return (
      <span className={`inline-flex items-center select-none shrink-0 ${className}`}>
        <img
          src={darkSrc}
          alt={alt}
          className={`object-contain block ${defaultSize} ${imgClassName}`}
        />
      </span>
    );
  }

  if (surface === 'light') {
    return (
      <span className={`inline-flex items-center select-none shrink-0 ${className}`}>
        <img
          src={lightSrc}
          alt={alt}
          className={`object-contain block ${defaultSize} ${imgClassName}`}
        />
      </span>
    );
  }

  return (
    <span className={`inline-flex items-center select-none shrink-0 ${className}`}>
      <img
        src={lightSrc}
        alt={alt}
        className={`object-contain block dark:hidden ${defaultSize} ${imgClassName}`}
      />
      <img
        src={darkSrc}
        alt={alt}
        className={`object-contain hidden dark:block ${defaultSize} ${imgClassName}`}
      />
    </span>
  );
};
