import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TimeInput } from '@astryxdesign/core/TimeInput';
import type { ISOTimeString } from '@astryxdesign/core/TimeInput';
import { Selector } from '@astryxdesign/core/Selector';
import { message } from '@/components/common/LegacyAntdControls';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../../app/auth-context';
import { createScheduledJob, testDataSource } from '../../../services/api';
import { useTenant } from '../../../app/tenant-context';
import { VisualFieldMapper } from '../../integrations/components/VisualFieldMapper';
import { mappingToScript, type MappingDefinition } from '../../integrations/components/visual-mapper';
import '../../integrations/routes/easy-create.css';

const exampleRows = [
  { id: 101, status: 'ready', amount: 25.5 },
  { id: 102, status: 'ready', amount: 18 },
];
const cronFor = (preset: string, time: string) => {
  const [hour, minute] = time.split(':').map(Number);
  if (preset === '15m') return { type: 'INTERVAL', intervalMs: 900000 };
  if (preset === 'hour') return { type: 'INTERVAL', intervalMs: 3600000 };
  return { type: 'CRON', expression: preset === 'weekday' ? `${minute} ${hour} * * 1-5` : `${minute} ${hour} * * *` };
};
const upcoming = (schedule: any, timezone: string) => {
  const formatRun = (date: Date) =>
    new Intl.DateTimeFormat('en', {
      timeZone: timezone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(date);
  if (schedule.type === 'INTERVAL')
    return [1, 2, 3].map((i) => formatRun(new Date(Date.now() + schedule.intervalMs * i)));
  const match = schedule.expression.match(/^(\d+) (\d+) \* \* (\*|1-5)$/);
  if (!match) return ['Next runs are calculated after saving this custom schedule.'];
  const [, minute, hour, days] = match;
  const now = new Date();
  const localDateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const datePart = (type: string) => Number(localDateParts.find((part) => part.type === type)?.value);
  const start = new Date(Date.UTC(datePart('year'), datePart('month') - 1, datePart('day')));
  const found: string[] = [];
  for (let offset = 0; offset < 14 && found.length < 3; offset++) {
    const day = new Date(start);
    day.setUTCDate(start.getUTCDate() + offset);
    const weekday = day.getUTCDay();
    if (days === '1-5' && weekday > 5) continue;
    const targetTime = Date.UTC(
      day.getUTCFullYear(),
      day.getUTCMonth(),
      day.getUTCDate(),
      Number(hour),
      Number(minute)
    );
    let candidate = targetTime;
    for (let correction = 0; correction < 2; correction++) {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(new Date(candidate));
      const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
      candidate += targetTime - Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'));
    }
    const run = new Date(candidate);
    if (run.getTime() > Date.now()) found.push(formatRun(run));
  }
  return found;
};

export function ScheduledGuidedCreateRoute() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const { orgId } = useTenant();
  const { user } = useAuth();
  const readonly = user?.role === 'VIEWER';
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [preset, setPreset] = useState('day');
  const [time, setTime] = useState('09:00');
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [source, setSource] = useState('API');
  const [apiUrl, setApiUrl] = useState('');
  const [apiMethod, setApiMethod] = useState('GET');
  const [apiHeaders, setApiHeaders] = useState('{}');
  const [sqlQuery, setSqlQuery] = useState('');
  const [sqlConnectionString, setSqlConnectionString] = useState('');
  const [mongoConnectionString, setMongoConnectionString] = useState('');
  const [mongoDatabase, setMongoDatabase] = useState('');
  const [mongoCollection, setMongoCollection] = useState('');
  const [mongoPipeline, setMongoPipeline] = useState('[]');
  const [sample, setSample] = useState<any[]>(exampleRows);
  const [targetUrl, setTargetUrl] = useState('');
  const [authType, setAuthType] = useState('NONE');
  const [token, setToken] = useState('');
  const [authHeaderName, setAuthHeaderName] = useState('X-API-Key');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [mapping, setMapping] = useState<MappingDefinition>({ version: 1, rows: [] });
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [customCron, setCustomCron] = useState('0 9 * * *');
  const schedule = useMemo(
    () =>
      preset === 'custom' ? { type: 'CRON', expression: customCron, timezone } : { ...cronFor(preset, time), timezone },
    [preset, customCron, time, timezone]
  );
  const runs = useMemo(() => upcoming(schedule, timezone), [schedule, timezone]);
  const fullForm = () =>
    navigate(`/scheduled-jobs/new?fullForm=1${params.get('orgId') ? `&orgId=${params.get('orgId')}` : ''}`);
  const dataSource: any =
    source === 'API'
      ? { type: 'API', url: apiUrl, method: apiMethod, headers: JSON.parse(apiHeaders || '{}') }
      : source === 'SQL'
        ? { type: 'SQL', query: sqlQuery, ...(sqlConnectionString ? { connectionString: sqlConnectionString } : {}) }
        : {
            type: 'MONGODB',
            connectionString: mongoConnectionString,
            database: mongoDatabase,
            collection: mongoCollection,
            pipeline: JSON.parse(mongoPipeline || '[]'),
          };
  const trySource = async () => {
    if (readonly) return;
    setTesting(true);
    try {
      const result = await testDataSource(dataSource, orgId);
      if (!result.success) throw new Error(result.error || result.message || 'Could not get data');
      const rows = Array.isArray(result.sampleData)
        ? result.sampleData
        : result.sampleData?.rows || result.sampleData?.data || [];
      setSample(rows);
      message.success(`${result.recordsFetched ?? rows.length} rows found`);
    } catch (error: any) {
      message.error(error?.message || 'Could not try this data source');
    } finally {
      setTesting(false);
    }
  };
  const create = async () => {
    if (readonly) return;
    if (!name.trim() || !targetUrl.trim()) {
      message.error('Add a job name and destination URL.');
      return;
    }
    setSaving(true);
    try {
      const authConfig =
        authType === 'BEARER'
          ? { token }
          : authType === 'API_KEY'
            ? { headerName: authHeaderName, apiKey: token }
            : authType === 'BASIC'
              ? { username, password }
              : {};
      const payload: any = {
        name,
        direction: 'SCHEDULED',
        type: name.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
        isActive: true,
        schedule,
        dataSource,
        transformation: {
          mode: 'SCRIPT',
          script: mapping.rows.length ? mappingToScript(mapping.rows) : 'return payload;',
        },
        outgoingAuthType: authType,
        outgoingAuthConfig: authConfig,
        destinationType: 'HTTP_API',
        targetUrl,
        httpMethod: 'POST',
      };
      await createScheduledJob(payload, orgId);
      await queryClient.invalidateQueries({ queryKey: ['scheduled-jobs'] });
      message.success('Scheduled job created');
      navigate(`/scheduled-jobs?orgId=${orgId}`);
    } catch (error: any) {
      message.error(error?.message || 'Could not create the scheduled job');
    } finally {
      setSaving(false);
    }
  };
  const dataExample = sample[0] || {};
  const select = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    options: { value: string; label: string }[]
  ) => <Selector label={label} value={value} onChange={(next) => next && onChange(next)} options={options} />;
  const input = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    type: 'text' | 'password' | 'url' = 'text',
    placeholder?: string
  ) => <TextInput label={label} value={value} onChange={onChange} type={type} placeholder={placeholder} />;
  const steps = ['When', 'Get the data', 'Send it'];
  const descriptions = [
    'Choose when this job runs.',
    'Choose where the job reads its data.',
    'Map the data and choose its destination.',
  ];
  return (
    <VStack as="main" gap={4} padding={5} className="easy-create">
      <HStack justify="between" align="start" wrap="wrap" className="easy-create__header">
        <VStack gap={1}>
          <Text type="label" color="accent">
            STEP {step + 1} OF 3
          </Text>
          <Heading level={1}>{steps[step]}</Heading>
          <Text color="secondary">{descriptions[step]}</Text>
        </VStack>
        <Button label="Open the full form" variant="ghost" onClick={fullForm} />
      </HStack>
      {step === 0 && (
        <Card padding={4}>
          <VStack gap={3}>
            {input('Job name', name, setName, 'text', 'Name this job')}
            {select('Run schedule', preset, setPreset, [
              { value: '15m', label: 'Every 15 minutes' },
              { value: 'hour', label: 'Every hour' },
              { value: 'day', label: 'Every day at a time' },
              { value: 'weekday', label: 'Every weekday at a time' },
              { value: 'custom', label: 'Custom cron' },
            ])}
            {['day', 'weekday'].includes(preset) && (
              <TimeInput label="Time" value={time as ISOTimeString} onChange={(next) => next && setTime(next)} />
            )}
            {preset === 'custom' && input('Cron expression', customCron, setCustomCron)}
            {input('Timezone', timezone, setTimezone)}
            <VStack gap={1} className="easy-create__sample">
              <Text>Next 3 runs</Text>
              {runs.map((run, index) => (
                <Text key={`${run}-${index}`}>
                  {run} ({timezone})
                </Text>
              ))}
            </VStack>
          </VStack>
        </Card>
      )}
      {step === 1 && (
        <Card padding={4}>
          <VStack gap={3}>
            {select('Data source', source, setSource, [
              { value: 'API', label: 'Call an API' },
              { value: 'SQL', label: 'Query a database (SQL)' },
              { value: 'MONGODB', label: 'Query MongoDB' },
            ])}
            {source === 'API' && (
              <>
                {input('API URL', apiUrl, setApiUrl, 'url', 'https://api.example.com/data')}
                {select(
                  'Method',
                  apiMethod,
                  setApiMethod,
                  ['GET', 'POST'].map((value) => ({ value, label: value }))
                )}
                <TextArea label="Headers (JSON)" rows={3} value={apiHeaders} onChange={setApiHeaders} />
              </>
            )}
            {source === 'SQL' && (
              <>
                {input('Database connection string', sqlConnectionString, setSqlConnectionString, 'password')}
                <TextArea
                  label="SQL query"
                  rows={6}
                  value={sqlQuery}
                  onChange={setSqlQuery}
                  placeholder="SELECT id, status FROM records"
                />
              </>
            )}
            {source === 'MONGODB' && (
              <>
                {input('Connection string', mongoConnectionString, setMongoConnectionString, 'password')}
                {input('Database', mongoDatabase, setMongoDatabase)}
                {input('Collection', mongoCollection, setMongoCollection)}
                <TextArea label="Pipeline (JSON)" rows={5} value={mongoPipeline} onChange={setMongoPipeline} />
              </>
            )}
            <HStack gap={2} align="center">
              <Button
                label="Try it"
                variant="secondary"
                isDisabled={readonly}
                isLoading={testing}
                onClick={trySource}
              />
              <Text color="secondary">{sample.length} sample rows available</Text>
            </HStack>
            {sample.length > 0 && (
              <pre className="easy-create__sample">{JSON.stringify(sample.slice(0, 3), null, 2)}</pre>
            )}
            {readonly && (
              <Text color="secondary">Read-only access: you can review setup, but cannot create or test.</Text>
            )}
          </VStack>
        </Card>
      )}
      {step === 2 && (
        <Card padding={4}>
          <VStack gap={3}>
            {input('Destination URL', targetUrl, setTargetUrl, 'url', 'https://api.example.com/results')}
            {select('Sign-in', authType, setAuthType, [
              { value: 'NONE', label: 'No sign-in' },
              { value: 'BEARER', label: 'Bearer token' },
              { value: 'API_KEY', label: 'API key' },
              { value: 'BASIC', label: 'Username and password' },
            ])}
            {(authType === 'BEARER' || authType === 'API_KEY') &&
              input(authType === 'BEARER' ? 'Token' : 'API key', token, setToken, 'password')}
            {authType === 'API_KEY' && input('Header name', authHeaderName, setAuthHeaderName)}
            {authType === 'BASIC' && (
              <>
                {input('Username', username, setUsername)}
                {input('Password', password, setPassword, 'password')}
              </>
            )}
            <VisualFieldMapper
              payload={dataExample}
              definition={mapping}
              onChange={(definition) => setMapping(definition)}
              onWriteCode={() => message.info('Use the full form to write a custom transformation.')}
            />
          </VStack>
        </Card>
      )}
      <HStack justify="between" align="center" className="easy-create__footer">
        <Button
          label="Back"
          variant="secondary"
          isDisabled={step === 0}
          onClick={() => setStep((current) => Math.max(0, current - 1))}
        />
        <HStack gap={2} align="center">
          <Button label="Cancel" variant="ghost" onClick={() => navigate(`/scheduled-jobs?orgId=${orgId}`)} />
          {step < 2 ? (
            <Button label="Next" variant="primary" onClick={() => setStep((current) => Math.min(2, current + 1))} />
          ) : (
            <Button label="Create" variant="primary" isDisabled={readonly} isLoading={saving} onClick={create} />
          )}
        </HStack>
      </HStack>
    </VStack>
  );
}
