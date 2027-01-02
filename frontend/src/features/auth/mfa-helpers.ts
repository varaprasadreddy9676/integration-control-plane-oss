export function getApiErrorCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return undefined;
}

export interface MfaVerifyErrorInfo {
  message: string;
  expired: boolean;
  locked: boolean;
}

export function getMfaVerifyErrorInfo(err: unknown): MfaVerifyErrorInfo {
  const code = getApiErrorCode(err);
  if (code === 'MFA_CODE_INVALID') {
    return {
      message: 'That code did not work. Try again or use a backup code.',
      expired: false,
      locked: false,
    };
  }
  if (code === 'MFA_EXPIRED') {
    return {
      message: 'Your sign-in timed out. Sign in again to continue.',
      expired: true,
      locked: false,
    };
  }
  if (code === 'MFA_LOCKED') {
    return {
      message: 'Too many wrong codes. Wait a bit, then sign in again.',
      expired: false,
      locked: true,
    };
  }
  return {
    message: err instanceof Error && err.message ? err.message : 'Could not check the code. Try again.',
    expired: false,
    locked: false,
  };
}

/** Downloads backup codes as a plain text file without putting them in any URL or storage. */
export function downloadBackupCodes(codes: string[]): void {
  const content = [
    'Two-step sign-in backup codes',
    'Each code can be used once if you do not have your authenticator app.',
    '',
    ...codes,
    '',
  ].join('\n');
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = 'backup-codes.txt';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(objectUrl);
}
