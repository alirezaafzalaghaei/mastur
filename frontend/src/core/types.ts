interface AllowedUploadTypes {
  image: boolean;
  video: boolean;
  zip: boolean;
  audio: boolean;
}

export interface MasturConfig {
  storagePrefix?: string;
  messageMaxStored: number;
  pageSize: number;
  maxUploadBytes: number;
  nameMax: number;
  roomNameMax: number;
  passwordMin: number;
  passwordMax: number;
  ttlOptions: number[];
  ttlDefault: number;
  ttlMax: number;
  allowRoomCreation: boolean;
  allowUploads: boolean;
  readOnly: boolean;
  adminNote: string;
  allowedUploadTypes: AllowedUploadTypes;
}

export interface KdfParams {
  iterations: number;
  hasher: 'SHA256';
}

export interface Profile {
  name: string;
  emoji: string;
  createdAt?: number;
}

export interface Room {
  name: string;
  password: string;
  token: string;
  pinned?: boolean;
  muted?: boolean;
  archived?: boolean;
  unread?: number;
  lastReadId?: number;
  lastMessagePreview?: string;
  lastMessageTime?: number;
  lastMessageSender?: string;
  lastMessageOwn?: boolean;
  ttlMinutes?: number;
  joinedAt?: number;
}

export interface ReplyRef {
  id?: number;
  clientId?: string;
  sender: string;
  text: string;
}

export interface MessagePayload {
  type?: 'text' | 'image' | 'file' | 'audio';
  text?: string;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
  mimeType?: string;
  duration?: number;
  waveform?: number[];
  caption?: string;
  width?: number;
  height?: number;
  replyTo?: ReplyRef;
}

export interface ChatMessage {
  id: number;
  clientId?: string;
  room: string;
  sender: string;
  deviceId?: string;
  /** True when this message was sent by the current device (from the server's `own` flag). */
  own?: boolean;
  encrypted: string;
  payload: MessagePayload;
  createdAt: string;
  ts: number;
  status?: 'pending' | 'sent' | 'failed';
  decryptError?: boolean;
}

export interface OutboxItem {
  clientId: string;
  room: string;
  sender: string;
  deviceId: string;
  token: string;
  encrypted: string;
  payload: MessagePayload;
  createdAt: number;
  attempts: number;
  lastError?: string;
}

export interface DraftItem {
  room: string;
  text: string;
  replyTo?: ReplyRef | null;
  updatedAt: number;
}

export type Language = 'en' | 'fa';
export type ThemeMode = 'light' | 'dark' | 'system';
export type AccentName = 'blue' | 'violet' | 'emerald' | 'lime' | 'amber' | 'rose' | 'slate';
export type DensityMode = 'cozy' | 'compact' | 'ultra';
export type BubbleStyle = 'accent' | 'classic';
export type TimeFormat = '12h' | '24h';
export type NotificationMode = 'off' | 'site' | 'name' | 'full';
export type PollingSetting = number | 'dynamic';

export interface Settings {
  language: Language;
  theme: ThemeMode;
  accent: AccentName;
  density: DensityMode;
  bubbleStyle: BubbleStyle;
  fontScale: number;
  timeFormat: TimeFormat;
  pollingMs: PollingSetting;
  notifications: NotificationMode;
  sound: boolean;
  vibrate: boolean;
  enterToSend: boolean;
  autoScroll: boolean;
  richText: boolean;
  cacheMessages: boolean;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  autoLockMinutes: number;
}

export interface ToastItem {
  id: number;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
  timeoutMs: number;
}

export type ModalName =
  | 'profile'
  | 'changePass'
  | 'danger'
  | 'room'
  | 'leaveRoom'
  | 'members'
  | 'settings'
  | 'qr'
  | 'quickSwitcher'
  | 'lightbox'
  | 'note';

export interface ModalEntry {
  name: ModalName;
  props?: Record<string, unknown>;
}

declare global {
  interface Window {
    MASTUR_CONFIG?: Partial<MasturConfig>;
  }
}
