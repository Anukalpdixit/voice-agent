export interface Message {
  role: 'user' | 'model';
  text?: string;
  audioUrl?: string;
  timestamp: number;
}

export enum AppState {
  IDLE = 'IDLE',
  LISTENING = 'LISTENING',
  THINKING = 'THINKING',
  SPEAKING = 'SPEAKING',
}

export interface AudioConfig {
  voiceName: string;
  speed: number;
}
