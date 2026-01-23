export const blobToBase64 = (blob: Blob): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result as string;
      const base64 = result.split(',')[1];
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
};

export const decodePCM = (
  base64String: string,
  audioContext: AudioContext,
  sampleRate: number = 24000
): AudioBuffer => {
  const binaryString = atob(base64String);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  // Raw PCM is 16-bit little endian. 
  // We create an Int16Array from the underlying buffer of the Uint8Array.
  // Ensure the buffer is correctly aligned (Uint8Array usually is).
  const dataInt16 = new Int16Array(bytes.buffer);
  const numChannels = 1;
  const frameCount = dataInt16.length;

  const buffer = audioContext.createBuffer(numChannels, frameCount, sampleRate);
  const channelData = buffer.getChannelData(0);

  for (let i = 0; i < frameCount; i++) {
    channelData[i] = dataInt16[i] / 32768.0;
  }

  return buffer;
};

// Simple Root Mean Square (RMS) calculation for volume
export const calculateRMS = (dataArray: Uint8Array): number => {
  let sum = 0;
  for (let i = 0; i < dataArray.length; i++) {
    const float = (dataArray[i] - 128) / 128; // Convert to -1 to 1
    sum += float * float;
  }
  return Math.sqrt(sum / dataArray.length);
};
