import { useEffect, useRef, useState } from 'react';

export const useAudioVisualizer = (
  analyser: AnalyserNode | null,
  isActive: boolean
) => {
  const [dataArray, setDataArray] = useState<Uint8Array>(new Uint8Array(0));
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isActive || !analyser) {
      setDataArray(new Uint8Array(0));
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      return;
    }

    const bufferLength = analyser.frequencyBinCount;
    const array = new Uint8Array(bufferLength);

    const draw = () => {
      analyser.getByteFrequencyData(array);
      // Clone to trigger React render (optimization: use canvas ref instead of state for high perf)
      // For this UI, we'll just sample a few bars, so state is fine.
      setDataArray(new Uint8Array(array)); 
      rafRef.current = requestAnimationFrame(draw);
    };

    draw();

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [analyser, isActive]);

  return dataArray;
};