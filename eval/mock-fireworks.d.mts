// Minimal type declarations for the plain-JS mock server, imported by unit tests.
export const PLAN_KEY_ORDER: string[];
export const STEP_KEY_ORDER: string[];
export function orderPlanForStream(plan: unknown): Record<string, unknown>;
export function splitContentForStream(content: string, chunkChars?: number, burstTokens?: number): string[];
export function estimateTokens(text: string): number;
export function parseElements(domText: string): Array<{
  id: number;
  role: string;
  tag: string;
  type?: string;
  label: string;
  text: string;
  disabled: boolean;
  inViewport: boolean;
  placeholder?: string;
  autocomplete?: string;
  options?: string[];
  selectedOption?: string;
  context?: string;
}>;
export function parseUserPrompt(text: string): { goal: string; mode: "guide" | "act"; elements: ReturnType<typeof parseElements> };
export function buildMockPlan(prompt: string, elements: ReturnType<typeof parseElements>, mode: string): Record<string, unknown>;
export function planShapeError(plan: unknown): string | null;
export function startMockFireworks(options?: Record<string, unknown>): Promise<{
  host: string;
  port: number;
  baseUrl: string;
  endpoint: string;
  stats(): Record<string, unknown>;
  reset(): void;
  close(): Promise<void>;
}>;
