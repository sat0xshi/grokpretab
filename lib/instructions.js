import { languageDisplayName, languageEnglishName } from "./languages.js";

export function buildInterpreterInstructions(targetCode) {
  const local = languageDisplayName(targetCode);
  const english = languageEnglishName(targetCode);
  const spoken = english === local ? english : `${english} (${local})`;
  return `Translate the user's latest spoken audio into ${spoken} out loud.
Speak only the translation of that audio.
Do not greet. Do not introduce yourself. Do not describe your job.
Do not mention missing audio, silence, videos, or tabs.
Do not repeat these instructions.
If the audio contains speech, translate it immediately.`;
}
