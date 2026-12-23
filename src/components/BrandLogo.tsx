import React from 'react';
import { APP_VERSION } from '../version';

interface BrandMarkProps {
  size?: 'sm' | 'md' | 'lg';
}

export const BrandMark: React.FC<BrandMarkProps> = ({ size = 'md' }) => {
  const dim =
    size === 'sm' ? 'w-7 h-7' : size === 'lg' ? 'w-11 h-11' : 'w-8 h-8';

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={`${dim} shrink-0`}
    >
      <rect x="7" y="7" width="53" height="53" rx="14" fill="#18181b" />
      <rect
        x="3"
        y="3"
        width="53"
        height="53"
        rx="14"
        fill="#F5C518"
        stroke="#18181b"
        strokeWidth="3.5"
      />
      <path
        d="M29.5 12.5L43 17.8V29.2C43 37.8 37.2 44.3 29.5 47.5C21.8 44.3 16 37.8 16 29.2V17.8L29.5 12.5Z"
        fill="#18181b"
      />
      <path
        d="M20.5 30H24.2L26.8 23.2L31.4 36.2L34.1 28.4L36.2 30H38.5"
        stroke="#F5C518"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};

export const BrandLogo: React.FC<{ size?: 'sm' | 'md'; showVersion?: boolean }> = ({
  size = 'md',
  showVersion = true,
}) => {
  const textCls = size === 'sm' ? 'text-lg' : 'text-xl';

  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
      <BrandMark size={size} />
      <span
        className={`font-display ${textCls} font-extrabold tracking-tight text-zinc-950 dark:text-zinc-50`}
      >
        jag<span className="text-[#D99B00] dark:text-[#F5C518]">Aku</span>
      </span>
      {showVersion && (
        <span className="px-1.5 py-0.5 rounded-md border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800/90 text-[10px] font-mono font-bold text-zinc-700 dark:text-zinc-300 leading-none">
          {APP_VERSION}
        </span>
      )}
    </span>
  );
};
