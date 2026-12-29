/**
 * Flow Builder Route Component
 *
 * Main page wrapper for the visual flow builder
 */

import React from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Drawer, message, Modal } from '@/components/common/controls';
import { ReactFlowProvider } from 'reactflow';
import { cssVar } from '../../../design-system/utils';

import FlowCanvas from '../components/FlowCanvas';
import NodePalette from '../components/NodePalette';
import InspectorPanel from '../components/InspectorPanel';
import FlowTopBar from '../components/FlowTopBar';
import FlowRunPanel from '../components/FlowRunPanel';

import type {
  FlowState,
  FlowNode,
  FlowEdge,
  FlowNodeType,
  FlowNodeData,
  IntegrationMode,
  FlowExecutionResult,
} from '../state/flowTypes';
import { createDefaultFlow } from '../state/flowSchema';
import { validateFlow } from '../state/validateFlow';
import { flowToPayload, generatePayloadPreview } from '../state/flowToPayload';
import { payloadToFlow } from '../state/payloadToFlow';
import { useIntegrationConfig } from '../../../hooks/useIntegrationConfig';
import { Banner } from '@astryxdesign/core/Banner';
import {
  createInboundIntegration,
  testInboundIntegration,
  createOutboundIntegrationRaw,
  testIntegration,
  testOutboundSchedule,
  type DraftResourceKind,
  type IntegrationDraftReview,
} from '../../../services/api';
import { useIntegrationDraft } from '../../integrations/routes/integrationDetail/hooks/useIntegrationDraft';
import { IntegrationDraftBanner } from '../../integrations/routes/integrationDetail/components/IntegrationDraftBanner';
import { PublishReviewDrawer } from '../../integrations/routes/integrationDetail/components/PublishReviewDrawer';
import {
  detectUnconvertibleFields,
  detectUnconvertibleFlowNodes,
  mergeFlowIntoBasePayload,
} from '../state/roundTripGuard';
import { useTenant } from '../../../app/tenant-context';
import { useNavigateWithParams } from '../../../utils/navigation';
import { PageTemplate } from '../../../components/common/PageTemplate';

export const FlowBuilderRoute: React.FC = () => {
  const navigate = useNavigateWithParams();
  const { orgId } = useTenant();
  const { integrationId } = useParams<{ integrationId?: string }>();
  const [searchParams] = useSearchParams();

  // Mode is route state; organization always comes from the active tenant.
  const mode = (searchParams.get('mode') as IntegrationMode) || 'INBOUND';

  // Local state
  const [flowState, setFlowState] = React.useState<FlowState>(() => {
    const defaultFlow = createDefaultFlow(mode, orgId, 'New Integration');
    return {
      ...defaultFlow,
      name: 'New Integration',
      mode,
      orgId,
      isValid: false,
      errors: [],
      warnings: [],
      isDirty: false,
      rateLimits: {
        enabled: false,
        maxRequests: 100,
        windowSeconds: 60,
      },
      isActive: false,
    };
  });

  const [selectedNodeId, setSelectedNodeId] = React.useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = React.useState<string | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const [isTesting, setIsTesting] = React.useState(false);
  const [testResult, setTestResult] = React.useState<FlowExecutionResult | null>(null);
  const [showTestPanel, setShowTestPanel] = React.useState(false);
  const [showNodePalette, setShowNodePalette] = React.useState(false);
  const [showNodeInspector, setShowNodeInspector] = React.useState(false);

  // Load existing integration if editing
  const { data: existingIntegration, isLoading } = useIntegrationConfig(integrationId, mode);
  const draftKind: DraftResourceKind = mode === 'INBOUND' ? 'inbound' : 'outbound';
  const {
    draftState,
    publishConflict,
    setPublishConflict,
    saveDraftMutation,
    simulateDraftMutation,
    publishDraftMutation,
    rebaseDraftMutation,
    discardDraftMutation,
    fetchReview,
  } = useIntegrationDraft({
    integrationId,
    isCreate: !integrationId,
    kind: draftKind,
    messageApi: message,
  });

  const [reviewOpen, setReviewOpen] = React.useState(false);
  const [reviewData, setReviewData] = React.useState<IntegrationDraftReview | null>(null);
  const [reviewLoading, setReviewLoading] = React.useState(false);
  const [reviewError, setReviewError] = React.useState(false);

  const payloadConversionIssues = React.useMemo(
    () => (existingIntegration ? detectUnconvertibleFields(existingIntegration as Record<string, any>) : []),
    [existingIntegration]
  );
  const nodeConversionIssues = React.useMemo(
    () => detectUnconvertibleFlowNodes(flowState),
    [flowState]
  );
  const conversionBlocked = payloadConversionIssues.length > 0 || nodeConversionIssues.length > 0;

  React.useEffect(() => {
    if (existingIntegration && !isLoading) {
      // Convert existing integration to flow state
      const convertedFlow = payloadToFlow(existingIntegration, integrationId);
      setFlowState(convertedFlow);
    }
  }, [existingIntegration, isLoading, integrationId]);

  // Validate flow whenever it changes
  const validation = React.useMemo(() => {
    return validateFlow(flowState);
  }, [flowState]);

  // Update flow state isValid based on validation
  React.useEffect(() => {
    const errors = validation.errors.map((error) => error.message);
    const warnings = validation.warnings.map((warning) => warning.message);
    setFlowState((prev) => {
      const sameMessages = (current: string[], next: string[]) =>
        current.length === next.length && current.every((message, index) => message === next[index]);

      if (
        prev.isValid === validation.isValid &&
        sameMessages(prev.errors, errors) &&
        sameMessages(prev.warnings, warnings)
      ) {
        return prev;
      }

      return { ...prev, isValid: validation.isValid, errors, warnings };
    });
  }, [validation]);

  // Get selected node
  const selectedNode = React.useMemo(() => {
    if (!selectedNodeId) return null;
    return flowState.nodes.find((n) => n.id === selectedNodeId) || null;
  }, [selectedNodeId, flowState.nodes]);

  // Handle adding new node
  const handleAddNode = (nodeType: FlowNodeType) => {
    const newNodeId = `${nodeType}-${Date.now()}`;

    // Calculate position for new node
    const existingNodes = flowState.nodes.filter((n) => n.type === nodeType);
    const xOffset = existingNodes.length * 50;
    const yOffset = existingNodes.length * 50;

    const createNodeData = (type: FlowNodeType): FlowNodeData => {
      const common = {
        nodeType: type,
        label: `New ${type}`,
        description: '',
        isValid: false,
        errors: [],
      };

      switch (type) {
        case 'http':
          return { ...common, nodeType: 'http', url: '', method: 'GET' } as any;
        case 'integration':
          return { ...common, nodeType: 'integration', url: '', method: 'POST' } as any;
        case 'trigger':
          return { ...common, nodeType: 'trigger', triggerType: mode } as any;
        case 'inboundAuth':
          return { ...common, nodeType: 'inboundAuth', authType: 'NONE' } as any;
        case 'outboundAuth':
          return { ...common, nodeType: 'outboundAuth', authType: 'NONE' } as any;
        case 'transform':
          return { ...common, nodeType: 'transform', transformMode: 'NONE', transformDirection: 'request' } as any;
        case 'filter':
          return { ...common, nodeType: 'filter', conditions: [], matchMode: 'all' } as any;
        case 'delay':
          return { ...common, nodeType: 'delay', delayType: 'FIXED', delayMs: 1000 } as any;
        case 'multiAction':
          return {
            ...common,
            nodeType: 'multiAction',
            executeInParallel: true,
            continueOnError: true,
            actions: [],
          } as any;
        case 'response':
          return { ...common, nodeType: 'response', statusCode: 200, bodyType: 'json' } as any;
        case 'scheduleScript':
          return { ...common, nodeType: 'scheduleScript', script: '' } as any;
        default:
          return common as any;
      }
    };

    const baseData = createNodeData(nodeType);

    const newNode: FlowNode = {
      id: newNodeId,
      type: nodeType,
      position: { x: 400 + xOffset, y: 300 + yOffset },
      data: baseData,
    };

    setFlowState((prev) => ({
      ...prev,
      nodes: [...prev.nodes, newNode],
      isDirty: true,
    }));

    // Auto-select the new node
    setSelectedNodeId(newNodeId);

    message.success(`Added ${nodeType} node`);
  };

  // Handle node updates
  const handleNodesChange = (newNodes: FlowNode[]) => {
    setFlowState((prev) => ({
      ...prev,
      nodes: newNodes,
      isDirty: true,
    }));
  };

  // Handle edge updates
  const handleEdgesChange = (newEdges: FlowEdge[]) => {
    setFlowState((prev) => ({
      ...prev,
      edges: newEdges,
      isDirty: true,
    }));
  };

  // Handle node property updates
  const handleUpdateNode = (nodeId: string, updates: Partial<Omit<FlowNodeData, 'nodeType'>>) => {
    setFlowState((prev) => ({
      ...prev,
      nodes: prev.nodes.map((node) =>
        node.id === nodeId
          ? {
              ...node,
              data: {
                ...node.data,
                ...updates,
                // Prevent accidentally changing the discriminant for a union type.
                nodeType: node.data.nodeType,
              } as FlowNodeData,
            }
          : node
      ),
      isDirty: true,
    }));
  };

  // Handle node deletion
  const handleDeleteNode = (nodeId: string) => {
    setFlowState((prev) => ({
      ...prev,
      nodes: prev.nodes.filter((n) => n.id !== nodeId),
      edges: prev.edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
      isDirty: true,
    }));

    if (selectedNodeId === nodeId) {
      setSelectedNodeId(null);
    }

    message.success('Node deleted');
  };

  // Handle node duplication
  const handleDuplicateNode = (nodeId: string) => {
    const nodeToDuplicate = flowState.nodes.find((n) => n.id === nodeId);
    if (!nodeToDuplicate) return;

    const newNodeId = `${nodeToDuplicate.type}-${Date.now()}`;
    const newNode: FlowNode = {
      ...nodeToDuplicate,
      id: newNodeId,
      position: {
        x: nodeToDuplicate.position.x + 50,
        y: nodeToDuplicate.position.y + 50,
      },
      data: {
        ...nodeToDuplicate.data,
        label: `${nodeToDuplicate.data.label} (Copy)`,
      },
    };

    setFlowState((prev) => ({
      ...prev,
      nodes: [...prev.nodes, newNode],
      isDirty: true,
    }));

    message.success('Node duplicated');
  };

  // Handle save (existing integrations save to a draft; only Publish updates live)
  const handleSave = async () => {
    if (conversionBlocked) {
      message.error('This integration cannot round-trip cleanly with the flow builder. Edit it in the step list instead.');
      return;
    }
    if (!validation.isValid) {
      message.error('Please fix validation errors before saving');
      return;
    }

    setIsSaving(true);

    try {
      const rawPayload = flowToPayload(flowState, orgId);
      const payload = mergeFlowIntoBasePayload(existingIntegration as Record<string, any> | undefined, rawPayload);

      if (integrationId) {
        const res = await saveDraftMutation.mutateAsync({
          changes: payload as unknown as Record<string, unknown>,
          expectedDraftVersion: draftState?.draft?.version,
          expectedBaseRevision: draftState?.liveRevision,
        });
        if (!res.conflict) {
          setFlowState((prev) => ({ ...prev, isDirty: false }));
          message.success('Saved to draft. Live integration was not changed.');
        }
        return;
      }

      if (flowState.mode === 'INBOUND') {
        const created = await createInboundIntegration(payload as any);
        const newId = created?.id || created?._id;
        if (newId) {
          navigate(`/flow-builder/${newId}?mode=${mode}&orgId=${orgId}`);
        }
      } else {
        const created = await createOutboundIntegrationRaw(payload);
        const newId = created?.id || created?._id;
        if (newId) {
          navigate(`/flow-builder/${newId}?mode=${mode}&orgId=${orgId}`);
        }
      }

      setFlowState((prev) => ({ ...prev, isDirty: false }));
      message.success('Integration created');
    } catch (error) {
      console.error('Failed to save integration:', error);
      message.error('Failed to save draft');
    } finally {
      setIsSaving(false);
    }
  };

  const handleOpenReview = async () => {
    if (!integrationId) return;
    setReviewOpen(true);
    setReviewLoading(true);
    setReviewError(false);
    try {
      setReviewData(await fetchReview());
    } catch {
      setReviewError(true);
    } finally {
      setReviewLoading(false);
    }
  };

  const handleSimulateDraft = async () => {
    if (!integrationId) return;
    try {
      await simulateDraftMutation.mutateAsync({});
      if (reviewOpen) setReviewData(await fetchReview());
      message.success('Simulation completed with no live request sent');
    } catch {
      message.error('Could not simulate draft');
    }
  };

  const handlePublishDraft = async () => {
    if (!integrationId || !draftState?.draft) return;
    try {
      const res = await publishDraftMutation.mutateAsync({
        expectedRevision: draftState.liveRevision,
        expectedDraftVersion: draftState.draft.version,
      });
      if (!res.conflict) {
        setReviewOpen(false);
        setReviewData(null);
        message.success('Draft published');
      }
    } catch (err: any) {
      message.error(err?.message || 'Could not publish draft');
    }
  };

  const handleRebaseDraft = async () => {
    if (!integrationId || !draftState?.draft) return;
    try {
      const res = await rebaseDraftMutation.mutateAsync(draftState.draft.version);
      if (!res.conflict) {
        setPublishConflict(null);
        setReviewData(await fetchReview());
        message.success('Reloaded onto latest live revision');
      }
    } catch {
      message.error('Could not reload draft');
    }
  };

  const handleDiscardDraft = async () => {
    if (!integrationId || !draftState?.draft) return;
    try {
      await discardDraftMutation.mutateAsync(draftState.draft.version);
      setReviewOpen(false);
      setReviewData(null);
      if (existingIntegration) setFlowState(payloadToFlow(existingIntegration, integrationId));
      message.success('Draft discarded');
    } catch {
      message.error('Could not discard draft');
    }
  };

  // Handle test
  const handleTest = async () => {
    if (!validation.isValid) {
      message.error('Please fix validation errors before testing');
      return;
    }

    if (!integrationId) {
      message.error('Please save the integration before testing');
      return;
    }

    setIsTesting(true);
    setShowTestPanel(true);

    try {
      const payload = flowToPayload(flowState, orgId);
      let result: any = null;

      if (flowState.mode === 'INBOUND') {
        result = await testInboundIntegration(integrationId);
        const duration = Number(String(result?.responseTime || '').replace('ms', '')) || 0;
        const success = result?.success !== false;
        setTestResult({
          success,
          executionTime: duration,
          steps: [
            {
              nodeId: 'http',
              nodeType: 'http',
              status: success ? 'success' : 'failed',
              durationMs: duration,
              output: result?.response,
            },
          ],
          output: result?.response,
        });
        if (success) {
          message.success('Test completed successfully');
        } else {
          message.error('Test failed');
        }
      } else if (flowState.mode === 'OUTBOUND_SCHEDULED') {
        const scheduleScript = payload.schedulingConfig?.script || '';
        if (!scheduleScript) {
          throw new Error('Schedule script is required for scheduled integrations');
        }
        const deliveryMode = payload.deliveryMode || 'RECURRING';
        result = await testOutboundSchedule(integrationId, {
          script: scheduleScript,
          deliveryMode,
          eventType: payload.type || payload.eventType,
          payload: { sample: true, testMode: true, timestamp: new Date().toISOString() },
        });
        setTestResult({
          success: true,
          executionTime: 0,
          steps: [
            {
              nodeId: 'schedule',
              nodeType: 'scheduleScript',
              status: 'success',
              durationMs: 0,
              output: result,
            },
          ],
          output: result,
        });
        message.success('Test completed successfully');
      } else {
        result = await testIntegration(integrationId);
        const duration = result?.responseTimeMs || 0;
        const success = result?.status === 'success';
        setTestResult({
          success,
          executionTime: duration,
          steps: [
            {
              nodeId: 'integration',
              nodeType: 'integration',
              status: success ? 'success' : 'failed',
              durationMs: duration,
              output: result?.responseBody,
            },
          ],
          output: result,
        });
        if (success) {
          message.success('Test completed successfully');
        } else {
          message.error('Test failed');
        }
      }
    } catch (error) {
      console.error('Failed to test integration:', error);

      const errorResult: FlowExecutionResult = {
        success: false,
        executionTime: 500,
        steps: [],
        error: {
          message: 'Test execution failed',
          stack: (error as Error).stack,
        },
      };

      setTestResult(errorResult);
      message.error('Test execution failed');
    } finally {
      setIsTesting(false);
    }
  };

  // Handle preview
  const handlePreview = () => {
    const preview = generatePayloadPreview(flowState, orgId);

    Modal.info({
      title: 'Backend Payload Preview',
      content: (
        <pre
          style={{
            background: cssVar.bg.base,
            padding: 'var(--spacing-3)',
            borderRadius: 'var(--radius-element)',
            overflow: 'auto',
            maxHeight: '60vh',
            fontSize: 'var(--console-type-caption)',
            fontFamily: 'monospace',
          }}
        >
          {preview}
        </pre>
      ),
      width: 800,
      okText: 'Close',
    });
  };

  // Handle back navigation
  const handleBack = () => {
    if (flowState.isDirty) {
      Modal.confirm({
        title: 'Unsaved Changes',
        content: 'You have unsaved changes. Are you sure you want to leave?',
        onOk: () => navigate('/integrations'),
      });
    } else {
      navigate('/integrations');
    }
  };

  // Handle name change
  const handleNameChange = (name: string) => {
    setFlowState((prev) => ({
      ...prev,
      name,
      isDirty: true,
    }));
  };

  // Handle active toggle
  const handleActiveToggle = (isActive: boolean) => {
    setFlowState((prev) => ({
      ...prev,
      isActive,
      isDirty: true,
    }));
  };

  return (
    <PageTemplate
      className="flow-builder-template"
      contentClassName="flow-builder-template__content"
      title="Flow editor"
      breadcrumb={[{ label: 'Flows', path: '/flow-builder' }]}
      dense
    >
      <div className="flow-builder-editor">
        {/* Top bar */}
        <FlowTopBar
          flowState={flowState}
          validation={validation}
          isDirty={flowState.isDirty}
          isSaving={isSaving}
          isTesting={isTesting}
          onSave={handleSave}
          onTest={handleTest}
          onPreview={handlePreview}
          onBack={handleBack}
          onNameChange={handleNameChange}
          onActiveToggle={handleActiveToggle}
          onOpenNodePalette={() => setShowNodePalette(true)}
        />

        {integrationId && draftState && (
          <IntegrationDraftBanner
            liveRevision={draftState.liveRevision}
            draft={draftState.draft}
            isEditMode
            isSimulating={simulateDraftMutation.isPending}
            isDiscarding={discardDraftMutation.isPending}
            onSimulate={() => void handleSimulateDraft()}
            onReviewPublish={() => void handleOpenReview()}
            onDiscard={() => void handleDiscardDraft()}
          />
        )}

        {conversionBlocked && (
          <div style={{ padding: '0 var(--spacing-4) var(--spacing-3)' }}>
            <Banner
              status="warning"
              title="Flow builder save blocked to prevent losing settings"
              description={[
                ...payloadConversionIssues.map((i) => i.reason),
                ...nodeConversionIssues.map((i) => i.reason),
              ].join(' ')}
              collapsible={false}
            />
          </div>
        )}

        {/* Main content area */}
        <div className="flow-builder-editor-workspace ui-extracted-27e18e9a31" >
          {/* Node palette (left sidebar) */}
          <div className="flow-builder-desktop-palette">
            <NodePalette
              mode={mode}
              onAddNode={handleAddNode}
              existingNodeTypes={flowState.nodes.map((n) => n.type as FlowNodeType)}
            />
          </div>

          {/* Canvas (center) */}
          <div className="ui-extracted-0d8a77cd05">
            <ReactFlowProvider>
              <FlowCanvas
                nodes={flowState.nodes}
                edges={flowState.edges}
                mode={mode}
                onNodesChange={handleNodesChange}
                onEdgesChange={handleEdgesChange}
                onNodeSelect={(nodeId) => {
                  setSelectedNodeId(nodeId);
                  if (nodeId) setShowNodeInspector(true);
                }}
                onEdgeSelect={setSelectedEdgeId}
              />
            </ReactFlowProvider>
          </div>

          {/* Inspector panel (right sidebar) */}
          <div className="flow-builder-desktop-inspector">
            <InspectorPanel
              selectedNode={selectedNode}
              onUpdateNode={handleUpdateNode}
              onDeleteNode={handleDeleteNode}
              onDuplicateNode={handleDuplicateNode}
            />
          </div>
        </div>

        <Drawer
          title="Add node"
          placement="left"
          open={showNodePalette}
          onClose={() => setShowNodePalette(false)}
          width="min(320px, calc(100vw - 24px))"
          className="flow-builder-mobile-drawer"
        >
          <NodePalette
            mode={mode}
            onAddNode={(nodeType) => {
              handleAddNode(nodeType);
              setShowNodePalette(false);
            }}
            existingNodeTypes={flowState.nodes.map((n) => n.type as FlowNodeType)}
          />
        </Drawer>
        <Drawer
          title={selectedNode?.data.label || 'Step settings'}
          placement="right"
          open={showNodeInspector && Boolean(selectedNode)}
          onClose={() => setShowNodeInspector(false)}
          width="min(380px, calc(100vw - 24px))"
          className="flow-builder-mobile-drawer"
        >
          <InspectorPanel
            selectedNode={selectedNode}
            onUpdateNode={handleUpdateNode}
            onDeleteNode={(nodeId) => {
              handleDeleteNode(nodeId);
              setShowNodeInspector(false);
            }}
            onDuplicateNode={handleDuplicateNode}
          />
        </Drawer>

        {/* Test run panel (bottom drawer) */}
        <FlowRunPanel visible={showTestPanel} executionResult={testResult} onClose={() => setShowTestPanel(false)} />

        {integrationId && (
          <PublishReviewDrawer
            open={reviewOpen}
            onClose={() => setReviewOpen(false)}
            review={reviewData}
            reviewLoading={reviewLoading}
            reviewError={reviewError}
            conflict={publishConflict}
            isPublishing={publishDraftMutation.isPending}
            isRebasing={rebaseDraftMutation.isPending}
            isSimulating={simulateDraftMutation.isPending}
            onPublish={() => void handlePublishDraft()}
            onRebase={() => void handleRebaseDraft()}
            onSimulate={() => void handleSimulateDraft()}
            onDiscard={() => void handleDiscardDraft()}
          />
        )}
      </div>
    </PageTemplate>
  );
};

export default FlowBuilderRoute;
