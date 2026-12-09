/** User-approved timing only. Browser/origin-local; no server or audio storage. */
export const LIP_PROFILE_KEY = 'avatar.approvedLipTiming.v1';
export const LIP_METHOD = 'word-boundary-median-v1';
const wordPattern = /^[a-z]+(?:'[a-z]+)*$/;
function validRecord(r) {
  return r && wordPattern.test(r.word) && r.word.length <= 64 &&
    Number.isFinite(r.rate) && r.rate >= 0.65 && r.rate <= 1.55 &&
    Array.isArray(r.samples) && r.samples.length >= 2 && r.samples.length <= 5 &&
    r.samples.every(n => Number.isFinite(n) && n >= 0.65 && n <= 1.55) &&
    typeof r.why === 'string' && r.why.trim().length > 0 && r.why.length <= 1000 &&
    r.method === LIP_METHOD && typeof r.approvedAt === 'string' &&
    Number.isInteger(r.revision) && r.revision > 0;
}
export class LipProfileStore {
  constructor(storage) { this.storage = storage; }
  read() {
    const raw = this.storage?.getItem(LIP_PROFILE_KEY);
    if (!raw) return [];
    if (raw.length > 2000000) throw new Error('Saved lip profiles exceed size limit');
    const data = JSON.parse(raw);
    if (data.version !== 1 || !Array.isArray(data.profiles) || data.profiles.length > 16) throw new Error('Unsupported lip profile format');
    for (const p of data.profiles) {
      if (typeof p.voice !== 'string' || !p.voice || p.voice.length > 512 || !Array.isArray(p.words) || p.words.length > 256 || !p.words.every(validRecord)) throw new Error('Invalid saved lip profile');
    }
    return data.profiles;
  }
  list(voice) { return structuredClone(this.read().find(p => p.voice === voice)?.words ?? []); }
  approve(voice, snapshots, why) {
    if (!this.storage) throw new Error('Browser storage unavailable');
    if (typeof voice !== 'string' || !voice || voice.length > 512) throw new Error('Choose a speaking voice first');
    if (typeof why !== 'string' || !why.trim() || why.length > 1000) throw new Error('Describe what improved before saving');
    if (!Array.isArray(snapshots) || !snapshots.length || snapshots.length > 256) throw new Error('Select specific words to approve');
    const profiles = this.read();
    let profile = profiles.find(p => p.voice === voice);
    if (!profile) {
      if (profiles.length >= 16) throw new Error('Profile limit reached; remove an unused voice profile first');
      profile = { voice, words: [] }; profiles.push(profile);
    }
    const words = new Map(profile.words.map(r => [r.word, r]));
    for (const snapshot of snapshots) {
      const record = { word: snapshot.word, rate: snapshot.rate, samples: [...(snapshot.samples ?? [])],
        why: why.trim(), approvedAt: new Date().toISOString(), method: LIP_METHOD,
        revision: (words.get(snapshot.word)?.revision ?? 0) + 1 };
      if (!validRecord(record)) throw new Error('Each selected word needs at least two valid observations');
      words.set(record.word, record);
    }
    if (words.size > 256) throw new Error('Word limit reached; remove unused saved words first');
    profile.words = [...words.values()];
    this.write(profiles);
  }
  remove(voice, selected) {
    const profiles = this.read().map(p => p.voice !== voice ? p : { ...p, words: p.words.filter(w => !selected.includes(w.word)) }).filter(p => p.words.length);
    this.write(profiles);
  }
  write(profiles) {
    if (!this.storage) throw new Error('Browser storage unavailable');
    const raw = JSON.stringify({ version: 1, profiles });
    if (raw.length > 2000000) throw new Error('Saved lip profiles exceed size limit');
    this.storage.setItem(LIP_PROFILE_KEY, raw); // No success acknowledgement until write succeeds.
  }
}
