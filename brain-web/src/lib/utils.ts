export function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(' ');
}

export function mergeClassName<S>(
  base: string,
  extra?: string | ((state: S) => string | undefined),
): string | ((state: S) => string) {
  if (typeof extra === 'function') {
    return (state: S) => cn(base, extra(state));
  }
  return cn(base, extra);
}
