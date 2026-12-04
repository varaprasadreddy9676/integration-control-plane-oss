import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Input, Select, Space, message } from '@/components/common/LegacyAntdControls';
import { Alert } from 'antd';
import { Button } from '../../../components/common/LegacyButton';
import { Typography } from '@/components/common/LegacyTypography';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../../app/auth-context';
import { createScheduledJob, testDataSource } from '../../../services/api';
import { useTenant } from '../../../app/tenant-context';
import { VisualFieldMapper } from '../../integrations/components/VisualFieldMapper';
import { mappingToScript, type MappingDefinition } from '../../integrations/components/visual-mapper';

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
  if (schedule.type === 'INTERVAL')
    return [1, 2, 3].map((i) =>
      new Date(Date.now() + schedule.intervalMs * i).toLocaleString(undefined, { timeZone: timezone })
    );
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
    if (run.getTime() > Date.now()) found.push(run.toLocaleString(undefined, { timeZone: timezone }));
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
  return (
    <main className="page-template" style={{ maxWidth: 980, margin: '0 auto', padding: 24 }}>
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        <div>
          <Typography.Title level={2}>New scheduled job</Typography.Title>
          <Typography.Text>
            Step {step + 1} of 3 · {['When', 'Get the data', 'Send it'][step]}
          </Typography.Text>
          <br />
          <Button type="link" onClick={fullForm}>
            Open the full form
          </Button>
        </div>
        {step === 0 && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <label>
              Job name
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name this job" />
            </label>
            <label>
              Run schedule
              <Select
                value={preset}
                onChange={setPreset}
                style={{ width: '100%' }}
                options={[
                  { value: '15m', label: 'Every 15 minutes' },
                  { value: 'hour', label: 'Every hour' },
                  { value: 'day', label: 'Every day at a time' },
                  { value: 'weekday', label: 'Every weekday at a time' },
                  { value: 'custom', label: 'Custom cron' },
                ]}
              />
            </label>
            {['day', 'weekday'].includes(preset) && (
              <label>
                Time
                <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
              </label>
            )}
            {preset === 'custom' && (
              <label>
                Cron expression
                <Input value={customCron} onChange={(e) => setCustomCron(e.target.value)} />
              </label>
            )}
            <label>
              Timezone
              <Input value={timezone} onChange={(e) => setTimezone(e.target.value)} />
            </label>
            <Alert
              type="info"
              message="Next 3 runs"
              description={
                <ul>
                  {runs.map((run) => (
                    <li key={run}>
                      {run} ({timezone})
                    </li>
                  ))}
                </ul>
              }
            />
          </Space>
        )}
        {step === 1 && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Select
              value={source}
              onChange={setSource}
              style={{ width: '100%' }}
              options={[
                { value: 'API', label: 'Call an API' },
                { value: 'SQL', label: 'Query a database (SQL)' },
                { value: 'MONGODB', label: 'Query MongoDB' },
              ]}
            />
            {source === 'API' && (
              <>
                <label>
                  API URL
                  <Input
                    value={apiUrl}
                    onChange={(e) => setApiUrl(e.target.value)}
                    placeholder="https://api.example.com/data"
                  />
                </label>
                <label>
                  Method
                  <Select
                    value={apiMethod}
                    onChange={setApiMethod}
                    options={['GET', 'POST'].map((x) => ({ value: x, label: x }))}
                  />
                </label>
                <label>
                  Headers (JSON)
                  <Input.TextArea rows={3} value={apiHeaders} onChange={(e) => setApiHeaders(e.target.value)} />
                </label>
              </>
            )}
            {source === 'SQL' && (
              <>
                <label>
                  Database connection string
                  <Input.Password
                    value={sqlConnectionString}
                    onChange={(e) => setSqlConnectionString(e.target.value)}
                  />
                </label>
                <label>
                  SQL query
                  <Input.TextArea
                    rows={6}
                    value={sqlQuery}
                    onChange={(e) => setSqlQuery(e.target.value)}
                    placeholder="SELECT id, status FROM records"
                  />
                </label>
              </>
            )}
            {source === 'MONGODB' && (
              <>
                <label>
                  Connection string
                  <Input.Password
                    value={mongoConnectionString}
                    onChange={(e) => setMongoConnectionString(e.target.value)}
                  />
                </label>
                <label>
                  Database
                  <Input value={mongoDatabase} onChange={(e) => setMongoDatabase(e.target.value)} />
                </label>
                <label>
                  Collection
                  <Input value={mongoCollection} onChange={(e) => setMongoCollection(e.target.value)} />
                </label>
                <label>
                  Pipeline (JSON)
                  <Input.TextArea rows={5} value={mongoPipeline} onChange={(e) => setMongoPipeline(e.target.value)} />
                </label>
              </>
            )}
            <Button disabled={readonly} loading={testing} onClick={trySource}>
              Try it
            </Button>
            {sample.length > 0 && (
              <Alert
                type="success"
                message={`${sample.length} sample rows available`}
                description={<pre>{JSON.stringify(sample.slice(0, 3), null, 2)}</pre>}
              />
            )}
            {readonly && (
              <Typography.Text>Read-only access: you can review setup, but cannot create or test.</Typography.Text>
            )}
          </Space>
        )}
        {step === 2 && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <label>
              Destination URL
              <Input
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                placeholder="https://api.example.com/results"
              />
            </label>
            <label>
              Sign-in
              <Select
                value={authType}
                onChange={setAuthType}
                options={[
                  { value: 'NONE', label: 'No sign-in' },
                  { value: 'BEARER', label: 'Bearer token' },
                  { value: 'API_KEY', label: 'API key' },
                  { value: 'BASIC', label: 'Username and password' },
                ]}
              />
            </label>
            {(authType === 'BEARER' || authType === 'API_KEY') && (
              <label>
                {authType === 'BEARER' ? 'Token' : 'API key'}
                <Input.Password value={token} onChange={(e) => setToken(e.target.value)} />
              </label>
            )}
            {authType === 'API_KEY' && (
              <label>
                Header name
                <Input value={authHeaderName} onChange={(e) => setAuthHeaderName(e.target.value)} />
              </label>
            )}
            {authType === 'BASIC' && (
              <>
                <label>
                  Username
                  <Input value={username} onChange={(e) => setUsername(e.target.value)} />
                </label>
                <label>
                  Password
                  <Input.Password value={password} onChange={(e) => setPassword(e.target.value)} />
                </label>
              </>
            )}
            <VisualFieldMapper
              payload={dataExample}
              definition={mapping}
              onChange={(definition) => setMapping(definition)}
              onWriteCode={() => message.info('Use the full form to write a custom transformation.')}
            />
          </Space>
        )}
        {step > 0 && <Button onClick={() => setStep(step - 1)}>Back</Button>}
        {step < 2 ? (
          <Button type="primary" onClick={() => setStep(step + 1)}>
            Continue
          </Button>
        ) : (
          <Button type="primary" disabled={readonly} loading={saving} onClick={create}>
            Create
          </Button>
        )}
        <Button type="link" onClick={() => navigate(`/scheduled-jobs?orgId=${orgId}`)}>
          Cancel
        </Button>
      </Space>
    </main>
  );
}
