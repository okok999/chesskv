import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.stockfish19.chess',
  appName: 'Stockfish Chess',
  webDir: 'dist',
  backgroundColor: '#262421',
  android: {
    backgroundColor: '#262421',
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
