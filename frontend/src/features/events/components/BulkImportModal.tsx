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
  onSuccess: () => void;
}

const JSON_PLACEHOLDER = `Paste JSON array or object with events array:
[
  {
    "eventType": "APPOINTMENT_SCHEDULED",
    "tenantId": 12345,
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
  const [importMode, setImportMode] = useState<'file' | 'json'>('file');
  const [jsonInput, setJsonInput] = useState('');
  const [continueOnError, setContinueOnError] = useState(true);

  const handleClose = () => {
    setFile(null);
    setJsonInput('');
    setResult(null);
    onClose();
  };

  const handleImport = async (validateOnly: boolean) => {
    setImporting(true);
    setResult(null);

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

      if (data.success && !validateOnly) {
        notify.success(`Successfully imported ${data.summary.successful} events`);
        onSuccess();
        handleClose();
      } else if (validateOnly) {
        if (data.summary.failed === 0) {
          notify.success(`Validation complete. All ${data.summary.total} events are valid.`);
        } else {
          notify.warning(`Validation complete. ${data.summary.failed} events have errors.`);
        }
      } else if (data.summary.failed > 0) {
        notify.warning(`Partial import: ${data.summary.successful} successful, ${data.summary.failed} failed, ${data.summary.duplicates} duplicates`);
      }
    } catch (error: any) {
      notify.error('Import failed: ' + (error.message || 'Unknown error'));
    } finally {
      setImporting(false);
    }
  };

  const templateButtons = (formats: Array<{ format: 'csv' | 'xlsx' | 'json'; label: string }>) =>
    formats.map(({ format, label }) => (
      <Button key={format} label={label} variant="secondary" size="sm" onClick={() => downloadImportTemplate(format)} />
    ));

  const clean = result && result.summary.failed === 0 && result.summary.duplicates === 0;

  return (
    <Dialog isOpen={open} onOpenChange={(next) => { if (!next && !importing) handleClose(); }} aria-label="Import events" purpose="form" width={900}>
      <Stack gap={4} padding={4}>
        <Text type="large">Bulk import events</Text>
        <Banner
          title="Import up to 1000 events at once"
          description="Events will be processed through existing OUTBOUND integrations automatically. Supported formats: CSV, Excel (XLSX/XLS), JSON."
          status="info"
        />

        <TabList
          role="tablist"
          aria-label="Import input format"
          value={importMode}
          onChange={(key) => {
            setImportMode(key as 'file' | 'json');
            setResult(null);
          }}
          hasDivider
        >
          <Tab id="file-upload-tab" value="file" label="File Upload" panelId="file-upload-panel" />
          <Tab id="json-input-tab" value="json" label="JSON Input" panelId="json-input-panel" />
        </TabList>

        <div id="file-upload-panel" role="tabpanel" aria-labelledby="file-upload-tab" hidden={importMode !== 'file'} tabIndex={0}>
          <Stack gap={3}>
            <FileInput label="Select file (CSV, Excel, JSON)" accept=".csv,.xlsx,.xls,.json" value={file} onChange={(files) => { setFile(Array.isArray(files) ? files[0] ?? null : files); setResult(null); }} />
            <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
              <Text weight="semibold">Download templates:</Text>
              {templateButtons([{ format: 'xlsx', label: 'Excel' }, { format: 'csv', label: 'CSV' }, { format: 'json', label: 'JSON' }])}
            </Stack>
          </Stack>
        </div>

        <div id="json-input-panel" role="tabpanel" aria-labelledby="json-input-tab" hidden={importMode !== 'json'} tabIndex={0}>
          <Stack gap={3}>
            <TextArea label="Events JSON" placeholder={JSON_PLACEHOLDER} rows={12} value={jsonInput} onChange={(value) => { setJsonInput(value); setResult(null); }} />
            <div>{templateButtons([{ format: 'json', label: 'Download JSON template' }])}</div>
          </Stack>
        </div>

        <CheckboxInput label="Continue on error (import valid events even if some fail)" value={continueOnError} onChange={setContinueOnError} />

        {importing && <Text color="secondary">Processing import…</Text>}

        {result && (
          <Stack gap={3}>
            <Banner
              status={result.success ? 'success' : result.summary.successful > 0 ? 'warning' : 'error'}
              title={`Import ${clean ? 'successful' : 'completed with issues'}`}
              description={`Total ${result.summary.total} · Successful ${result.summary.successful} · Duplicates ${result.summary.duplicates} · Failed ${result.summary.failed}`}
            />

            {result.parseErrors && result.parseErrors.length > 0 && (
              <Banner status="warning" title={`${result.parseErrors.length} parse errors`} description={<Problems noun="parse errors" lines={result.parseErrors.map((err) => `Row ${err.row}: ${err.error}`)} />} />
            )}

            {result.results.failed.length > 0 && (
              <Banner status="error" title={`${result.results.failed.length} validation failures`} description={<Problems noun="validation errors" lines={result.results.failed.map((err) => `Event ${err.index + 1} (${err.eventType || 'unknown'}): ${err.error}`)} />} />
            )}

            {result.results.duplicates.length > 0 && (
              <Banner status="warning" title={`${result.results.duplicates.length} duplicate events skipped`} description="Events with duplicate eventKey were skipped to avoid reprocessing." />
            )}

            {result.summary.successful > 0 && clean && (
              <Banner status="success" title="All events imported successfully" description="They are now processed and sent to the integrations that listen for them." />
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
