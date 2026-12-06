import type * as React from 'react';
import { Button as SdkButton } from '@ui-sdk/react/button';
import { cn, mergeClassName } from '@/lib/utils';

export type UiButtonVariant = 'default' | 'primary' | 'accent' | 'danger' | 'ghost';
export type UiButtonSize = 'md' | 'sm' | 'icon';

export interface UiButtonProps extends React.ComponentProps<typeof SdkButton> {
  variant?: UiButtonVariant;
  size?: UiButtonSize;
}

export function UiButton({
  variant = 'default',
  size = 'md',
  className,
  ...props
}: UiButtonProps) {
  const base = cn(
    size === 'icon' ? 'icon-btn' : 'btn',
    variant === 'primary' && 'btn-primary',
    variant === 'accent' && 'btn-accent',
    variant === 'danger' && 'btn-danger',
    variant === 'ghost' && 'btn-ghost',
    size === 'sm' && 'btn-sm',
  );
  return <SdkButton className={mergeClassName(base, className)} {...props} />;
}
