import React, { useState, useEffect, useRef, useCallback } from 'react';
import { AppState, Message } from './types';
import { generateTutorResponseStream, generateSpeech } from './services/geminiService';
import { decodePCM, calculateRMS } from './services/audioUtils';
import Visualizer from './components/Visualizer';
import { useAudioVisualizer } from './hooks/useAudioVisualizer';

// Configuration
const SILENCE_DURATION = 1000; // ms of silence to consider input finished

const App: React.FC = () => {
  const [appState, setAppState] = useState<AppState>(AppState.IDLE);
  const [messages, setMessages] = useState<Message[]>([]);
  const [error, setError] = useState<string | null>(null);

  // VAD Settings
  const [vadThreshold, setVadThreshold] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('vadThreshold');
      return saved ? parseFloat(saved) : 0.05;
    }
    return 0.05;
  });
  const [currentVolume, setCurrentVolume] = useState<number>(0);

  // Speech Speed Settings
  const [speechRate, setSpeechRate] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('speechRate');
      return saved ? parseFloat(saved) : 1.0;
    }
    return 1.0;
  });

  // Audio Refs
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const microphoneRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const audioSourceRef = useRef<AudioBufferSourceNode | null>(null); // For AI playback
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Queue Refs for Streaming Audio
  const audioQueueRef = useRef<AudioBuffer[]>([]);
  const isPlayingAudioRef = useRef<boolean>(false);
  const processingStreamIdRef = useRef<number>(0); // To track valid streams vs interrupts

  // Logic Refs (Refs are used to avoid stale closures in the VAD loop)
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isInterruptedRef = useRef<boolean>(false);
  const isSpeakingRef = useRef<boolean>(false); // Tracks if AI is currently speaking
  
  // State Refs for Access in Loop/Callbacks
  const appStateRef = useRef(appState);
  const messagesRef = useRef(messages);
  const vadThresholdRef = useRef(vadThreshold);
  const lastVolumeUpdateRef = useRef(0);

  // Sync State to Refs
  useEffect(() => {
    appStateRef.current = appState;
  }, [appState]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    vadThresholdRef.current = vadThreshold;
    localStorage.setItem('vadThreshold', vadThreshold.toString());
  }, [vadThreshold]);

  useEffect(() => {
    localStorage.setItem('speechRate', speechRate.toString());
    // Update current playback if speaking
    if (audioSourceRef.current && isSpeakingRef.current) {
      try {
        audioSourceRef.current.playbackRate.value = speechRate;
      } catch (e) {
        // Ignore if source is stopped or invalid
      }
    }
  }, [speechRate]);

  // Initialize Audio Context
  const initAudio = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512; // Increased for better resolution
      const micSource = ctx.createMediaStreamSource(stream);
      micSource.connect(analyser);

      audioContextRef.current = ctx;
      analyserRef.current = analyser;
      microphoneRef.current = micSource;

      // Start VAD Loop
      requestAnimationFrame(vadLoop);
      
      setAppState(AppState.IDLE);
    } catch (e) {
      console.error("Failed to init audio", e);
      setError("Microphone access denied or not available.");
    }
  };

  // Stop AI Playback immediately
  const interruptAI = useCallback(() => {
    console.log("Interrupting AI...");
    isInterruptedRef.current = true;
    isSpeakingRef.current = false;
    
    // Increment stream ID to invalidate any pending TTS fetches
    processingStreamIdRef.current += 1;
    
    // Stop audio source
    if (audioSourceRef.current) {
      try {
        audioSourceRef.current.stop();
      } catch (e) {
        // Ignore errors if already stopped
      }
    }
    
    // Clear queue
    audioQueueRef.current = [];
    isPlayingAudioRef.current = false;
    
    // Reset state
    setAppState(AppState.LISTENING); 
  }, []);

  const startRecording = () => {
    if (!audioContextRef.current) return;
    
    // If we are already recording, don't restart
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') return;

    console.log("Starting recording...");
    setAppState(AppState.LISTENING);
    audioChunksRef.current = [];
    
    const stream = microphoneRef.current!.mediaStream;
    const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) {
        audioChunksRef.current.push(e.data);
      }
    };

    recorder.onstop = handleRecordingStop;
    recorder.start();
    mediaRecorderRef.current = recorder;
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      console.log("Stopping recording...");
      mediaRecorderRef.current.stop();
    }
  };

  // Process the Audio Queue
  const processAudioQueue = useCallback(() => {
    // If already playing or queue is empty, do nothing
    if (isPlayingAudioRef.current || audioQueueRef.current.length === 0) return;

    const buffer = audioQueueRef.current.shift();
    if (!buffer || !audioContextRef.current) return;

    isPlayingAudioRef.current = true;
    isSpeakingRef.current = true;
    setAppState(AppState.SPEAKING);

    const source = audioContextRef.current.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = speechRate;
    
    // Connect to destination AND analyser for visualization if possible
    source.connect(audioContextRef.current.destination);
    
    // If we wanted AI visualization, we'd need to mix it into the analyser, 
    // but the analyser is currently occupied by the mic stream. 
    // For simplicity, we just play to destination.

    audioSourceRef.current = source;
    
    source.onended = () => {
      isPlayingAudioRef.current = false;
      // If queue has more, play next
      if (audioQueueRef.current.length > 0 && !isInterruptedRef.current) {
        processAudioQueue();
      } else {
        // Queue finished
        isSpeakingRef.current = false;
        if (!isInterruptedRef.current) {
           setAppState(AppState.IDLE);
        }
      }
    };
    
    source.start();
  }, [speechRate]);

  const handleRecordingStop = async () => {
    const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
    
    if (audioBlob.size < 2000) {
      setAppState(AppState.IDLE);
      return;
    }

    setAppState(AppState.THINKING);
    isInterruptedRef.current = false;
    
    const streamId = Date.now();
    processingStreamIdRef.current = streamId;
    
    try {
      // 1. Start Streaming Text Response
      const stream = await generateTutorResponseStream(audioBlob, messagesRef.current);
      
      let accumulatedText = "";
      let sentenceBuffer = "";

      // Add placeholder for user message
      setMessages(prev => [
        ...prev, 
        { role: 'user', timestamp: Date.now(), text: '(Voice Input)' }
      ]);

      // 2. Consume Stream
      for await (const chunk of stream) {
        if (processingStreamIdRef.current !== streamId) break; // Check for interrupt

        const chunkText = chunk.text();
        accumulatedText += chunkText;
        sentenceBuffer += chunkText;

        // Split by sentence delimiters (. ! ?)
        // We match any sentence ending with . ! ? followed by space or end of string
        // This regex captures the sentence including the punctuation
        const sentenceMatch = sentenceBuffer.match(/.*?[.!?]+(?=\s|$)/);
        
        if (sentenceMatch) {
            const sentence = sentenceMatch[0];
            sentenceBuffer = sentenceBuffer.slice(sentence.length); // Keep remainder
            
            if (sentence.trim().length > 0) {
                // Fetch TTS for this sentence immediately
                // We await here to ensure order of arrival in queue, 
                // but since TTS is faster than reading, this is pipelined well.
                try {
                  const audioBase64 = await generateSpeech(sentence.trim());
                  if (processingStreamIdRef.current !== streamId) break;

                  const audioBuffer = decodePCM(audioBase64, audioContextRef.current!, 24000);
                  audioQueueRef.current.push(audioBuffer);
                  
                  // Trigger playback if not already playing
                  processAudioQueue();
                } catch (err) {
                  console.error("TTS Error for sentence chunk:", err);
                }
            }
        }
      }

      // Process any remaining text in buffer (e.g. if no final punctuation)
      if (sentenceBuffer.trim().length > 0 && processingStreamIdRef.current === streamId) {
         try {
            const audioBase64 = await generateSpeech(sentenceBuffer.trim());
            if (processingStreamIdRef.current === streamId) {
                const audioBuffer = decodePCM(audioBase64, audioContextRef.current!, 24000);
                audioQueueRef.current.push(audioBuffer);
                processAudioQueue();
            }
         } catch (err) {
            console.error("TTS Error for final chunk:", err);
         }
      }

      // Update UI with full model response
      if (processingStreamIdRef.current === streamId) {
         setMessages(prev => [
           ...prev, 
           { role: 'model', timestamp: Date.now(), text: accumulatedText }
         ]);
      }

    } catch (e) {
      console.error(e);
      if (processingStreamIdRef.current === streamId) {
         setError("Failed to process request.");
         setAppState(AppState.IDLE);
      }
    }
  };

  // Voice Activity Detection Loop
  const vadLoop = () => {
    if (!analyserRef.current) return;

    const bufferLength = analyserRef.current.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    analyserRef.current.getByteTimeDomainData(dataArray);
    
    const volume = calculateRMS(dataArray);

    const now = Date.now();
    if (now - lastVolumeUpdateRef.current > 100) {
       setCurrentVolume(volume);
       lastVolumeUpdateRef.current = now;
    }

    const currentAppState = appStateRef.current;
    const currentThreshold = vadThresholdRef.current;

    // LOGIC:
    // 1. If AI is Speaking: Check for interrupt
    if (isSpeakingRef.current) {
      if (volume > currentThreshold + 0.1) { // Higher threshold to interrupt
        interruptAI();
        startRecording();
      }
    } 
    // 2. If Listening/Idle: Manage recording state
    else {
      if (volume > currentThreshold) {
        if (currentAppState === AppState.IDLE || currentAppState === AppState.THINKING) {
             // User just started speaking
             startRecording();
        }
        // User is speaking, clear silence timer
        if (silenceTimerRef.current) {
          clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = null;
        }
      } else {
        // Silence detected
        if (currentAppState === AppState.LISTENING && !silenceTimerRef.current) {
           silenceTimerRef.current = setTimeout(() => {
             stopRecording();
             silenceTimerRef.current = null;
           }, SILENCE_DURATION);
        }
      }
    }

    requestAnimationFrame(vadLoop);
  };

  // Visualizer Data Hook
  const visualizerData = useAudioVisualizer(analyserRef.current, true);

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-6 relative overflow-hidden font-sans text-slate-200">
      {/* Background Ambience */}
      <div className="absolute inset-0 bg-gradient-to-b from-slate-900 to-black z-0"></div>
      <div className="absolute top-0 left-0 w-full h-full bg-[url('https://grainy-gradients.vercel.app/noise.svg')] opacity-20 z-0"></div>

      {/* Main UI */}
      <div className="relative z-10 w-full max-w-2xl flex flex-col items-center gap-8">
        
        {/* Header */}
        <div className="text-center space-y-2">
          <h1 className="text-4xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-blue-400 to-purple-400 tracking-tight">
            Gemini Voice Tutor
          </h1>
          <p className="text-slate-400">
            Conversational AI • Interruptible • Low Latency
          </p>
        </div>

        {/* AI Orb / Visualizer */}
        <div className="relative w-full py-12">
            <Visualizer data={visualizerData} mode={appState === AppState.IDLE && messages.length === 0 ? 'idle' : appState === AppState.SPEAKING ? 'speaking' : appState === AppState.THINKING ? 'thinking' : 'listening'} />
            
            {/* Status Indicator */}
            <div className="absolute bottom-0 left-0 w-full text-center">
              <span className={`text-sm font-medium px-3 py-1 rounded-full transition-colors duration-300 ${
                appState === AppState.SPEAKING ? 'bg-blue-500/20 text-blue-300' :
                appState === AppState.LISTENING ? 'bg-emerald-500/20 text-emerald-300' :
                appState === AppState.THINKING ? 'bg-purple-500/20 text-purple-300' :
                'bg-slate-700/50 text-slate-400'
              }`}>
                {appState === AppState.IDLE ? 'Ready' : appState}
              </span>
            </div>
        </div>

        {/* Controls Section */}
        {audioContextRef.current ? (
          <div className="w-full max-w-sm bg-slate-800/50 rounded-xl p-4 border border-slate-700/50 backdrop-blur-sm space-y-4">
             {/* VAD Sensitivity Control */}
             <div className="flex flex-col gap-2">
                <div className="flex justify-between items-center text-xs text-slate-400">
                   <label htmlFor="vad-slider" className="font-medium">VAD Sensitivity</label>
                   <span>{vadThreshold.toFixed(2)}</span>
                </div>
                
                <div className="relative h-6 flex items-center">
                    <div className="absolute w-full h-2 bg-slate-700 rounded-full overflow-hidden">
                       <div 
                         className="h-full bg-emerald-500/50 transition-all duration-100 ease-out"
                         style={{ width: `${Math.min(currentVolume * 200, 100)}%` }}
                       />
                    </div>
                    
                    <input 
                      id="vad-slider"
                      type="range" 
                      min="0.01" 
                      max="0.5" 
                      step="0.01" 
                      value={vadThreshold}
                      onChange={(e) => setVadThreshold(parseFloat(e.target.value))}
                      className="absolute w-full h-full opacity-0 cursor-pointer z-10"
                      title="Adjust threshold"
                    />

                    <div 
                      className="absolute h-4 w-1 bg-white rounded-full shadow pointer-events-none z-0"
                      style={{ left: `${(vadThreshold - 0.01) / (0.49) * 100}%` }}
                    />
                </div>
                <div className="text-[10px] text-slate-500 flex justify-between">
                   <span>Sensitive</span>
                   <span>Noisy</span>
                </div>
             </div>

             {/* Speech Speed Control */}
             <div className="flex flex-col gap-2 border-t border-slate-700/50 pt-2">
                <div className="flex justify-between items-center text-xs text-slate-400">
                   <label htmlFor="speed-slider" className="font-medium">Voice Speed</label>
                   <span>{speechRate.toFixed(1)}x</span>
                </div>
                
                <div className="relative h-6 flex items-center">
                    <div className="absolute w-full h-2 bg-slate-700 rounded-full"></div>
                    
                    <input 
                      id="speed-slider"
                      type="range" 
                      min="0.7" 
                      max="1.5" 
                      step="0.1" 
                      value={speechRate}
                      onChange={(e) => setSpeechRate(parseFloat(e.target.value))}
                      className="absolute w-full h-full opacity-0 cursor-pointer z-10"
                      title="Adjust speaking rate"
                    />

                    <div 
                      className="absolute h-4 w-4 bg-blue-500 rounded-full shadow pointer-events-none z-0"
                      style={{ left: `${(speechRate - 0.7) / (0.8) * 100}%`, transform: 'translateX(-50%)' }}
                    />
                </div>
                <div className="text-[10px] text-slate-500 flex justify-between">
                   <span>Slow</span>
                   <span>Fast</span>
                </div>
             </div>
          </div>
        ) : (
          /* Start Button */
          <button 
            onClick={initAudio}
            className="group relative inline-flex h-12 items-center justify-center overflow-hidden rounded-md bg-blue-600 px-8 font-medium text-white transition-all duration-300 hover:bg-blue-700 hover:scale-105 focus:outline-none focus:ring-2 focus:ring-blue-400 focus:ring-offset-2 focus:ring-offset-slate-900"
          >
            <span className="mr-2">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>
            </span>
            Start Session
          </button>
        )}

        {/* Error Message */}
        {error && (
          <div className="p-4 bg-red-900/50 border border-red-700 rounded-lg text-red-200">
            {error}
          </div>
        )}

        {/* Transcript / Hints */}
        <div className="w-full max-h-48 overflow-y-auto space-y-3 px-4 py-2 mask-linear-fade">
          {messages.length === 0 && audioContextRef.current && (
             <p className="text-center text-slate-500 italic">Try saying: "Help me practice Spanish" or "Explain quantum physics like I'm five."</p>
          )}
          {messages.slice(-2).map((msg, i) => (
             <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[80%] rounded-2xl px-4 py-2 text-sm ${
                  msg.role === 'user' 
                    ? 'bg-slate-700 text-slate-200 rounded-tr-none' 
                    : 'bg-blue-900/30 text-blue-100 border border-blue-800 rounded-tl-none'
                }`}>
                  {msg.text}
                </div>
             </div>
          ))}
        </div>
        
        {/* Interaction Hint */}
        {audioContextRef.current && (
           <div className="text-xs text-slate-600 text-center mt-4">
             Speak anytime to interrupt the tutor. <br/>
             Adjust the slider if the AI interrupts too easily or doesn't hear you.
           </div>
        )}

      </div>
    </div>
  );
};

export default App;