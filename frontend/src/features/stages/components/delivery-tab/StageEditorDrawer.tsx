import { useEffect, useMemo, useState } from 'react';
import { Typography } from '@/components/common/LegacyTypography';
import type { ReactNode } from 'react';
import { Checkbox, Collapse, Drawer, Input, InputNumber, Radio, Select, Space } from "@/components/common/controls";
import { Tab, TabList } from '@astryxdesign/core';
import './stage-editor-drawer.css';
import { useMutation, useQuery } from '@tanstack/react-query';
import type {
  SchemaField,
  SendBindings,
  StageConfig,
  StageRunner,
  StageValidationError,
} from '../../../../services/stages-api';
import { listCredentialOptions, validateStages } from '../../../../services/stages-api';
import { CheckScheduleEditor } from '../../../integrations/components/detail/DeliveryFollowUpSection';
import { hookTitle } from '../../stageLabels';
import { eventDataChoices, KeyValueEditor, SchemaForm, Widget } from './SchemaForm';
import { StageTestPanel } from './StageTestPanel';
import { StepSignIn } from './StepSignIn';
import { errorsForStage, isInline, issueText, outputsOf, RUNNERS_WITHOUT_STAGE_SCHEDULE } from './stageDraft';
import { Button } from '../../../../components/common/LegacyButton';
import { InlineNotice as Notice } from '../../../../components/common';
import { nextWaitOccurrences } from './waitPreview';
import { splitGetValueFields } from './getValueMode';
import { formatDateTimeInZone } from '../../../../utils/format';

const { Text } = Typography;

const WaitOccurrencePreview = ({ config }: { config: Record<string, any> }) => {
  const occurrences = nextWaitOccurrences(config);
  const timezone = config.timezone || config.window?.timezone;
  return (
    <Space direction="vertical" size={4} className="console-width-full" aria-label="Next five wait occurrences">
      <Text strong>Next 5 occurrences</Text>
      {occurrences.length ? occurrences.map((date) => (
        <Text key={date.toISOString()} type="secondary">
          {formatDateTimeInZone(date, timezone)}
        </Text>
      )) : (
        <Text type="secondary">
          Set a local time or send window and choose a named timezone to preview upcoming occurrences.
        </Text>
      )}
    </Space>
  );
};

const OUTPUT_COLUMNS: SchemaField[] = [
  { name: 'name', label: 'Name', widget: 'text' },
  {
    name: 'type',
    label: 'Type',
    widget: 'select',
    options: ['string', 'number', 'boolean', 'object'],
    default: 'string',
  },
  { name: 'sensitive', label: 'Sensitive', widget: 'checkbox' },
];

const WAIT_MODES = [
  { value: 'fixed', label: 'Fixed delay' },
  { value: 'dynamic', label: 'Use a time from data' },
  { value: 'relative', label: 'Offset from a timestamp' },
  { value: 'local-time', label: 'Run at local time' },
  { value: 'window', label: 'Send window' },
];

const waitMode = (config: Record<string, any>) => {
  if (config.dynamicFromData !== undefined) return 'dynamic';
  if (config.relativeToTimestamp !== undefined) return 'relative';
  if (config.untilTime !== undefined) return 'local-time';
  if (config.window !== undefined) return 'window';
  return 'fixed';
};

const configForWaitMode = (mode: string, config: Record<string, any>) => {
  const shared = config.onInvalid === undefined ? {} : { onInvalid: config.onInvalid };
  switch (mode) {
    case 'dynamic': return { ...shared, dynamicFromData: config.dynamicFromData ?? { path: '' } };
    case 'relative': return { ...shared, relativeToTimestamp: config.relativeToTimestamp ?? { path: '', offsetSeconds: 0 } };
    case 'local-time': return { ...shared, untilTime: config.untilTime ?? '09:00', timezone: config.timezone ?? 'org' };
    case 'window': return { ...shared, window: config.window ?? { start: '09:00', end: '17:00', timezone: 'org', onOutside: 'delay' } };
    default: return { ...shared, afterSeconds: config.afterSeconds ?? 60 };
  }
};

const waitFieldsForMode = (fields: SchemaField[], mode: string) => {
  const names: Record<string, string[]> = {
    fixed: ['afterSeconds', 'onInvalid'],
    dynamic: ['dynamicFromData', 'onInvalid'],
    relative: ['relativeToTimestamp', 'onInvalid'],
    'local-time': ['untilTime', 'timezone', 'onInvalid'],
    window: ['window', 'onInvalid'],
  };
  return fields.filter((field) => names[mode]?.includes(field.name));
};

const ERROR_ACTIONS = {
  gate: [
    { value: 'fail_stage', label: 'Fail closed: stop the delivery' },
    { value: 'ignore', label: 'Fail open: carry on as if it passed' },
    { value: 'retry_stage', label: 'Try again at once, then fail closed' },
  ],
  observeInline: [{ value: 'ignore', label: 'Record the error and carry on' }],
  deferred: [
    { value: 'retry_stage', label: 'Try again later, then give up (dead letter)' },
    { value: 'ignore', label: 'Move on to the next check' },
    { value: 'fail_stage', label: 'Stop' },
  ],
};

const Field = ({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) => (
  <Space direction="vertical" size={4} className="console-width-full">
    <Text strong className="ui-extracted-30b80cec02">
      {label}
    </Text>
    {children}
    {hint && !error && (
      <Text type="secondary" className="console-caption-block">
        {hint}
      </Text>
    )}
    {error && (
      <Text type="danger" role="alert" className="console-caption-block">
        {error}
      </Text>
    )}
  </Space>
);

interface StageEditorDrawerProps {
  open: boolean;
  stage: StageConfig | null;
  /** Where the stage is (or will be) in the integration's list. */
  index: number;
  stages: StageConfig[];
  send?: SendBindings | null;
  runners: StageRunner[];
  integrationId?: string;
  integration: Record<string, unknown>;
  samplePayload?: unknown;
  /** The delivery the stage belongs to: its kind, and which one for the server (null: the integration itself). */
  protocol?: string;
  actionIndex?: number | null;
  initialTab?: 'settings' | 'test';
  onApply: (stage: StageConfig) => void;
  onClose: () => void;
}

export interface StageEditorApi {
  draft: StageConfig;
  settings: ReactNode;
  test: ReactNode;
  tab: 'settings' | 'test';
  setTab: (tab: 'settings' | 'test') => void;
  /** Check the stage with the server, then hand it to onApply. */
  apply: () => Promise<void>;
  applying: boolean;
  /** Does the editor hold changes that were not applied yet? */
  changed: boolean;
}

/**
 * The stage editor's state and content, so the same editor serves the drawer and the
 * canvas's inspector: the Settings form, the Test panel, and Apply (which checks the
 * stage with the server before it reaches the integration form).
 */
export const StageEditor = ({
  children,
  open,
  stage,
  index,
  stages,
  send,
  runners,
  integrationId,
  integration,
  samplePayload,
  protocol = 'http',
  actionIndex = null,
  initialTab = 'settings',
  onApply,
}: Omit<StageEditorDrawerProps, 'onClose'> & { children: (editor: StageEditorApi) => ReactNode }) => {
  const [draft, setDraft] = useState<StageConfig | null>(stage);
  const [tab, setTab] = useState(initialTab);
  const [errors, setErrors] = useState<StageValidationError[]>([]);
  useEffect(() => {
    setDraft(stage);
    setTab(initialTab);
    setErrors([]);
  }, [stage, initialTab]);

  const credentials = useQuery({
    queryKey: ['stage-credentials'],
    queryFn: listCredentialOptions,
    enabled: open,
    retry: false,
  });
  const validate = useMutation({ mutationFn: validateStages });

  const runnerOf = (candidate: StageConfig) => runners.find((entry) => entry.type === candidate.runner.type);
  const runner = runners.find((candidate) => candidate.type === draft?.runner.type);
  const { runnerFields, other } = useMemo(() => errorsForStage(errors, index), [errors, index]);
  const errorAt = (path: string) =>
    other.find((error) => error.path === path || error.path.startsWith(`${path}.`) || error.path.startsWith(`${path}[`))
      ?.message;
  // Outputs of stages that run before this one, for {{ }} inputs.
  const earlier = stages.slice(0, index).filter((candidate) => candidate.id !== draft?.id);
  const dataChoices = [
    ...eventDataChoices(samplePayload ?? integration.samplePayload),
    ...earlier.flatMap((candidate) =>
      outputsOf(candidate, runnerOf(candidate)).map((output) => ({
        expression: `stages.${candidate.id}.output.${output.name}`,
        type: output.type,
      }))
    ),
  ];
  const templateFields = runner?.presentation?.templateFields ?? (
    runner?.type === 'send'
      ? ['target.url', 'target.headers', 'target.body']
      : runner?.type === 'http'
        ? ['url', 'headers']
        : runner?.type === 'dedupe' || runner?.type === 'throttle'
          ? ['key']
          : []
  );
  const hasWaitModes = runner?.type === 'wait' && runner.configSchema.fields.some((field) => field.name === 'afterSeconds');
  const getValueMode = draft?.hook === 'before_send' && runner?.type === 'http';
  const { request: requestFields, decision: decisionFields } = getValueMode
    ? splitGetValueFields(runner.configSchema.fields)
    : { request: runner?.configSchema.fields || [], decision: [] };
  const hasLegacyFollowUpSettings = draft?.hook === 'after_delivery'
    && !RUNNERS_WITHOUT_STAGE_SCHEDULE.includes(draft.runner.type);

  if (!draft) return null;
  const update = (patch: Partial<StageConfig>) => setDraft({ ...draft, ...patch });
  const inline = isInline(draft.hook);
  const effect = draft.effect || (inline ? 'gate' : 'observe');
  const errorOptions = inline
    ? effect === 'gate'
      ? ERROR_ACTIONS.gate
      : ERROR_ACTIONS.observeInline
    : ERROR_ACTIONS.deferred;
  const onError = draft.onError || { action: errorOptions[0].value as 'ignore' };
  const legacy = typeof draft.contract === 'string' && draft.contract.startsWith('legacy:');
  const callUrl =
    runner?.type === 'http' && typeof draft.runner.config.url === 'string' ? draft.runner.config.url : undefined;
  const signIn = (
    <StepSignIn
      auth={draft.auth}
      onCredentialSaved={() => void credentials.refetch()}
      onChange={(auth) => update({ auth })}
      credentials={credentials.data}
      url={callUrl}
      errors={{
        credentialRef: errorAt('auth.credentialRef'),
        headers: errorAt('auth.headers'),
        allowedOrigins: errorAt('auth.allowedOrigins'),
      }}
    />
  );

  const apply = async () => {
    const next = [...stages];
    if (index < next.length) next[index] = draft;
    else next.push(draft);
    try {
      const result = await validate.mutateAsync({ integrationId, integration, actionIndex, stages: next, send });
      const mine = result.errors.filter((error) => error.path.startsWith(`stages[${index}]`));
      setErrors(result.errors);
      if (mine.length === 0) onApply(draft);
      else setTab('settings');
    } catch (error) {
      setErrors([{ path: `stages[${index}].name`, message: (error as Error).message }]);
    }
  };

  const settings = (
    <Space direction="vertical" size={16} className="console-width-full">
      {legacy && (
        <Notice
          type="info"
          message={`Moved here from the old ${draft.migratedFrom || 'configuration'}`}
          description="It runs under the rules it always had, so it behaves exactly as before."
        />
      )}
      {draft.shadow && (
        <Notice
          type="warning"
          message="Being compared"
          description="A migration runs this step beside the old configuration to compare them. It has no effect yet."
        />
      )}
      <Field
        label="Name *"
        error={errorAt('name')}
        hint="Shown on the delivery's tab and in results. Renaming keeps the history."
      >
        <Input
          aria-label="Step name"
          value={draft.name}
          maxLength={80}
          onChange={(e) => update({ name: e.target.value })}
        />
      </Field>
      <Text type="secondary">
        {runner?.label || draft.runner.type} · {hookTitle(draft.hook)} · ID <code>{draft.id}</code>
      </Text>

      {inline && (
        <Field label="What it may do" error={errorAt('effect')}>
          <Radio.Group value={effect} onChange={(e) => update({ effect: e.target.value })}>
            <Space direction="vertical">
              <Radio value="gate">
                {draft.hook === 'before_send'
                  ? 'Decide: it can skip or fail the delivery'
                  : 'Record a result after the target responds; it cannot undo an accepted send'}
              </Radio>
              <Radio value="observe">Only record what it finds</Radio>
            </Space>
          </Radio.Group>
        </Field>
      )}

      {runner ? (
        <Space direction="vertical" className="console-width-full">
          {hasWaitModes && (
            <Field label="Wait mode">
              <Select
                aria-label="Wait mode"
                value={waitMode(draft.runner.config)}
                options={WAIT_MODES}
                onChange={(mode) => update({ runner: { ...draft.runner, config: configForWaitMode(mode, draft.runner.config) } })}
              />
            </Field>
          )}
          <SchemaForm
            fields={hasWaitModes ? waitFieldsForMode(requestFields, waitMode(draft.runner.config)) : requestFields}
            value={draft.runner.config}
            errors={runnerFields}
            dataChoices={dataChoices}
            templateFields={templateFields}
            onChange={(config) => update({ runner: { ...draft.runner, config } })}
          />
          {getValueMode && decisionFields.length > 0 && (
            <Collapse
              items={[{
                key: 'answer-status',
                label: "Use the answer to decide the delivery's status",
                children: (
                  <SchemaForm
                    fields={decisionFields}
                    value={draft.runner.config}
                    errors={runnerFields}
                    dataChoices={dataChoices}
                    templateFields={templateFields}
                    onChange={(config) => update({ runner: { ...draft.runner, config } })}
                  />
                ),
              }]}
            />
          )}
        </Space>
      ) : (
        <Notice
          type="warning"
          message={`The ${draft.runner.type} runner is not offered for new steps; its settings are kept as they are.`}
        />
      )}
      {hasWaitModes && <WaitOccurrencePreview config={draft.runner.config} />}

      {runner?.presentation?.outputs?.declaredOnStage && (
        <Field
          label="Outputs"
          error={errorAt('outputs')}
          hint="What later steps and the Send step may use: return { data: { name: value } }."
        >
          <Widget
            field={{ name: 'outputs', label: 'Output', widget: 'rows', columns: OUTPUT_COLUMNS }}
            label="Output"
            value={draft.outputs}
            onChange={(outputs) => update({ outputs })}
          />
        </Field>
      )}

      {hasLegacyFollowUpSettings && (
        <Field label="When it runs" error={errorAt('schedule')}>
          <Radio.Group
            value={draft.schedule?.everySeconds ? 'repeat' : 'times'}
            onChange={(e) =>
              update({
                schedule:
                  e.target.value === 'repeat'
                    ? { everySeconds: 600, maxAgeSeconds: 86400 }
                    : { checkAfterSeconds: [30, 300, 3600, 86400] },
              })
            }
          >
            <Radio value="times">At set times after the send</Radio>
            <Radio value="repeat">Repeat until done</Radio>
          </Radio.Group>
          <Space direction="vertical" className="console-margin-top-2">
            {draft.schedule?.everySeconds ? (
              <Space wrap>
                <Text>Every</Text>
                <InputNumber
                  aria-label="Repeat every (seconds)"
                  min={30}
                  value={draft.schedule.everySeconds}
                  onChange={(v) => update({ schedule: { ...draft.schedule, everySeconds: Number(v) } })}
                />
                <Text>seconds, for at most</Text>
                <InputNumber
                  aria-label="For at most (seconds)"
                  min={60}
                  value={draft.schedule.maxAgeSeconds}
                  onChange={(v) => update({ schedule: { ...draft.schedule, maxAgeSeconds: Number(v) } })}
                />
                <Text>seconds</Text>
              </Space>
            ) : (
              <CheckScheduleEditor
                value={draft.schedule?.checkAfterSeconds}
                onChange={(checkAfterSeconds) => update({ schedule: { checkAfterSeconds } })}
              />
            )}
          </Space>
        </Field>
      )}

      {hasLegacyFollowUpSettings && (
        <Field
          label="Ask this before sending again"
          error={errorAt('verification')}
          hint="Status words that mean the provider does not have the message, such as NOT_FOUND. When someone replays a failed delivery, this check runs first and the message is sent again only if it returns one of these. Leave empty if this check cannot tell."
        >
          <Select
            aria-label="Status words that allow sending again"
            mode="tags" className="console-width-full"
            tokenSeparators={[',', ' ']}
            value={draft.verification?.resendWhen || []}
            onChange={(words: string[]) => {
              const resendWhen = [...new Set(words.map((word) => word.trim().toUpperCase()).filter(Boolean))];
              const { verification: _dropped, ...rest } = draft;
              setDraft(resendWhen.length ? { ...rest, verification: { resendWhen } } : rest);
            }}
          />
        </Field>
      )}

      {runner?.type === 'http' && (
        <Space direction="vertical" className="console-width-full">
          <Text strong className="console-display-block">
            Sign-in
          </Text>
          <Text
            type="secondary"
            className="ui-extracted-e8bd2112ae"
          >
            How this step proves who you are to the service it calls.
          </Text>
          {signIn}
        </Space>
      )}

      <Collapse
        bordered={false}
        items={[
          {
            key: 'errors',
            label: 'When it fails',
            children: (
              <Space direction="vertical" size={12} className="console-width-full">
                <Field label="Then" error={errorAt('onError')}>
                  <Select
                    aria-label="When it fails" className="console-width-full"
                    value={onError.action}
                    options={errorOptions}
                    onChange={(action) =>
                      update({
                        onError:
                          action === 'retry_stage'
                            ? {
                                action,
                                maxAttempts: inline ? 2 : 3,
                                ...(inline ? {} : { backoffSeconds: [30, 120, 600] }),
                              }
                            : { action },
                      })
                    }
                  />
                </Field>
                {onError.action === 'retry_stage' && (
                  <Space wrap>
                    <Text>Attempts</Text>
                    <InputNumber
                      aria-label="Attempts"
                      min={2}
                      max={inline ? 3 : 10}
                      value={onError.maxAttempts}
                      onChange={(v) => update({ onError: { ...onError, maxAttempts: Number(v) } })}
                    />
                  </Space>
                )}
                {onError.action === 'retry_stage' && !inline && (
                  <Field label="Wait before each retry">
                    <CheckScheduleEditor
                      value={onError.backoffSeconds}
                      onChange={(backoffSeconds) => update({ onError: { ...onError, backoffSeconds } })}
                    />
                  </Field>
                )}
                {onError.action === 'retry_stage' && (
                  <Checkbox
                    checked={Boolean(onError.allowUncertainSideEffects)}
                    onChange={(e) => update({ onError: { ...onError, allowUncertainSideEffects: e.target.checked } })}
                  >
                    Retry even when a call that changes something got no answer (it may happen twice)
                  </Checkbox>
                )}
                {inline && effect === 'gate' && (
                  <Checkbox
                    checked={Boolean(draft.allowDeliveryRetry)}
                    onChange={(e) => update({ allowDeliveryRetry: e.target.checked })}
                  >
                    {draft.hook === 'before_send'
                      ? 'Let it retry the delivery later (nothing has been sent yet)'
                      : 'Let it ask for the message to be sent again (only with fail(..., { retryDelivery: true }))'}
                  </Checkbox>
                )}
                <Field
                  label="Time limit"
                  error={errorAt('timeoutMs')}
                  hint={inline ? 'Steps inside the delivery share one time budget.' : undefined}
                >
                  <InputNumber
                    aria-label="Time limit in seconds"
                    min={0.1}
                    step={0.5}
                    value={draft.timeoutMs == null ? undefined : draft.timeoutMs / 1000}
                    placeholder={inline ? '3' : '15'}
                    onChange={(v) => update({ timeoutMs: v === null ? undefined : Math.round(Number(v) * 1000) })}
                  />
                </Field>
              </Space>
            ),
          },
          ...(runner?.type === 'http'
            ? []
            : [{ key: 'credential', label: 'Sign-in for calls it makes', children: signIn }]),
          {
            key: 'recording',
            label: 'What is recorded',
            children: (
              <Space direction="vertical" size={12} className="console-width-full">
                <Select
                  aria-label="Recording level" className="console-width-full"
                  value={draft.recording?.level || 'full'}
                  options={[
                    { value: 'full', label: 'Every call, with headers and bodies' },
                    { value: 'errors-only', label: 'Headers and bodies only when something failed' },
                    { value: 'summary', label: 'Method, URL, status and timing only' },
                  ]}
                  onChange={(level) => update({ recording: { ...(draft.recording || {}), level } })}
                />
                <Field
                  label="Personal data: key names to hide anywhere"
                  hint="e.g. phone, recipient. Credentials and tokens are always hidden."
                >
                  <Select
                    aria-label="Sensitive key names"
                    mode="tags" className="console-width-full"
                    value={draft.recording?.sensitiveKeys || []}
                    onChange={(sensitiveKeys: string[]) =>
                      update({
                        recording: {
                          level: draft.recording?.level || 'full',
                          ...(draft.recording || {}),
                          sensitiveKeys,
                        },
                      })
                    }
                  />
                </Field>
                <Field label="Personal data: exact paths to hide" hint="e.g. data[*].to">
                  <Select
                    aria-label="Sensitive paths"
                    mode="tags" className="console-width-full"
                    value={draft.recording?.sensitivePaths || []}
                    onChange={(sensitivePaths: string[]) =>
                      update({
                        recording: {
                          level: draft.recording?.level || 'full',
                          ...(draft.recording || {}),
                          sensitivePaths,
                        },
                      })
                    }
                  />
                </Field>
              </Space>
            ),
          },
          {
            key: 'inputs',
            label: 'Inputs',
            children: (
              <Field
                label="Values the step receives"
                error={errorAt('inputs')}
                hint={
                  'Use {{ event.field }}, {{ delivery.response.body.id }} or an earlier step\'s output; add ?? "default" for a fallback.'
                }
              >
                <KeyValueEditor label="Input" value={draft.inputs} onChange={(inputs) => update({ inputs })} dataChoices={dataChoices} templateEnabled />
                {earlier.some((candidate) => outputsOf(candidate, runnerOf(candidate)).length) && (
                  <Text
                    type="secondary"
                    className="ui-extracted-fe07543ffd"
                  >
                    Available:{' '}
                    {earlier
                      .flatMap((candidate) =>
                        outputsOf(candidate, runnerOf(candidate)).map(
                          (output) => `{{ stages.${candidate.id}.output.${output.name} }}`
                        )
                      )
                      .join('  ')}
                  </Text>
                )}
              </Field>
            ),
          },
        ]}
      />
      {other.filter(
        (error) =>
          !['name', 'effect', 'schedule', 'onError', 'timeoutMs', 'outputs', 'inputs', 'verification'].some((key) =>
            error.path.startsWith(key)
          ) && !error.path.startsWith('auth')
      ).length > 0 && (
        <Notice
          type="error"
          role="alert"
          message="Fix these before applying"
          description={other.map((error) => issueText(error.path, error.message)).join('; ')}
        />
      )}
    </Space>
  );

  return (
    <>
      {children({
        draft,
        settings,
        test: <StageTestPanel stage={draft} integrationId={integrationId} protocol={protocol} eventSample={samplePayload ?? integration.samplePayload} />,
        tab,
        setTab,
        apply,
        applying: validate.isPending,
        changed: JSON.stringify(draft) !== JSON.stringify(stage),
      })}
    </>
  );
};

export const StageEditorDrawer = ({ open, onClose, ...editorProps }: StageEditorDrawerProps) => (
  <StageEditor open={open} {...editorProps}>
    {({ draft, settings, test, tab, setTab, apply, applying }) => (
      <Drawer
        open={open}
        onClose={onClose}
        width={760}
        title={draft.name || 'New step'}
        destroyOnClose
        footer={
          <Space className="ui-extracted-4b2bef2f43">
            <Button onClick={onClose}>Cancel</Button>
            <Button type="primary" loading={applying} onClick={apply}>
              Apply
            </Button>
          </Space>
        }
      >
        <TabList
          role="tablist"
          aria-label="Stage editor sections"
          value={tab}
          onChange={(key) => setTab(key as 'settings' | 'test')}
          hasDivider
          className="stage-editor-tabs"
        >
          <Tab id="stage-settings-panel-tab" value="settings" label="Settings" panelId="stage-settings-panel" />
          <Tab id="stage-test-panel-tab" value="test" label="Test" panelId="stage-test-panel" />
        </TabList>
        <Space
          id="stage-settings-panel"
          direction="vertical"
          className="console-width-full"
          role="tabpanel"
          aria-labelledby="stage-settings-panel-tab"
          hidden={tab !== 'settings'}
          style={{ display: tab === 'settings' ? undefined : 'none' }}
          tabIndex={tab === 'settings' ? 0 : -1}
        >
          {settings}
        </Space>
        <Space
          id="stage-test-panel"
          direction="vertical"
          className="console-width-full"
          role="tabpanel"
          aria-labelledby="stage-test-panel-tab"
          hidden={tab !== 'test'}
          style={{ display: tab === 'test' ? undefined : 'none' }}
          tabIndex={tab === 'test' ? 0 : -1}
        >
          {test}
        </Space>
        <Text type="secondary" className="console-type-caption console-caption-block">
          Applying keeps the change in this form; it takes effect when the integration is saved.
        </Text>
      </Drawer>
    )}
  </StageEditor>
);
