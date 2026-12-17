import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'ua.pp.telegramhub.gym',
  appName: 'Personal Hub',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_timer',
      sound: 'rest_done.wav',
    },
  },
};

export default config;
