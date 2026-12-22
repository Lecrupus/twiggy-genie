"use client";
import { useEffect, useRef, useState } from "react";

interface Recognition extends EventTarget {
  lang: string; interimResults: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null;
}
type RecognitionClass = new () => Recognition;
const recognitionClass = () => (window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass }).SpeechRecognition
  ?? (window as unknown as { webkitSpeechRecognition?: RecognitionClass }).webkitSpeechRecognition;

/** Speech in, using the browser's recogniser with Indian English, which copes well with Hinglish. */
export function useVoiceInput(onInterim: (text: string) => void, onFinal: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState("");
  const current = useRef<Recognition | null>(null);
  useEffect(() => { setSupported(Boolean(recognitionClass())); return () => current.current?.abort(); }, []);

  function toggle() {
    if (listening) return current.current?.stop();
    speechSynthesis.cancel(); // or Genie would hear itself
    const recognition = new (recognitionClass()!)();
    let heard = "";
    recognition.lang = "en-IN";
    recognition.interimResults = true;
    recognition.onresult = (e) => { heard = Array.from(e.results, (r) => r[0]!.transcript).join(""); onInterim(heard); };
    recognition.onerror = (e) => setProblem(e.error === "not-allowed" ? "Allow the microphone in your browser to talk to Genie." : e.error === "no-speech" ? "I didn't hear anything. Try again." : e.error === "aborted" ? "" : "Voice isn't working right now. You can type instead.");
    recognition.onend = () => { setListening(false); if (heard.trim()) onFinal(heard.trim()); };
    current.current = recognition;
    setProblem(""); setListening(true);
    recognition.start();
  }
  return { supported, listening, problem, toggle };
}

/** Speech out. Replies are read aloud only when the user asked by voice. */
export function speak(text: string) {
  if (!("speechSynthesis" in window)) return;
  const utterance = new SpeechSynthesisUtterance(text.replaceAll("₹", "rupees "));
  const voices = speechSynthesis.getVoices();
  utterance.lang = "en-IN";
  utterance.voice = voices.find((v) => v.lang === "en-IN") ?? null;
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}
