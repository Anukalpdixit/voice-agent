import { GoogleGenAI, Modality } from "@google/genai";
import { blobToBase64 } from "./audioUtils";
import { Message } from "../types";

// Initialize Gemini Client
// In a production Python/FastAPI backend, these calls would happen server-side.
// For this frontend demo, we use the SDK directly with the env key.
const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });

// System instruction for the tutor persona
// OPTIMIZATION: Enforcing brevity significantly reduces TTS generation latency.
const SYSTEM_INSTRUCTION = `You are a friendly, patient, and knowledgeable AI voice tutor. 
Your goal is to help the user learn by answering questions, explaining concepts, and engaging in conversation.
CRITICAL: Keep your responses EXTREMELY concise (1-2 sentences max) to ensure real-time conversation flow. 
Avoid long explanations. If the user asks for more detail, you can expand later.
Suitable for spoken dialogue (avoid lists/markdown).
If interrupted, assume the user wants to change topic or clarify something.`;

/**
 * 1. Transcribe Audio & Generate Text Response (Reasoning)
 * Uses 'gemini-2.5-flash' which supports audio input natively.
 */
export const generateTutorResponse = async (
  audioBlob: Blob,
  history: Message[]
): Promise<string> => {
  const base64Audio = await blobToBase64(audioBlob);

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [{
        parts: [
          {
            inlineData: {
              mimeType: audioBlob.type || 'audio/webm',
              data: base64Audio,
            },
          },
          {
             text: "The user just spoke this audio. Respond to them as a tutor."
          }
        ],
      }],
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
      },
    });

    return response.text || "I'm sorry, I didn't catch that.";
  } catch (error) {
    console.error("Gemini Reasoner Error:", error);
    throw error;
  }
};

/**
 * 1b. Streaming Version (Low Latency)
 */
export const generateTutorResponseStream = async (
  audioBlob: Blob,
  history: Message[]
) => {
  const base64Audio = await blobToBase64(audioBlob);

  // We simply return the stream iterator
  const result = await ai.models.generateContentStream({
    model: 'gemini-2.5-flash',
    contents: [{
      parts: [
        {
          inlineData: {
            mimeType: audioBlob.type || 'audio/webm',
            data: base64Audio,
          },
        },
        {
           text: "The user just spoke this audio. Respond to them as a tutor."
        }
      ],
    }],
    config: {
      systemInstruction: SYSTEM_INSTRUCTION,
    },
  });

  return result.stream;
};

/**
 * 2. Text to Speech
 * Uses 'gemini-2.5-flash-preview-tts'
 */
export const generateSpeech = async (text: string, voiceName: string = 'Fenrir'): Promise<string> => {
  try {
    // API Check: Ensure text is not empty/undefined to avoid 400 errors
    if (!text || text.trim().length === 0) {
      throw new Error("Text for TTS cannot be empty");
    }

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash-preview-tts',
      contents: [{
        parts: [{ text: text }],
      }],
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        },
      },
    });

    const audioData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!audioData) {
      // In case the model returns something else or no inline data
      console.warn("Gemini TTS response structure unexpected:", response);
      throw new Error("No audio data returned from Gemini TTS");
    }
    return audioData;
  } catch (error) {
    console.error("Gemini TTS Error:", error);
    throw error;
  }
};