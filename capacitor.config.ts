import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.mezfit.app',
  appName: 'Mezfit',
  webDir: 'dist',
  android: {
    // The bridge's debug logs include plugin call arguments such as the PIN.
    loggingBehavior: 'none',
  },
};

export default config;
