import type * as React from 'react';
import {
  Input as SdkInput,
  InputClear as SdkInputClear,
  InputGroup as SdkInputGroup,
} from '@ui-sdk/react/input';
import {
  PasswordInput as SdkPasswordInput,
  PasswordInputControl as SdkPasswordInputControl,
  PasswordInputToggle as SdkPasswordInputToggle,
} from '@ui-sdk/react/password-input';
import { IconEye, IconEyeOff } from '@/components/Icons';
import { cn, mergeClassName } from '@/lib/utils';

export function UiInput({
  className,
  ...props
}: React.ComponentProps<typeof SdkInput>) {
  return <SdkInput className={mergeClassName('input-field', className)} {...props} />;
}

export { SdkInputClear as UiInputClear, SdkInputGroup as UiInputGroup };

export interface UiPasswordInputProps {
  id?: string;
  name?: string;
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  autoComplete?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  required?: boolean;
  className?: string;
}

export function UiPasswordInput({
  id,
  name = 'password',
  value,
  onValueChange,
  placeholder,
  autoComplete = 'current-password',
  autoFocus,
  disabled,
  required,
  className,
}: UiPasswordInputProps) {
  return (
    <SdkPasswordInput
      name={name}
      value={value}
      onValueChange={onValueChange}
      autoComplete={autoComplete}
      disabled={disabled}
      required={required}
      className={cn('ui-password-group', className)}
    >
      <SdkPasswordInputControl
        id={id}
        placeholder={placeholder}
        autoFocus={autoFocus}
        className="ui-password-control"
      />
      <SdkPasswordInputToggle
        aria-label="Toggle password visibility"
        className="ui-password-toggle"
      >
        {(state) => (state.visible ? <IconEyeOff size={15} /> : <IconEye size={15} />)}
      </SdkPasswordInputToggle>
    </SdkPasswordInput>
  );
}
