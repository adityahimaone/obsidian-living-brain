import type * as React from 'react';
import {
  AlertDialog as SdkAlertDialog,
  AlertDialogBackdrop as SdkAlertDialogBackdrop,
  AlertDialogClose as SdkAlertDialogClose,
  AlertDialogContent as SdkAlertDialogContent,
  AlertDialogDescription as SdkAlertDialogDescription,
  AlertDialogTitle as SdkAlertDialogTitle,
  AlertDialogTrigger as SdkAlertDialogTrigger,
} from '@ui-sdk/react/alert-dialog';
import { mergeClassName } from '@/lib/utils';

export const UiAlertDialog = SdkAlertDialog;
export const UiAlertDialogTrigger = SdkAlertDialogTrigger;
export const UiAlertDialogClose = SdkAlertDialogClose;

export function UiAlertDialogBackdrop({
  className,
  ...props
}: React.ComponentProps<typeof SdkAlertDialogBackdrop>) {
  return (
    <SdkAlertDialogBackdrop
      className={mergeClassName('ui-dialog-backdrop ui-alert-dialog-backdrop', className)}
      {...props}
    />
  );
}

export function UiAlertDialogContent({
  className,
  ...props
}: React.ComponentProps<typeof SdkAlertDialogContent>) {
  return (
    <SdkAlertDialogContent
      className={mergeClassName('ui-dialog-content ui-alert-dialog-content', className)}
      {...props}
    />
  );
}

export function UiAlertDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof SdkAlertDialogTitle>) {
  return (
    <SdkAlertDialogTitle
      className={mergeClassName('ui-dialog-title', className)}
      {...props}
    />
  );
}

export function UiAlertDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof SdkAlertDialogDescription>) {
  return (
    <SdkAlertDialogDescription
      className={mergeClassName('ui-dialog-desc', className)}
      {...props}
    />
  );
}
