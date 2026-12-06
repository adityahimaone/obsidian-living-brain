import type * as React from 'react';
import {
  Dialog as SdkDialog,
  DialogBackdrop as SdkDialogBackdrop,
  DialogClose as SdkDialogClose,
  DialogContent as SdkDialogContent,
  DialogDescription as SdkDialogDescription,
  DialogTitle as SdkDialogTitle,
  DialogTrigger as SdkDialogTrigger,
} from '@ui-sdk/react/dialog';
import { cn, mergeClassName } from '@/lib/utils';

export const UiDialog = SdkDialog;
export const UiDialogTrigger = SdkDialogTrigger;
export const UiDialogClose = SdkDialogClose;

export function UiDialogBackdrop({
  instant = false,
  className,
  ...props
}: React.ComponentProps<typeof SdkDialogBackdrop> & { instant?: boolean }) {
  return (
    <SdkDialogBackdrop
      data-instant-dialog={instant ? '' : undefined}
      className={mergeClassName(cn('ui-dialog-backdrop', instant && 'ui-dialog-instant'), className)}
      {...props}
    />
  );
}

export function UiDialogContent({
  instant = false,
  alignTop = false,
  className,
  ...props
}: React.ComponentProps<typeof SdkDialogContent> & {
  instant?: boolean;
  alignTop?: boolean;
}) {
  const base = cn(
    'ui-dialog-content',
    alignTop && 'ui-dialog-top',
    instant && 'ui-dialog-instant',
  );
  return (
    <SdkDialogContent
      data-instant-dialog={instant ? '' : undefined}
      className={mergeClassName(base, className)}
      {...props}
    />
  );
}

export function UiDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof SdkDialogTitle>) {
  return <SdkDialogTitle className={mergeClassName('ui-dialog-title', className)} {...props} />;
}

export function UiDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof SdkDialogDescription>) {
  return <SdkDialogDescription className={mergeClassName('ui-dialog-desc', className)} {...props} />;
}
