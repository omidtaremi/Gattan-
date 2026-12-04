/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * GATTAN Official Brand Mark — Direction 02 ("The Laminated Fold")
 * 3-stroke geometric G monogram inspired by laminated pastry layers & oven warmth.
 * Used across the Online Storefront (/), Digital Menu (/menu), and ERP (/erp).
 */

import React from 'react';

export interface GattanBrandMarkProps {
  size?: number;
  variant?: 'light' | 'dark' | 'mono';
  className?: string;
}

export const GattanBrandMark: React.FC<GattanBrandMarkProps> = ({
  size = 44,
  variant = 'light',
  className = '',
}) => {
  const outerStroke =
    variant === 'dark' ? '#F7F1E7' : variant === 'mono' ? 'currentColor' : '#493126';
  const upperFoldStroke =
    variant === 'mono' ? 'currentColor' : '#B98250';
  const lowerFoldStroke =
    variant === 'dark' ? '#E8D8C3' : variant === 'mono' ? 'currentColor' : '#85866C';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      <g transform="translate(4 0)">
        <path
          d="M48 16H24C15.1634 16 8 23.1634 8 32C8 40.8366 15.1634 48 24 48H48V32H30"
          stroke={outerStroke}
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M20 26H42"
          stroke={upperFoldStroke}
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="M20 38H38"
          stroke={lowerFoldStroke}
          strokeWidth="3"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
};

export interface GattanBrandLockupProps {
  size?: 'sm' | 'md' | 'lg';
  variant?: 'light' | 'dark';
  titleFa?: string;
  titleEn?: string;
  className?: string;
}

export const GattanBrandLockup: React.FC<GattanBrandLockupProps> = ({
  size = 'md',
  variant = 'light',
  titleFa = 'گاتان',
  titleEn = 'GATTAN',
  className = '',
}) => {
  const markSize = size === 'lg' ? 52 : size === 'sm' ? 36 : 42;
  const primaryColor = variant === 'dark' ? '#F7F1E7' : '#493126';
  const secondaryColor = variant === 'dark' ? '#E8D8C3' : '#835426';

  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <GattanBrandMark size={markSize} variant={variant} className="shrink-0" />
      <span className="flex flex-col text-right leading-none">
        <span
          className={
            size === 'lg'
              ? 'text-[20px] font-bold tracking-tight'
              : size === 'sm'
              ? 'text-[16px] font-bold tracking-tight'
              : 'text-[18px] font-bold tracking-tight'
          }
          style={{ color: primaryColor }}
        >
          {titleFa}
        </span>
        <span
          className="gattan-brand-serif text-[11px] font-semibold uppercase tracking-[0.18em] mt-1"
          style={{ color: secondaryColor }}
          dir="ltr"
        >
          {titleEn}
        </span>
      </span>
    </span>
  );
};
