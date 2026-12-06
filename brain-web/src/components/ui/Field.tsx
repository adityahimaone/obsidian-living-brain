import type * as React from 'react';
import {
  Field as SdkField,
  FieldControl as SdkFieldControl,
  FieldDescription as SdkFieldDescription,
  FieldError as SdkFieldError,
  FieldLabel as SdkFieldLabel,
} from '@ui-sdk/react/field';
import { mergeClassName } from '@/lib/utils';

export function UiField({
  className,
  ...props
}: React.ComponentProps<typeof SdkField>) {
  return <SdkField className={mergeClassName('ui-field', className)} {...props} />;
}

export function UiFieldLabel({
  className,
  ...props
}: React.ComponentProps<typeof SdkFieldLabel>) {
  return <SdkFieldLabel className={mergeClassName('ui-field-label', className)} {...props} />;
}

export function UiFieldDescription({
  className,
  ...props
}: React.ComponentProps<typeof SdkFieldDescription>) {
  return <SdkFieldDescription className={mergeClassName('ui-field-desc', className)} {...props} />;
}

export function UiFieldError({
  className,
  ...props
}: React.ComponentProps<typeof SdkFieldError>) {
  return <SdkFieldError className={mergeClassName('ui-field-error', className)} {...props} />;
}

export { SdkFieldControl as UiFieldControl };
