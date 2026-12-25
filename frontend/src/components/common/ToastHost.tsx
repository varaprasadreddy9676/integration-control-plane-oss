import { useEffect } from 'react';
import { message } from '@/components/common/controls';

export const ToastHost = () => {
  useEffect(() => {
    message.config({ duration: 3, maxCount: 3 });
  }, []);

  return null;
};
