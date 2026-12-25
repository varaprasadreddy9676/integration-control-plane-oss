import { useLayoutEffect } from 'react';
import type { ReactNode } from 'react';
import { LayerProvider } from '@astryxdesign/core/Layer';
import { useToast } from '@astryxdesign/core/Toast';
import type { ShowToastFn } from '@astryxdesign/core/Toast';
import { Icon } from '../Icon';
import type { IconName } from '../Icon';
import { ensureOverlayHost, registerOverlayLayer } from './overlay-host';
import './message.css';

type MessageType = 'success' | 'info' | 'warning' | 'error' | 'loading';

export interface MessageOptions {
  content: ReactNode;
  /** Seconds; 0 keeps the message until it is hidden. */
  duration?: number;
}

/** Hides the message. */
export type HideMessage = () => void;
type ShowMessage = (content: ReactNode | MessageOptions, duration?: number) => HideMessage;

export interface MessageApi extends Record<MessageType, ShowMessage> {
  /** Shows a message under a key; the next one with the same key takes its place. */
  open: (options: MessageOptions & { type: MessageType; key?: string }) => HideMessage;
}

interface MessageConfig {
  duration: number;
  /** Past this many, the oldest message makes room. */
  maxCount: number;
}

interface LiveMessage {
  id: number;
  key?: string;
  type: MessageType;
  content: ReactNode;
  duration: number;
  /** Set once a host has drawn it. */
  dismiss?: () => void;
}

const ICONS: Record<MessageType, IconName> = {
  success: 'CheckCircleFilled',
  info: 'InfoCircleOutlined',
  warning: 'ExclamationCircleOutlined',
  error: 'CloseCircleFilled',
  loading: 'LoadingOutlined',
};

let config: MessageConfig = { duration: 3, maxCount: 3 };
let live: readonly LiveMessage[] = [];
let nextId = 1;
let showToast: ShowToastFn | null = null;

const forget = (id: number) => {
  live = live.filter((entry) => entry.id !== id);
};

const hide = (id: number) => {
  const entry = live.find((candidate) => candidate.id === id);
  forget(id);
  entry?.dismiss?.();
};

const draw = (entry: LiveMessage, show: ShowToastFn): LiveMessage => ({
  ...entry,
  dismiss: show({
    body: entry.content,
    // Errors interrupt a screen reader; everything else waits its turn.
    type: entry.type === 'error' ? 'error' : 'info',
    ...(entry.key ? { uniqueID: entry.key, collisionBehavior: 'overwrite' as const } : {}),
    isAutoHide: entry.duration > 0,
    autoHideDuration: entry.duration * 1000,
    onHide: () => forget(entry.id),
    renderContent: ({ body }) => (
      <div className={`ui-message ui-message--${entry.type}`}>
        <Icon name={ICONS[entry.type]} className="ui-message__icon" spin={entry.type === 'loading'} aria-hidden />
        <div className="ui-message__content">{body}</div>
      </div>
    ),
  }),
});

const isOptions = (value: ReactNode | MessageOptions): value is MessageOptions =>
  typeof value === 'object' && value !== null && 'content' in value;

const open: MessageApi['open'] = ({ type, key, content, duration }) => {
  // A keyed message is redrawn in place, so it is replaced here rather than hidden and shown again.
  live = key ? live.filter((entry) => entry.key !== key) : live;
  live.slice(0, Math.max(0, live.length - config.maxCount + 1)).forEach((entry) => hide(entry.id));

  const entry: LiveMessage = { id: nextId, key, type, content, duration: duration ?? config.duration };
  nextId += 1;
  live = [...live, showToast ? draw(entry, showToast) : entry];
  ensureOverlayHost();
  return () => hide(entry.id);
};

const showMessage = (type: MessageType): ShowMessage => (input, duration) =>
  open({ type, ...(isOptions(input) ? input : { content: input, duration }) });

const api: MessageApi = {
  open,
  success: showMessage('success'),
  info: showMessage('info'),
  warning: showMessage('warning'),
  error: showMessage('error'),
  loading: showMessage('loading'),
};

/** Short messages at the top of the page. Callable from anywhere, inside React or not. */
export const message = {
  ...api,
  config: (changes: Partial<MessageConfig>) => {
    config = { ...config, ...changes };
  },
  destroy: () => live.forEach((entry) => hide(entry.id)),
  /** Kept for its callers: the shared host draws these messages, so there is nothing to place on the page. */
  useMessage: (): [MessageApi, ReactNode] => [api, null],
};

const MessageBridge = () => {
  const show = useToast();
  useLayoutEffect(() => {
    showToast = show;
    // Messages sent before a host was ready.
    live = live.map((entry) => (entry.dismiss ? entry : draw(entry, show)));
    return () => {
      if (showToast === show) showToast = null;
      // Another host may take over: it draws what is still showing.
      live = live.map((entry) => ({ ...entry, dismiss: undefined }));
    };
  }, [show]);
  return null;
};

// Its own provider, so the toasts of screens that call Astryx directly stay where they are.
// `maxVisible` is out of the way: `maxCount` above decides.
const MessageLayer = () => (
  <LayerProvider toast={{ position: 'topEnd', maxVisible: 20 }}>
    <MessageBridge />
  </LayerProvider>
);

registerOverlayLayer('message', MessageLayer, () => {
  live = [];
});
