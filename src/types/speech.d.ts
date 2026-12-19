/**
 * Minimal Web Speech API typings (not included in lib.dom for the
 * prefixed/experimental SpeechRecognition interface).
 */

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike | undefined;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

/** Experimental on-device recognition availability (Chrome 138+). */
export type SpeechRecognitionAvailability = "available" | "downloadable" | "downloading" | "unavailable";

export interface SpeechRecognitionAvailableOptions {
  langs: string[];
  processLocally?: boolean;
}

export interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  /** Opt-in to on-device recognition when supported by the engine. */
  processLocally?: boolean;
  /** Instance-level availability probe exposed by some Chrome builds. */
  available?: (options: SpeechRecognitionAvailableOptions) => Promise<SpeechRecognitionAvailability>;
  install?: (options: { langs: string[] }) => Promise<boolean>;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export interface SpeechRecognitionStaticLike {
  /** Static availability probe (Chrome exposes this on the constructor). */
  available?: (options: SpeechRecognitionAvailableOptions) => Promise<SpeechRecognitionAvailability>;
  install?: (options: { langs: string[] }) => Promise<boolean>;
}

export type SpeechRecognitionCtor = (new () => SpeechRecognitionLike) & SpeechRecognitionStaticLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  }
}
