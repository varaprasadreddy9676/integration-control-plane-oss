import { testIntegration } from '../../../../../services/api';

interface UseIntegrationTestParams {
  existingIntegration?: { id?: string };
  messageApi: {
    warning: (msg: string) => void;
    loading: (msg: string, duration?: number) => () => void;
    success: (msg: string) => void;
    error: (msg: string) => void;
  };
  confirm: (options: { title: string; content: string; okText: string; onOk: () => void }) => void;
}

export const useIntegrationTest = ({
  existingIntegration,
  messageApi,
  confirm,
}: UseIntegrationTestParams) => {
  const handleTest = () => {
    if (!existingIntegration) return;
    let host = (existingIntegration as any).targetUrl || 'the configured partner';
    try { host = new URL(host).host || host; } catch { /* keep the configured URL */ }
    confirm({
      title: 'Send a real test event?',
      content: `This sends a real message to ${host}. The partner may process it.`,
      okText: 'Send test event',
      onOk: () => {
        const hide = messageApi.loading('Sending test event...', 0);
        void testIntegration(existingIntegration.id as string).then((result: any) => {
          hide();
          messageApi.success(`Saved version test: ${result?.status || 'sent'}${result?.message ? `: ${result.message}` : ''}`);
        }).catch((error) => {
          hide();
          messageApi.error(error instanceof Error ? error.message : 'Failed to send test event');
        });
      },
    });
  };

  return { handleTest };
};
