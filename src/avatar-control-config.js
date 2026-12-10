export const AVATAR_MOODS = Object.freeze([
  "neutral",
  "happy",
  "angry",
  "sad",
  "fear",
  "disgust",
  "love",
  "sleep",
]);

export const AVATAR_EXPRESSIONS = Object.freeze([
  "🙂", "😊", "😄", "😌", "😍", "🤔", "😮", "😢", "😠", "😎", "😴",
]);

/** Named gaze targets; left/right/up/down are relative to the avatar panel. */
export const AVATAR_GAZE_TARGETS = Object.freeze([
  "camera", "ahead", "left", "right", "up", "down",
]);

/** High-level idle presets map onto TalkingHead's idle eye-contact/head-move weights. */
export const AVATAR_IDLE_STYLES = Object.freeze({
  attentive: Object.freeze({ eyeContact: 1, headMove: 0.5 }),
  subtle: Object.freeze({ eyeContact: 0.85, headMove: 0.2 }),
  lively: Object.freeze({ eyeContact: 0.7, headMove: 0.8 }),
  still: Object.freeze({ eyeContact: 1, headMove: 0 }),
});
