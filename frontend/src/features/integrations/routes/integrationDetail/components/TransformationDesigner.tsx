import { TransformationSection } from '../../../components/TransformationSection';
import type { MappingDefinition } from '../../../components/visual-mapper';

interface TransformationDesignerProps {
  scriptValue: string;
  onScriptChange: (value: string) => void;
  sampleInput: string;
  onSampleInputChange: (value: string) => void;
  sampleOutput: string;
  onSampleOutputChange: (value: string) => void;
  availableFields: any[];
  eventPayload: any;
  onUseEventPayload: (payloadText: string) => void;
  getPreviewContext: () => { eventType: string; entityCode: string; entityName: string };
  onValidateScript: () => void;
  eventTypes: string[];
  currentEventType?: string;
  mappingDefinition?: MappingDefinition | null;
  onMappingDefinitionChange?: (definition: MappingDefinition | null) => void;
}

export const TransformationDesigner = (props: TransformationDesignerProps) => (
  <TransformationSection {...props} />
);
