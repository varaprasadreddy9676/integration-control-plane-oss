import { useState } from 'react';
import { Typography } from '@/components/common/LegacyTypography';
import { Form, Segmented, Space, Switch } from "@/components/common/controls";
import type { StageConfig } from '../../../../services/stages-api';
import type { DeliveryTarget } from '../../deliveryTargets';
import { protocolLabel } from '../../deliveryTargets';
import { DeliveryStagesSection } from './DeliveryStagesSection';
import { DeliveryStagesView } from './DeliveryStagesView';
import { WorkflowCanvas } from '../../canvas/WorkflowCanvas';
import type { StepEditors } from '../../canvas/stepEditors';

const { Text } = Typography;

/** Registers a delivery's stages with the form while the diagram edits them, so the form can tell they changed. */
const Registered = () => null;

interface DeliveryTabProps {
  form: any;
  integrationId?: string;
  /** The integration's deliveries: itself, or one per action (deliveryTargets.ts). */
  targets: DeliveryTarget[];
  /** The integration as the server should validate stages against. */
  context: () => Record<string, unknown>;
  readOnly?: boolean;
  /** Open another tab of the integration page (the canvas links its fixed steps to theirs). */
  onOpenTab?: (tab: string) => void;
  /** What the diagram edits in place for the steps that are not stages (the page's own sections). */
  stepEditors?: StepEditors;
  samplePayload?: string;
  /** Each destination card edits its own steps; the list here would repeat them, so only the diagram is offered. */
  stepsOnCards?: boolean;
}

type View = 'workflow' | 'list';
const VIEW_KEY = 'stages-delivery-view';
const savedView = (): View => {
  try {
    // The list (each step by name, in order) is the plain way in; the diagram is opt-in.
    return window.localStorage.getItem(VIEW_KEY) === 'workflow' ? 'workflow' : 'list';
  } catch {
    return 'list';
  }
};

/**
 * The workflow view for the integration's deliveries.
 */
export const DeliveryTab = ({
  form,
  integrationId,
  targets,
  context,
  readOnly = false,
  onOpenTab,
  stepEditors,
  samplePayload,
  stepsOnCards = false,
}: DeliveryTabProps) => {
  const [picked, setPicked] = useState(0);
  const [view, setView] = useState<View>(savedView);
  const [fullscreen, setFullscreen] = useState(false);
  const chooseView = (next: View) => {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // The choice just is not remembered.
    }
  };
  const index = Math.min(picked, targets.length - 1);
  const target = targets[index];
  if (!target) return null;
  // Destination cards exist only for an integration with actions; with one destination nothing else lists its steps.
  const onCards = stepsOnCards && targets.some((candidate) => candidate.namePath.length > 0);
  const stages = (form.getFieldValue([...target.namePath, 'stages']) || []) as StageConfig[];

  return (
    <Space direction="vertical" size={20} className="console-width-full">
      <div
        className="ui-extracted-7a2d2b9b1c"
      >
        <Segmented
          aria-label="How to show the delivery"
          value={view}
          onChange={(next) => chooseView(next as View)}
          options={[
            { value: 'list', label: onCards ? 'Cards' : 'List' },
            { value: 'workflow', label: 'Diagram' },
          ]}
        />
        {view === 'workflow' && (
          <Text type="secondary" className="console-type-caption">
            Drawn from the engine&apos;s rules: every branch can happen, and every branch that can happen is shown.
          </Text>
        )}
      </div>
      {!readOnly && (
        <Space align="center">
          <Form.Item
            name="stagesPaused"
            noStyle
            getValueProps={(paused) => ({ checked: !paused })}
            normalize={(checked) => !checked}
          >
            <Switch aria-label="Run this integration's steps" />
          </Form.Item>
          <Text>Run this integration&apos;s steps</Text>
        </Space>
      )}
      {view === 'workflow' ? (
        <div style={{ width: '100%', height: fullscreen ? undefined : 'max(640px, calc(100vh - 260px))' }}>
          {targets.map((candidate) => (
            <Form.Item key={candidate.key} name={[...candidate.namePath, 'stages']} noStyle>
              <Registered />
            </Form.Item>
          ))}
          <WorkflowCanvas
            form={form}
            integrationId={integrationId}
            targets={targets}
            context={context}
            readOnly={readOnly}
            fullscreen={fullscreen}
            onToggleFullscreen={() => setFullscreen(!fullscreen)}
            onOpenTab={onOpenTab}
            stepEditors={stepEditors}
          />
        </div>
      ) : onCards ? null : (
        <>
          {targets.length > 1 && (
            <div>
              <Text
                type="secondary"
                className="ui-extracted-e8bd2112ae"
              >
                Each destination has its own steps.
              </Text>
              <Segmented
                aria-label="Destination"
                value={index}
                onChange={(next) => setPicked(Number(next))}
                options={targets.map((candidate, position) => ({
                  value: position,
                  label: `${candidate.label} · ${protocolLabel(candidate.protocol)}`,
                }))}
              />
            </div>
          )}
          {readOnly ? (
            <DeliveryStagesView key={target.key} stages={stages} />
          ) : (
            <Form.Item key={target.key} name={[...target.namePath, 'stages']} noStyle>
              <DeliveryStagesSection
                form={form}
                integrationId={integrationId}
                target={target}
                context={context}
                samplePayload={(() => { try { return samplePayload ? JSON.parse(samplePayload) : undefined; } catch { return undefined; } })()}
              />
            </Form.Item>
          )}
        </>
      )}
    </Space>
  );
};
