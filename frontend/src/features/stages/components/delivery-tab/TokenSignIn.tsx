import { Input, Space } from '@/components/common/controls';
import { Text } from '../../../../components/common/LegacyTypography';
import type { StageConfig } from '../../../../services/stages-api';
import { KeyValueEditor } from './SchemaForm';

type SignIn = NonNullable<NonNullable<StageConfig['auth']>['signIn']>;

const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
  <div>
    <Text as="div" display="block" weight="semibold" className="console-margin-bottom-1">{label}</Text>
    {children}
    {hint && <Text as="div" display="block" type="supporting" color="secondary">{hint}</Text>}
  </div>
);

/** Where to sign in, what to send, and where the token is in the reply. */
export const TokenSignIn = ({ signIn, onChange }: { signIn: SignIn; onChange: (next: SignIn) => void }) => (
  <Space direction="vertical" size={12} className="console-width-full">
    <Field label="Sign-in address">
      <Input aria-label="Sign-in address" value={signIn.url} placeholder="https://api.example.com/auth/login" onChange={(e) => onChange({ ...signIn, url: e.target.value })} />
    </Field>
    <Field label="What to send" hint="Use {{ credential.<value> }} where a saved value goes.">
      <KeyValueEditor label="Sign-in value" value={signIn.body} onChange={(body) => onChange({ ...signIn, body: body as Record<string, string> })} />
    </Field>
    <Field label="Where the token is in the reply" hint="For example access_token, or data.token.">
      <Input aria-label="Where the token is in the reply" value={signIn.tokenPath} onChange={(e) => onChange({ ...signIn, tokenPath: e.target.value })} />
    </Field>
    <Field label="Token lasts (minutes)">
      <Input
        aria-label="Token lasts (minutes)"
        type="number"
        min={1}
        max={1440}
        value={String(Math.round((signIn.validForSeconds ?? 300) / 60))}
        onChange={(e) => onChange({ ...signIn, validForSeconds: Math.min(Math.max(Number(e.target.value) || 1, 1), 1440) * 60 })}
      />
    </Field>
  </Space>
);
