import { useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog } from '@astryxdesign/core/Dialog';
import { FileInput } from '@astryxdesign/core/FileInput';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Tab, TabList } from '@astryxdesign/core';
import { bulkImportEvents, bulkImportEventsJSON, downloadImportTemplate } from '../../../services/api';
import { useNotify } from '../../../hooks/useNotify';

interface ImportResult {
  success: boolean;
  summary: {
    total: number;
    successful: number;
    failed: number;
    duplicates: number;
  };
  results: {
    successful: Array<{
      index: number;
      eventId?: string;
      eventType: string;
      status: string;
    }>;
    failed: Array<{
      index: number;
      eventType: string;
      error: string;
      code: string;
    }>;
    duplicates: Array<{
      index: number;
      eventType: string;
      error: string;
      code: string;
    }>;
  };
  parseErrors?: Array<{
    row: number;
    error: string;
  }>;
}

interface BulkImportModalProps {
  open: boolean;
  onClose: () => void;
  /** Called when at least one event was added to the audit. The dialog may stay open to show problems. */
  onSuccess: () => void;
}

const JSON_PLACEHOLDER = `Paste JSON array or object with events array:
[
  {
    "eventType": "APPOINTMENT_SCHEDULED",
    "orgId": 12345,
    "payload": {
      "entityId": 100,
      "doctorId": 50,
      "appointmentDate": "2024-03-20"
    },
    "source": "BULK_IMPORT",
    "sourceId": "optional-id"
  }
]`;

/** The events array in pasted JSON, or the sentence saying why it can't be imported. */
export function parseEventsJson(text: string): { events?: unknown[]; error?: string } {
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch (error: any) {
    return { error: 'Invalid JSON: ' + error.message };
  }
  const events = Array.isArray(parsed) ? parsed : parsed?.events;
  if (!events || !Array.isArray(events)) return { error: 'JSON must contain an "events" array or be an array' };
  return { events };
}

const FIRST = 10;

const events = (count: number) => (count === 1 ? '1 event' : `${count} events`);

/** What really happened, for the banner title. Checking never imports anything, and importing never sends anything. */
export function importOutcome(result: ImportResult, checkOnly: boolean): { title: string; status: 'success' | 'warning' | 'error'; clean: boolean } {
  const { total, successful, failed, duplicates } = result.summary;
  const unread = result.parseErrors?.length ?? 0;
  const clean = failed === 0 && duplicates === 0 && unread === 0 && successful === total;
  const status = clean ? 'success' : successful > 0 ? 'warning' : 'error';
  if (checkOnly) {
    return {
      clean,
      status,
      title: clean
        ? `Check finished: ${total === 1 ? 'the event is' : `all ${total} events are`} valid. Nothing was imported.`
        : 'Check finished with problems. Nothing was imported.',
    };
  }
  if (successful === 0) return { clean, status, title: 'Nothing was imported' };
  return { clean, status, title: clean ? `${events(successful)} added to the audit` : `${events(successful)} added to the audit, some were left out` };
}

/** The first few problems, then how many more there are. */
function Problems({ lines, noun }: { lines: string[]; noun: string }) {
  return (
    <Stack gap={1}>
      {lines.slice(0, FIRST).map((line, index) => (
        <Text key={index}>{line}</Text>
      ))}
      {lines.length > FIRST && <Text type="supporting" color="secondary">{`… and ${lines.length - FIRST} more ${noun}`}</Text>}
    </Stack>
  );
}

export const BulkImportModal = ({ open, onClose, onSuccess }: BulkImportModalProps) => {
  const notify = useNotify();
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [checkOnly, setCheckOnly] = useState(false);
  const [requestError, setRequestError] = useState<{ message: string; rows: string[] } | null>(null);
  const [importMode, setImportMode] = useState<'file' | 'json'>('file');
  const [jsonInput, setJsonInput] = useState('');
  const [continueOnError, setContinueOnError] = useState(true);

  const clearOutcome = () => {
    setResult(null);
    setRequestError(null);
  };

  const handleClose = () => {
    setFile(null);
    setJsonInput('');
    clearOutcome();
    onClose();
  };

  const handleImport = async (validateOnly: boolean) => {
    setImporting(true);
    clearOutcome();
    setCheckOnly(validateOnly);

    try {
      let data: ImportResult;

      if (importMode === 'file') {
        if (!file) {
          notify.error('Please select a file to import');
          return;
        }
        data = await bulkImportEvents(file, validateOnly, continueOnError);
      } else {
        if (!jsonInput.trim()) {
          notify.error('Please enter JSON data to import');
          return;
        }
        const parsed = parseEventsJson(jsonInput);
        if (!parsed.events) {
          notify.error(parsed.error as string);
          return;
        }
        data = await bulkImportEventsJSON(parsed.events, validateOnly, continueOnError);
      }

      setResult(data);

      if (validateOnly) return;
      if (data.summary.successful > 0) onSuccess();
      if (importOutcome(data, false).clean) {
        notify.success(`${events(data.summary.successful)} added to the audit. Nothing was sent.`);
        handleClose();
      }
    } catch (error: any) {
      setRequestError({
        message: error.message || 'The server did not say why. Try again.',
        rows: (error.details?.parseErrors ?? []).map((err: { row: number; error: string }) => `Row ${err.row}: ${err.error}`),
      });
    } finally {
      setImporting(false);
    }
  };

  const templateButtons = (formats: Array<{ format: 'csv' | 'xlsx' | 'json'; label: string }>) =>
    formats.map(({ format, label }) => (
      <Button key={format} label={label} variant="secondary" size="sm" onClick={() => downloadImportTemplate(format)} />
    ));

  const outcome = result && importOutcome(result, checkOnly);
  const notReached = result ? result.summary.total - result.summary.successful - result.summary.failed - result.summary.duplicates : 0;

  return (
    <Dialog isOpen={open} onOpenChange={(next) => { if (!next && !importing) handleClose(); }} aria-label="Import events" purpose="form" width={900}>
      <Stack gap={4} padding={4}>
        <Text type="large">Import events</Text>
        <Banner
          title="Imported events are recorded only. They are not sent to any integration."
          description="They appear in the event audit as skipped. You can import up to 1,000 events at once from a CSV, Excel or JSON file."
          status="info"
        />

        <TabList
          role="tablist"
          aria-label="Import input format"
          value={importMode}
          onChange={(key) => {
            setImportMode(key as 'file' | 'json');
            clearOutcome();
          }}
          hasDivider
        >
          <Tab id="file-upload-tab" value="file" label="File Upload" panelId="file-upload-panel" />
          <Tab id="json-input-tab" value="json" label="JSON Input" panelId="json-input-panel" />
        </TabList>

        <div id="file-upload-panel" role="tabpanel" aria-labelledby="file-upload-tab" hidden={importMode !== 'file'} tabIndex={0}>
          <Stack gap={3}>
            <FileInput label="Select file (CSV, Excel, JSON)" accept=".csv,.xlsx,.xls,.json" value={file} onChange={(files) => { setFile(Array.isArray(files) ? files[0] ?? null : files); clearOutcome(); }} />
            <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
              <Text weight="semibold">Download templates:</Text>
              {templateButtons([{ format: 'xlsx', label: 'Excel' }, { format: 'csv', label: 'CSV' }, { format: 'json', label: 'JSON' }])}
            </Stack>
          </Stack>
        </div>

        <div id="json-input-panel" role="tabpanel" aria-labelledby="json-input-tab" hidden={importMode !== 'json'} tabIndex={0}>
          <Stack gap={3}>
            <TextArea label="Events JSON" placeholder={JSON_PLACEHOLDER} rows={12} value={jsonInput} onChange={(value) => { setJsonInput(value); clearOutcome(); }} />
            <div>{templateButtons([{ format: 'json', label: 'Download JSON template' }])}</div>
          </Stack>
        </div>

        <CheckboxInput label="Import the valid events even if others have problems" description="When this is off, the import stops at the first problem. Events before it are still added." value={continueOnError} onChange={setContinueOnError} />

        {importing && <Text color="secondary">{checkOnly ? 'Checking events…' : 'Importing events…'}</Text>}

        {requestError && (
          <Banner
            status="error"
            title={checkOnly ? 'The events could not be checked' : 'The import failed'}
            description={
              <Stack gap={2}>
                <Text>{requestError.message}</Text>
                {requestError.rows.length > 0 && <Problems noun="rows" lines={requestError.rows} />}
              </Stack>
            }
          />
        )}

        {result && outcome && (
          <Stack gap={3}>
            <Banner
              status={outcome.status}
              title={outcome.title}
              description={[
                `Total ${result.summary.total}`,
                `${checkOnly ? 'Valid' : 'Added'} ${result.summary.successful}`,
                ...(checkOnly ? [] : [`Already recorded ${result.summary.duplicates}`]),
                `With problems ${result.summary.failed}`,
                ...(notReached > 0 ? [`Not looked at ${notReached} (stopped at the first problem)`] : []),
              ].join(' · ')}
            />

            {result.parseErrors && result.parseErrors.length > 0 && (
              <Banner status="warning" title={`${result.parseErrors.length} ${result.parseErrors.length === 1 ? 'row' : 'rows'} could not be read`} description={<Problems noun="rows" lines={result.parseErrors.map((err) => `Row ${err.row}: ${err.error}`)} />} />
            )}

            {result.results.failed.length > 0 && (
              <Banner status="error" title={`${result.results.failed.length} validation failures`} description={<Problems noun="validation errors" lines={result.results.failed.map((err) => `Event ${err.index + 1} (${err.eventType || 'unknown'}): ${err.error}`)} />} />
            )}

            {result.results.duplicates.length > 0 && (
              <Banner status="warning" title={`${events(result.results.duplicates.length)} already recorded`} description="The audit already has these events, so they were not added again." />
            )}
          </Stack>
        )}

        <Stack direction="horizontal" gap={2} justify="end">
          <Button label="Close" variant="secondary" isDisabled={importing} onClick={handleClose} />
          <Button label="Validate only" variant="secondary" isDisabled={importing} isLoading={importing} onClick={() => void handleImport(true)} />
          <Button label="Import events" variant="primary" isDisabled={importing} isLoading={importing} onClick={() => void handleImport(false)} />
        </Stack>
      </Stack>
    </Dialog>
  );
};
