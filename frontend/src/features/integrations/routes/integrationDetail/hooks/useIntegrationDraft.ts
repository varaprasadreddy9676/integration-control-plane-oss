import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormInstance } from '@/components/common/LegacyAntdControls';
import {
  discardIntegrationDraft,
  getIntegrationDraft,
  getIntegrationDraftReview,
  publishIntegrationDraft,
  rebaseIntegrationDraft,
  saveIntegrationDraft,
  simulateIntegrationDraft,
  type IntegrationDraftPublishConflict,
} from '../../../../../services/api';

interface IntegrationDraftOptions {
  integrationId?: string;
  isCreate: boolean;
  existingIntegration?: any;
  form: FormInstance;
  messageApi: {
    info?: (content: string) => void;
    success?: (content: string) => void;
    error?: (content: string) => void;
  };
}

export const useIntegrationDraft = ({
  integrationId,
  isCreate,
  messageApi,
}: IntegrationDraftOptions) => {
  const queryClient = useQueryClient();
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [publishConflict, setPublishConflict] = useState<IntegrationDraftPublishConflict | null>(null);
  const DRAFT_KEY = 'integration_draft';

  const enabled = Boolean(!isCreate && integrationId && integrationId !== 'new');

  const draftQuery = useQuery({
    queryKey: ['integration-draft', integrationId],
    queryFn: () => getIntegrationDraft(integrationId as string),
    enabled,
    staleTime: 15_000,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['integration-draft', integrationId] });
    void queryClient.invalidateQueries({ queryKey: ['integration-draft-review', integrationId] });
    void queryClient.invalidateQueries({ queryKey: ['integration', integrationId] });
    void queryClient.invalidateQueries({ queryKey: ['integrations'] });
    void queryClient.invalidateQueries({ queryKey: ['integration-history', integrationId] });
  };

  const saveDraftMutation = useMutation({
    mutationFn: (payload: Parameters<typeof saveIntegrationDraft>[1]) =>
      saveIntegrationDraft(integrationId as string, payload),
    onSuccess: (res) => {
      if (res.conflict) {
        setPublishConflict(res);
        messageApi.error?.(res.error);
        return;
      }
      setPublishConflict(null);
      invalidate();
    },
  });

  const simulateDraftMutation = useMutation({
    mutationFn: (sample?: Record<string, unknown>) =>
      simulateIntegrationDraft(integrationId as string, sample),
    onSuccess: () => {
      invalidate();
    },
  });

  const publishDraftMutation = useMutation({
    mutationFn: (payload: Parameters<typeof publishIntegrationDraft>[1]) =>
      publishIntegrationDraft(integrationId as string, payload),
    onSuccess: (res) => {
      if (res.conflict) {
        setPublishConflict(res);
        return;
      }
      setPublishConflict(null);
      invalidate();
    },
  });

  const rebaseDraftMutation = useMutation({
    mutationFn: (expectedDraftVersion?: number) =>
      rebaseIntegrationDraft(integrationId as string, expectedDraftVersion),
    onSuccess: (res) => {
      if (!res.conflict) {
        setPublishConflict(null);
        invalidate();
      }
    },
  });

  const discardDraftMutation = useMutation({
    mutationFn: (expectedDraftVersion?: number) =>
      discardIntegrationDraft(integrationId as string, expectedDraftVersion),
    onSuccess: () => {
      setPublishConflict(null);
      invalidate();
    },
  });

  const clearDraft = () => {
    try {
      localStorage.removeItem(DRAFT_KEY);
      setDraftLoaded(false);
    } catch (error) {
      console.error('Failed to clear draft:', error);
    }
  };

  const discardDraft = () => {
    clearDraft();
  };

  return {
    draftLoaded,
    clearDraft,
    discardDraft,
    draftState: draftQuery.data,
    draftLoading: draftQuery.isLoading,
    refetchDraft: draftQuery.refetch,
    publishConflict,
    setPublishConflict,
    saveDraftMutation,
    simulateDraftMutation,
    publishDraftMutation,
    rebaseDraftMutation,
    discardDraftMutation,
    fetchReview: () => getIntegrationDraftReview(integrationId as string),
  };
};
