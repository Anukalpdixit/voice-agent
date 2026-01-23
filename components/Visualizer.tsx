import React, { useMemo } from 'react';

interface VisualizerProps {
  data: Uint8Array;
  mode: 'listening' | 'speaking' | 'thinking' | 'idle';
}

const Visualizer: React.FC<VisualizerProps> = ({ data, mode }) => {
  // Simplify data to a smaller number of bars
  const bars = useMemo(() => {
    if (data.length === 0) return new Array(20).fill(5); // Idle height
    
    const sampleSize = Math.floor(data.length / 20);
    const result = [];
    
    for (let i = 0; i < 20; i++) {
      let sum = 0;
      for (let j = 0; j < sampleSize; j++) {
        sum += data[i * sampleSize + j];
      }
      const average = sum / sampleSize;
      // Normalize 0-255 to height percentage (min 5%, max 100%)
      const height = Math.max(5, (average / 255) * 100);
      result.push(height);
    }
    return result;
  }, [data]);

  const getColor = () => {
    switch (mode) {
      case 'listening': return 'bg-emerald-400 shadow-[0_0_15px_rgba(52,211,153,0.5)]';
      case 'speaking': return 'bg-blue-400 shadow-[0_0_15px_rgba(96,165,250,0.5)]';
      case 'thinking': return 'bg-purple-400 animate-pulse';
      default: return 'bg-slate-600';
    }
  };

  return (
    <div className="flex items-center justify-center gap-1.5 h-32 w-full max-w-md mx-auto">
      {bars.map((height, i) => (
        <div
          key={i}
          className={`w-2 rounded-full transition-all duration-75 ${getColor()}`}
          style={{ height: `${mode === 'idle' ? 5 : height}%` }}
        />
      ))}
    </div>
  );
};

export default Visualizer;
