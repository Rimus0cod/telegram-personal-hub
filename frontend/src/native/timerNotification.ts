import { App } from '@capacitor/app';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Haptics } from '@capacitor/haptics';
import { LocalNotifications } from '@capacitor/local-notifications';

export const REST_TIMER_CHANNEL_ID = 'rest_timer_sv_v2';
export const REST_TIMER_CHANNEL_SOUND_ONLY_ID = 'rest_timer_s_v2';
export const REST_TIMER_CHANNEL_VIBRATION_ONLY_ID = 'rest_timer_v_v2';
export const REST_TIMER_CHANNEL_SILENT_ID = 'rest_timer_silent_v2';
export const REST_TIMER_NOTIFICATION_ID = 42001;
export const FOCUS_TIMER_CHANNEL_ID = 'focus_timer_done_v1';
export const FOCUS_TIMER_NOTIFICATION_ID = 42002;
export const REST_TIMER_SOUND_FILE = 'rest_done.wav';

export type ExactAlarmStatus = 'granted' | 'denied' | 'prompt' | 'unknown';
export type NotificationPermStatus =
  | 'granted'
  | 'denied'
  | 'prompt'
  | 'prompt-with-rationale'
  | 'unknown';

export interface TimerNotificationCapabilities {
  isNativeAndroid: boolean;
  notifications: NotificationPermStatus;
  exactAlarm: ExactAlarmStatus;
}

export interface ScheduleRestTimerInput {
  deadlineAt: number;
  title: string;
  body: string;
  soundEnabled?: boolean;
  vibrationEnabled?: boolean;
  extra?: Record<string, unknown>;
}

export interface ScheduleRestTimerResult {
  ok: boolean;
  scheduledAt: number | null;
  cancelled?: boolean;
  error?: string;
}

export interface DeliveredNotificationPostTime {
  found: boolean;
  postTimeMs: number | null;
}

interface TimerDiagnosticsPluginInterface {
  getDeliveredNotificationPostTime(options: { id: number }): Promise<DeliveredNotificationPostTime>;
}

const TimerDiagnostics = registerPlugin<TimerDiagnosticsPluginInterface>('TimerDiagnostics');

let createdChannels = new Set<string>();
let operationSeq = 0;
let opQueue: Promise<void> = Promise.resolve();

function enqueueOperation<T>(fn: () => Promise<T>): Promise<T> {
  const resultPromise = opQueue.then(fn, fn);
  opQueue = resultPromise.then(
    () => undefined,
    () => undefined,
  );
  return resultPromise;
}

export function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export function resetNativeTimerBridgeForTests(): void {
  createdChannels = new Set<string>();
  operationSeq = 0;
  opQueue = Promise.resolve();
}

export function resolveRestTimerChannelId(
  soundEnabled = true,
  vibrationEnabled = true,
): string {
  if (soundEnabled && vibrationEnabled) return REST_TIMER_CHANNEL_ID;
  if (soundEnabled && !vibrationEnabled) return REST_TIMER_CHANNEL_SOUND_ONLY_ID;
  if (!soundEnabled && vibrationEnabled) return REST_TIMER_CHANNEL_VIBRATION_ONLY_ID;
  return REST_TIMER_CHANNEL_SILENT_ID;
}

export async function ensureTimerNotificationChannel(
  soundEnabled = true,
  vibrationEnabled = true,
): Promise<string> {
  const channelId = resolveRestTimerChannelId(soundEnabled, vibrationEnabled);
  if (!isNativeAndroid() || createdChannels.has(channelId)) return channelId;
  try {
    await LocalNotifications.createChannel({
      id: channelId,
      name: 'Rest Timer',
      description: 'Rest countdown completion alerts',
      importance: soundEnabled || vibrationEnabled ? 5 : 3,
      visibility: 1,
      ...(soundEnabled ? { sound: REST_TIMER_SOUND_FILE } : {}),
      vibration: vibrationEnabled,
      lights: true,
    });
    createdChannels.add(channelId);
  } catch {
    // Channel creation can fail on older Android or in restricted WebViews; scheduling still proceeds.
  }
  return channelId;
}

export async function checkTimerNotificationCapabilities(): Promise<TimerNotificationCapabilities> {
  if (!isNativeAndroid()) {
    return {
      isNativeAndroid: false,
      notifications: 'unknown',
      exactAlarm: 'unknown',
    };
  }
  let notifications: NotificationPermStatus = 'unknown';
  let exactAlarm: ExactAlarmStatus = 'unknown';
  try {
    const perm = await LocalNotifications.checkPermissions();
    notifications = (perm.display as NotificationPermStatus) ?? 'unknown';
  } catch {
    notifications = 'unknown';
  }
  try {
    const exact = await LocalNotifications.checkExactNotificationSetting();
    exactAlarm = (exact.exact_alarm as ExactAlarmStatus) ?? 'unknown';
  } catch {
    exactAlarm = 'unknown';
  }
  return {
    isNativeAndroid: true,
    notifications,
    exactAlarm,
  };
}

export async function requestTimerPermissions(): Promise<TimerNotificationCapabilities> {
  if (!isNativeAndroid()) {
    return checkTimerNotificationCapabilities();
  }
  try {
    await LocalNotifications.requestPermissions();
  } catch {
    // Ignore permission prompt errors and re-read current status.
  }
  return checkTimerNotificationCapabilities();
}

export async function openExactAlarmSettings(): Promise<TimerNotificationCapabilities> {
  if (!isNativeAndroid()) {
    return checkTimerNotificationCapabilities();
  }
  try {
    await LocalNotifications.changeExactNotificationSetting();
  } catch {
    // Ignore if OS does not support exact alarm settings intent.
  }
  return checkTimerNotificationCapabilities();
}

async function performNativeCancel(): Promise<void> {
  try {
    await LocalNotifications.cancel({
      notifications: [{ id: REST_TIMER_NOTIFICATION_ID }],
    });
  } catch {
    // Ignore cancel errors if notification is already gone.
  }
  try {
    await LocalNotifications.removeDeliveredNotifications({
      notifications: [
        {
          id: REST_TIMER_NOTIFICATION_ID,
          title: '',
          body: '',
        },
      ],
    });
  } catch {
    // Ignore delivered cleanup errors.
  }
}

export async function cancelRestTimerNotification(): Promise<void> {
  if (!isNativeAndroid()) return;
  operationSeq += 1;
  await enqueueOperation(async () => {
    await performNativeCancel();
  });
}

export async function scheduleRestTimerNotification(
  input: ScheduleRestTimerInput,
): Promise<ScheduleRestTimerResult> {
  if (!isNativeAndroid()) {
    return { ok: false, scheduledAt: null };
  }
  const mySeq = ++operationSeq;
  const targetMs = Math.max(Date.now() + 250, Math.round(input.deadlineAt));
  const soundEnabled = input.soundEnabled !== false;
  const vibrationEnabled = input.vibrationEnabled !== false;

  return enqueueOperation(async () => {
    if (mySeq !== operationSeq) {
      return { ok: false, scheduledAt: null, cancelled: true };
    }
    try {
      const channelId = await ensureTimerNotificationChannel(soundEnabled, vibrationEnabled);
      if (mySeq !== operationSeq) {
        return { ok: false, scheduledAt: null, cancelled: true };
      }

      await performNativeCancel();
      if (mySeq !== operationSeq) {
        return { ok: false, scheduledAt: null, cancelled: true };
      }

      await LocalNotifications.schedule({
        notifications: [
          {
            id: REST_TIMER_NOTIFICATION_ID,
            title: input.title,
            body: input.body,
            channelId,
            ...(soundEnabled ? { sound: REST_TIMER_SOUND_FILE } : {}),
            smallIcon: 'ic_stat_timer',
            schedule: {
              at: new Date(targetMs),
              allowWhileIdle: true,
            },
            extra: input.extra ?? null,
          },
        ],
      });

      if (mySeq !== operationSeq) {
        await performNativeCancel();
        return { ok: false, scheduledAt: null, cancelled: true };
      }

      return { ok: true, scheduledAt: targetMs };
    } catch (err) {
      return {
        ok: false,
        scheduledAt: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

export async function getDeliveredNotificationPostTime(
  id = REST_TIMER_NOTIFICATION_ID,
): Promise<DeliveredNotificationPostTime> {
  if (!isNativeAndroid()) {
    return { found: false, postTimeMs: null };
  }
  try {
    const res = await TimerDiagnostics.getDeliveredNotificationPostTime({ id });
    if (res && res.found && typeof res.postTimeMs === 'number' && Number.isFinite(res.postTimeMs)) {
      return { found: true, postTimeMs: res.postTimeMs };
    }
    return { found: false, postTimeMs: null };
  } catch {
    return { found: false, postTimeMs: null };
  }
}

export function playFallbackBeep(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const playTone = (freq: number, startOffset: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.25, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };
    playTone(880, 0, 0.22);
    playTone(1174.66, 0.24, 0.35);
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 900);
  } catch {
    // Web Audio may be unavailable or blocked without user gesture.
  }
}

export async function triggerForegroundCompletionFeedback(options?: {
  soundEnabled?: boolean;
  vibrationEnabled?: boolean;
}): Promise<void> {
  const soundEnabled = options?.soundEnabled !== false;
  const vibrationEnabled = options?.vibrationEnabled !== false;
  if (isNativeAndroid() && vibrationEnabled) {
    try {
      await Haptics.vibrate({ duration: 500 });
    } catch {
      // Ignore vibration errors.
    }
  }
  if (soundEnabled) {
    playFallbackBeep();
  }
}

export async function scheduleFocusTimerNotification(input: {
  deadlineAt: number;
  title: string;
  body: string;
}): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  const targetMs = Math.max(Date.now() + 250, Math.round(input.deadlineAt));
  try {
    if (!createdChannels.has(FOCUS_TIMER_CHANNEL_ID)) {
      await LocalNotifications.createChannel({
        id: FOCUS_TIMER_CHANNEL_ID,
        name: 'Focus Timer',
        description: 'Focus session completion alerts',
        importance: 5,
        visibility: 1,
        sound: REST_TIMER_SOUND_FILE,
        vibration: true,
        lights: true,
      });
      createdChannels.add(FOCUS_TIMER_CHANNEL_ID);
    }
    await LocalNotifications.cancel({ notifications: [{ id: FOCUS_TIMER_NOTIFICATION_ID }] }).catch(
      () => undefined,
    );
    await LocalNotifications.schedule({
      notifications: [
        {
          id: FOCUS_TIMER_NOTIFICATION_ID,
          title: input.title,
          body: input.body,
          channelId: FOCUS_TIMER_CHANNEL_ID,
          sound: REST_TIMER_SOUND_FILE,
          smallIcon: 'ic_stat_timer',
          schedule: {
            at: new Date(targetMs),
            allowWhileIdle: true,
          },
        },
      ],
    });
    return true;
  } catch {
    return false;
  }
}

export async function cancelFocusTimerNotification(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await LocalNotifications.cancel({ notifications: [{ id: FOCUS_TIMER_NOTIFICATION_ID }] });
  } catch {
    // Ignore cancel errors.
  }
}

export interface TimerNotificationEventHandlers {
  onNotificationReceived?: (payload: { id: number; extra?: Record<string, unknown> }) => void;
  onAppStateChange?: (isActive: boolean) => void;
}

export function subscribeTimerNotificationEvents(
  handlers: TimerNotificationEventHandlers,
): () => void {
  if (!isNativeAndroid()) {
    return () => undefined;
  }

  let disposed = false;
  const handles: Array<{ remove: () => Promise<void> }> = [];

  if (handlers.onNotificationReceived) {
    void LocalNotifications.addListener('localNotificationReceived', (notification) => {
      if (disposed) return;
      handlers.onNotificationReceived?.({
        id: notification.id,
        extra: (notification.extra as Record<string, unknown> | undefined) ?? undefined,
      });
    })
      .then((handle) => {
        if (disposed) {
          void handle.remove();
        } else {
          handles.push(handle);
        }
      })
      .catch(() => undefined);
  }

  if (handlers.onAppStateChange) {
    void App.addListener('appStateChange', (state) => {
      if (disposed) return;
      handlers.onAppStateChange?.(state.isActive);
    })
      .then((handle) => {
        if (disposed) {
          void handle.remove();
        } else {
          handles.push(handle);
        }
      })
      .catch(() => undefined);
  }

  return () => {
    disposed = true;
    while (handles.length > 0) {
      const h = handles.pop();
      if (h) void h.remove().catch(() => undefined);
    }
  };
}
