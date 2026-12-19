/**
 * Unlisted page (/permission.html) opened from the Side Panel when the Web
 * Speech API reports a blocked microphone. Calls getUserMedia({ audio: true }),
 * immediately stops the tracks, and shows a bilingual confirmation.
 */

type Lang = "ar" | "en";
type StatusKind = "pending" | "granted" | "denied";

const COPY: Record<
  Lang,
  {
    title: string;
    subtitle: string;
    requesting: string;
    granted: string;
    denied: string;
    retry: string;
    hint: string;
  }
> = {
  en: {
    title: "Microphone access",
    subtitle:
      "ChromeDive uses your microphone only for voice prompts through the browser's Web Speech API. Speech recognition may send audio to your browser's speech service (typically Google) for transcription — ChromeDive itself never records, stores, or transmits audio.",
    requesting: "Requesting microphone permission…",
    granted: "Microphone enabled — you can close this tab and return to ChromeDive.",
    denied:
      "Microphone access was blocked. Allow microphone access for ChromeDive in your browser settings, then try again.",
    retry: "Try again",
    hint: "Tip: the permission prompt may appear behind this window or in the address bar.",
  },
  ar: {
    title: "الوصول إلى الميكروفون",
    subtitle:
      "يستخدم ChromeDive الميكروفون فقط للأوامر الصوتية عبر Web Speech API في المتصفح. قد يرسل التعرّف على الكلام الصوت إلى خدمة الكلام في متصفحك (غالباً Google) لتحويله إلى نص — أما ChromeDive نفسه فلا يسجّل الصوت ولا يخزّنه ولا يرسله.",
    requesting: "جارٍ طلب إذن الميكروفون…",
    granted: "تم تفعيل الميكروفون — يمكنك إغلاق هذا التبويب والعودة إلى ChromeDive.",
    denied:
      "تم حظر الوصول إلى الميكروفون. اسمح بالوصول للميكروفون لـ ChromeDive من إعدادات المتصفح ثم أعد المحاولة.",
    retry: "إعادة المحاولة",
    hint: "ملاحظة: قد يظهر طلب الإذن خلف هذه النافذة أو في شريط العنوان.",
  },
};

const lang: Lang = (navigator.language || "en").toLowerCase().startsWith("ar") ? "ar" : "en";
const copy = COPY[lang];

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
}

document.documentElement.lang = lang;
document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
document.title = `ChromeDive — ${copy.title}`;
mustGet("title").textContent = copy.title;
mustGet("subtitle").textContent = copy.subtitle;
mustGet("hint").textContent = copy.hint;
const retryButton = mustGet<HTMLButtonElement>("retry");
retryButton.textContent = copy.retry;

function setStatus(kind: StatusKind, text: string): void {
  const status = mustGet("status");
  status.dataset.kind = kind;
  mustGet("status-text").textContent = text;
}

async function requestMic(): Promise<void> {
  retryButton.hidden = true;
  setStatus("pending", copy.requesting);
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("denied", copy.denied);
    retryButton.hidden = false;
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    setStatus("granted", copy.granted);
  } catch {
    setStatus("denied", copy.denied);
    retryButton.hidden = false;
  }
}

retryButton.addEventListener("click", () => {
  void requestMic();
});

void requestMic();
