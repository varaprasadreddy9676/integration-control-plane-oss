import { StatusBadge } from '../../../../../components/common/StatusBadge';
import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';

interface SecretDraftActionsProps {
  authType?: string;
  clearedSecrets: string[];
  replacedSecrets: string[];
  isReadOnly?: boolean;
  onClearSecret: (path: string) => void;
  onUndoSecretChange: (path: string) => void;
}

const SECRET_PATH_BY_AUTH_TYPE: Record<string, Array<{ path: string; label: string }>> = {
  API_KEY: [{ path: 'outgoingAuthConfig.apiKey', label: 'API key' }],
  BASIC: [{ path: 'outgoingAuthConfig.password', label: 'Password' }],
  BEARER: [{ path: 'outgoingAuthConfig.token', label: 'Bearer token' }],
  OAUTH2: [{ path: 'outgoingAuthConfig.clientSecret', label: 'Client secret' }],
  OAUTH1: [
    { path: 'outgoingAuthConfig.consumerSecret', label: 'Consumer secret' },
    { path: 'outgoingAuthConfig.tokenSecret', label: 'Token secret' },
  ],
};

/**
 * Explicit replace/clear controls for secret fields in a draft so masked values
 * are never round-tripped.
 */
export const SecretDraftActions = ({
  authType,
  clearedSecrets,
  replacedSecrets,
  isReadOnly = false,
  onClearSecret,
  onUndoSecretChange,
}: SecretDraftActionsProps) => {
  const entries = SECRET_PATH_BY_AUTH_TYPE[String(authType || '').toUpperCase()] || [];
  if (entries.length === 0) return null;

  return (
    <div
      style={{
        marginTop: 'var(--spacing-3)',
        padding: 'var(--spacing-2) var(--spacing-3)',
        border: '1px solid var(--color-border-default, #E2E6EC)',
        borderRadius: 6,
      }}
    >
      <Stack direction="vertical" gap={2}>
        <Text type="supporting" color="secondary">
          Stored secrets remain hidden and unchanged unless you enter a new value or clear them explicitly.
        </Text>
        {entries.map((entry) => {
          const isCleared = clearedSecrets.includes(entry.path);
          const isReplaced = replacedSecrets.includes(entry.path);
          return (
            <Stack key={entry.path} direction="horizontal" justify="between" align="center" gap={2} wrap="wrap">
              <Stack direction="horizontal" align="center" gap={2}>
                <Text type="supporting">{entry.label}</Text>
                {isCleared && <StatusBadge label="Will clear on publish" variant="warning" size="small" />}
                {isReplaced && <StatusBadge label="Replaced in draft" variant="info" size="small" />}
              </Stack>
              {!isReadOnly && (
                <Stack direction="horizontal" gap={1}>
                  {(isCleared || isReplaced) ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      label="Keep live secret"
                      onClick={() => onUndoSecretChange(entry.path)}
                    />
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      label="Clear secret"
                      onClick={() => onClearSecret(entry.path)}
                    />
                  )}
                </Stack>
              )}
            </Stack>
          );
        })}
      </Stack>
    </div>
  );
};
